"""Consulta privada de lotes sintéticos. Ninguna consulta usa las tablas de sujetos."""
import csv
import io
import json
import math
from collections import Counter
from flask import Response, abort, redirect, render_template, request, session


def metricas(datos):
    resumen = datos['resumen']
    trazas = datos['trazas']
    resultados = []
    for grupo in ('experimental', 'control', 'total'):
        casos = [r for r in resumen if grupo == 'total' or r['grupo'] == grupo]
        if not casos:
            continue
        ids = {r['agente'] for r in casos}
        eventos = sorted((e for e in trazas if e['participant_id'] in ids),
                         key=lambda e: e['timestamp'])
        ev = [e for e in eventos if e['event_type'] == 'response_evaluated']
        niveles = Counter(e['assistance_received'] for e in ev)
        previas = set()
        pares = []
        excluidas = 0
        for e in ev:
            if not (e['bkt_eligible'] and e['evidence_valid'] and
                    e['predicted_correctness'] is not None and e['rubric_score'] in (0,1,2)):
                continue
            k = (e['participant_id'], e['skill_id'])
            if k in previas:
                pares.append((e['predicted_correctness'], int(e['rubric_score']==2)))
            else:
                excluidas += 1
            previas.add(k)
        pos = [p for p,y in pares if y]
        neg = [p for p,y in pares if not y]
        rmse = round(math.sqrt(sum((p-y)**2 for p,y in pares)/len(pares)),4) if pares else None
        auc = (round(sum((p>n)+0.5*(p==n) for p in pos for n in neg)/(len(pos)*len(neg)),4)
               if pos and neg else None)
        completan = sum(int(r['fases'])==5 for r in casos)
        resultados.append(dict(origen='SINTETICO',grupo=grupo,agentes=len(casos),
            completan=completan,porcentaje=round(100*completan/len(casos),1),
            intentos=sum(int(r['intentos']) for r in casos),
            sin_resolver=sum(int(r['no_resueltos']) for r in casos),
            solicitudes=sum(e['event_type']=='ayuda' for e in eventos),
            eventos=len(eventos),evaluaciones=len(ev),
            L1=niveles[1],L2=niveles[2],L3=niveles[3],L4=niveles[4],
            aciertos_L1=sum(e['assistance_received']==1 and e['rubric_score']==2 for e in ev),
            elegibles=excluidas+len(pares),sin_historial=excluidas,con_historial=len(pares),
            RMSE=rmse,AUC=auc))
    return resultados


def registrar_simulaciones(app, reg):
    @app.get('/investigador/simulaciones')
    def simulaciones():
        if not session.get('admin'):
            return redirect('/investigador')
        with reg.conexion() as sql:
            lotes = [r['lote'] for r in sql('SELECT lote FROM simulaciones_oe3 ORDER BY creado DESC')]
            if not lotes:
                return render_template('simulaciones.html', lotes=[])
            lote = request.args.get('lote', lotes[0])
            if lote not in lotes:
                abort(404)
            datos = sql('SELECT datos FROM simulaciones_oe3 WHERE lote=?',(lote,)).fetchone()['datos']
        if isinstance(datos,str):
            datos = json.loads(datos)
        with reg.conexion() as sql:
            registros = sql("SELECT detalle FROM eventos WHERE accion='traza' AND substr(codigo,1,4)='SIM-' ORDER BY fecha,id")
            trazas = [t for r in registros if (t := json.loads(r['detalle'])).get('lote') == lote]
        if trazas:
            datos['trazas'] = trazas
        filas = metricas(datos)
        tipo = request.args.get('archivo')
        if tipo:
            if tipo in ('metricas','resumen'):
                registros = filas if tipo=='metricas' else datos['resumen']
                buf=io.StringIO()
                writer=csv.DictWriter(buf, fieldnames=['lote', *registros[0]])
                writer.writeheader()
                writer.writerows(dict(r,lote=lote) for r in registros)
                contenido, mime, ext = '\ufeff'+buf.getvalue(), 'text/csv', 'csv'
            elif tipo in ('trazas','recorrido'):
                contenido=json.dumps(datos[tipo], ensure_ascii=False)
                mime,ext='application/json','json'
            else:
                abort(404)
            return Response(contenido,mimetype=mime,headers={'Content-Disposition':
                f'attachment; filename="{lote}_SINTETICO_{tipo}.{ext}"'})
        detalle = {}
        for e in datos['recorrido']:
            if not e['ruta'].endswith('/evaluar'):
                continue
            d=e['entrada']
            texto=d.get('pregunta') or d.get('propuesta') or d.get('justificacion') or ' '.join(d.get('bloques',{}).values())
            if not texto:
                texto=' '.join(x['entrada'].get('nota','') for x in datos['recorrido']
                               if x['agente']==e['agente'] and x['ruta']=='fase4/fijar')
            notas=[t for t in datos['trazas'] if t['participant_id']==e['agente']
                   and t['event_type']=='response_evaluated' and t['attempt_id']==d['intento']]
            detalle.setdefault(e['agente'],[]).append((texto,e['completada'],notas))
        return render_template('simulaciones.html',lotes=lotes,lote=lote,filas=filas,
                               casos=datos['resumen'],detalle=detalle,total=filas[-1])
