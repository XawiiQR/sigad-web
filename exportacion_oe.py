"""Un corte de lectura por participante para analizar sin conexión."""
import json
import re
from datetime import datetime, timezone
from flask import Response, abort
from oe1 import KEYS


def depurar(valor, reemplazos):
    if isinstance(valor, dict):
        return {k: depurar(v, reemplazos) for k, v in valor.items()
                if not re.search(r'dni|password|token|secret|clave|cookie|api_key|authorization|email|ip_address', k, re.I)}
    if isinstance(valor, list):
        return [depurar(x, reemplazos) for x in valor]
    if isinstance(valor, str):
        for origen, destino in reemplazos.items():
            valor = valor.replace(origen, destino)
        return re.sub(r'(?<![\w.-])\d{8}(?![\w-])|[\w.+-]+@[\w.-]+\.[a-zA-Z]+', '[omitido]', valor)
    return valor


def construir(sql, alias):
    enlace = sql("""SELECT e.codigo,e.participante,e.grupo_estudio,e.fecha,p.test_order,p.consent_at
        FROM enlaces_estudio e JOIN sigad.participants p
        ON p.id::text=e.participante AND e.alias_test=p.alias
        WHERE e.alias_test=? AND substr(e.codigo,1,4)<>'SIM-'
        AND e.grupo_estudio IN ('experimental','control')""", (alias,)).fetchall()
    if len(enlace)!=1:
        abort(404)
    e=enlace[0]
    codigo, pid=e['codigo'], e['participante']
    def filas(q):
        return [dict(r) for r in sql(q,(codigo,))]
    guiado=filas('SELECT fecha,version,'+','.join(KEYS)+' FROM respuestas_oe1 WHERE codigo=?')
    instrumentos=filas('SELECT instrumento,forma,fecha,puntaje,maximo,registrado FROM pruebas WHERE codigo=? ORDER BY fecha')
    oe1=dict(guiado=guiado,complementarios=[i for i in instrumentos if i['instrumento'] in ('sus','nasa_tlx','entrevista','guiado')],entrevista_temas=[])
    oe2=dict(pretest=[],postest=[],transferencia=[],transferencia_resumen=[i for i in instrumentos if i['instrumento']=='transferencia'])
    sesiones={}
    for row in sql("""SELECT s.id::text AS session_id,s.evaluation_id,s.stage,v.form,s.started_at,s.submitted_at
        FROM sigad.sessions s JOIN sigad.evaluations v ON v.id=s.evaluation_id
        WHERE s.participant_id=? AND s.stage IN ('pretest','postest','transferencia')
        ORDER BY s.started_at,s.id""",(pid,)):
        ses=dict(row)
        ses['respuestas']=[]
        sesiones[ses['session_id']]=ses
        oe2[ses.pop('stage')].append(ses)
    for row in sql("""SELECT r.session_id::text AS sid,r.question_id::text AS question_id,
        q.position,q.skill,q.prompt,q.rubric,r.answer,r.seconds_spent,r.saved_at,
        n.suggested_score,n.final_score,n.reviewed_at,n.model_version,n.rubric_version
        FROM sigad.responses r JOIN sigad.sessions s ON s.id=r.session_id
        JOIN sigad.questions q ON q.id=r.question_id AND q.evaluation_id=s.evaluation_id
        LEFT JOIN sigad.scores n ON n.response_id=r.id
        WHERE s.participant_id=? AND s.stage IN ('pretest','postest','transferencia')
        ORDER BY r.session_id,q.position""",(pid,)):
        resp=dict(row)
        sesiones[resp.pop('sid')]['respuestas'].append(resp)
    avances=filas('SELECT fase,nivel,completa,fecha FROM avances WHERE codigo=? ORDER BY fase')
    for a in avances:
        a['completa']=bool(a['completa'])
    oe3=dict(avances=avances,trazas=[],tiempo_activo=[])
    for r in filas("""SELECT id,jornada,fase,fecha,accion,detalle FROM eventos
            WHERE codigo=? AND accion IN ('traza','tiempo_activo') ORDER BY fecha,id"""):
        detalle=r.pop('detalle')
        if r.pop('accion')=='traza':
            t=json.loads(detalle)
            if t.get('origen')=='SINTETICO':
                continue
            t.update(participant_id=alias,jornada=r['jornada'])
            oe3['trazas'].append(t)
        else:
            oe3['tiempo_activo'].append(dict(r,segundos=int(detalle)))
    oe3['trazas'].sort(key=lambda t:t['timestamp'])
    persona=dict(alias=alias,grupo=e['grupo_estudio'],secuencia=e['test_order'],par_id=None,
                 consent_at=e['consent_at'],fecha_vinculacion=e['fecha'],OE1=oe1,OE2=oe2,OE3=oe3)
    doc=dict(version='1.0',corte_utc=datetime.now(timezone.utc).isoformat(),participantes=[persona])
    return depurar(doc,{pid:alias,codigo:'PRACTICA-'+alias})


def registrar_exportacion(app,reg):
    @app.get('/api/admin/participante/<alias>.json')
    def exportar_participante(alias):
        if not re.fullmatch(r'P0*[1-9][0-9]{0,5}',alias):
            abort(404)
        if not reg.url:
            abort(503)
        with reg.conexion() as sql:
            sql('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
            doc=construir(sql,alias)
        cuerpo=json.dumps(doc,ensure_ascii=False,indent=2,default=str,allow_nan=False)
        return Response(cuerpo,mimetype='application/json',headers={
            'Content-Disposition':f'attachment; filename="SiGAD_{alias}.json"',
            'Cache-Control':'no-store'})
