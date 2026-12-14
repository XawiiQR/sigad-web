import csv, hashlib, io, re, time
from statistics import mean
from flask import jsonify, request, Response, render_template_string
from pathlib import Path

DIM = {'flexibilidad':['h1'], 'adaptabilidad':['h2','h3'],
       'oportunidad':['h17','h18'], 'pertinencia':[f'h{i}' for i in range(19,28)]}
KEYS = sum(DIM.values(), [])
TEXTOS = [
    'Pude ajustar la cantidad de ayuda que recibía según lo que necesitaba.',
    'Las orientaciones cambiaron a medida que avancé en la actividad.',
    'Las orientaciones se ajustaron a mi nivel de experiencia.',
    'Recibí orientación en el momento en que la necesitaba.',
    'Las orientaciones me permitieron seguir trabajando sin interrupciones innecesarias.',
    'Las orientaciones me ayudaron a continuar cuando no sabía cómo avanzar.',
    'Las orientaciones me ayudaron a cometer menos errores al realizar las tareas.',
    'Las orientaciones me ahorraron tiempo.',
    'Las orientaciones me ayudaron a razonar sobre los pasos del análisis.',
    'Las orientaciones me ayudaron a responder mi pregunta sobre los datos.',
    'Las orientaciones fueron adecuadas para la tarea que estaba realizando.',
    'Las orientaciones me ayudaron a descubrir patrones en los datos.',
    'Las orientaciones me dieron ideas para nuevas preguntas de investigación.',
    'Las orientaciones me dieron confianza en los resultados de mi análisis.'
]
DDL = """CREATE TABLE IF NOT EXISTS respuestas_oe1 (
    codigo TEXT PRIMARY KEY REFERENCES enlaces_estudio(codigo),
    fecha TEXT NOT NULL, version TEXT NOT NULL,
    """ + ', '.join(f'{k} SMALLINT NOT NULL CHECK ({k} BETWEEN 1 AND 7)' for k in KEYS) + ')'

def registrar_oe1(app, reg, buscar, ahora):
    with reg.conexion() as sql:
        sql(DDL)
        if reg.url:
            sql('ALTER TABLE respuestas_oe1 ENABLE ROW LEVEL SECURITY')
            sql('REVOKE ALL ON respuestas_oe1 FROM PUBLIC, anon, authenticated')

    @app.get('/oe1')
    def formulario_oe1():
        plantilla = Path(__file__).with_name('oe1.html').read_text(encoding='utf8')
        return render_template_string(plantilla, preguntas=list(zip(KEYS,TEXTOS,strict=True)))

    @app.post('/api/oe1')
    def guardar_oe1():
        datos = request.get_json(silent=True)
        if not isinstance(datos,dict) or not re.fullmatch('[0-9]{8}',str(datos.get('dni',''))) or not isinstance(datos.get('dni'),str):
            return jsonify(error='Revisa los ocho dígitos del DNI.'),400
        r = datos.get('respuestas')
        if not isinstance(r,dict) or set(r)!=set(KEYS) or any(type(v)!=int or not 1<=v<=7 for v in r.values()):
            return jsonify(error='Responde las 14 preguntas con valores del 1 al 7.'),400
        fallo = 'No se pudo registrar. Revisa tu DNI, comprueba si ya enviaste el cuestionario o consulta al investigador.'
        with reg.conexion() as sql:
            origen = hashlib.sha256(f'oe1:{request.remote_addr}'.encode()).hexdigest()
            t = int(time.time())
            sql("DELETE FROM intentos WHERE origen=? AND inicio<?",(origen,t-600))
            sql("""INSERT INTO intentos VALUES(?,?,1) ON CONFLICT(origen)
                   DO UPDATE SET cantidad=intentos.cantidad+1""",(origen,t))
            if sql('SELECT cantidad FROM intentos WHERE origen=?',(origen,)).fetchone()['cantidad']>15:
                return jsonify(error='Espera diez minutos antes de volver a intentar.'),429
            try:
                p = buscar(sql,datos['dni'])
            except ValueError:
                return jsonify(error='Consulta al investigador sobre la conexión del estudio.'),503
            if not p:
                return jsonify(error=fallo),409
            e = sql("""SELECT e.codigo FROM enlaces_estudio e JOIN avances a ON a.codigo=e.codigo
                       WHERE e.participante=? AND e.alias_test=? AND e.grupo_estudio='experimental'
                       AND a.fase=5 AND a.completa=1 AND substr(e.codigo,1,4)<>'SIM-'
                       AND e.alias_test NOT IN ('P0','PRUEBA')""",(str(p['id']),p['alias'])).fetchone()
            if not e:
                return jsonify(error=fallo),409
            valores = [e['codigo'],ahora(),'guiado-v1']+[r[k] for k in KEYS]
            ins = sql('INSERT INTO respuestas_oe1(codigo,fecha,version,'+','.join(KEYS)+') VALUES ('+
                      ','.join('?' for _ in valores)+') ON CONFLICT(codigo) DO NOTHING',tuple(valores))
            if not ins.rowcount:
                return jsonify(error=fallo),409
            return jsonify(ok=True)

    @app.get('/api/admin/oe1.csv')
    def exportar_oe1():
        f=io.StringIO()
        w=csv.writer(f)
        w.writerow(['alias','fecha','version',*[k.upper() for k in KEYS],*DIM])
        with reg.conexion() as sql:
            for row in sql("""SELECT e.alias_test,r.* FROM respuestas_oe1 r JOIN enlaces_estudio e USING(codigo)
                              WHERE e.grupo_estudio='experimental' AND substr(e.codigo,1,4)<>'SIM-'
                              AND e.alias_test NOT IN ('P0','PRUEBA') ORDER BY e.alias_test"""):
                w.writerow([row['alias_test'],row['fecha'],row['version'],*[row[k] for k in KEYS],
                            *[round(mean(row[k] for k in ks),4) for ks in DIM.values()]])
        return Response('\ufeff'+f.getvalue(),mimetype='text/csv',headers={
            'Content-Disposition':'attachment; filename=SiGAD_OE1.csv','Cache-Control':'no-store'})
