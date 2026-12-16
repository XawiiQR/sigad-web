"""Registro del estudio. SQLite local o PostgreSQL mediante DATABASE_URL."""
import csv
import hashlib
import hmac
import io
import json
import math
import os
import pickle
import re
import secrets
import sqlite3
import time
import zlib
from collections import OrderedDict
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from flask import (Response, abort, g, has_request_context, jsonify, redirect,
                   request, send_from_directory, session)
from flask.sessions import SecureCookieSessionInterface
from werkzeug.local import LocalProxy
from werkzeug.security import check_password_hash, generate_password_hash

INSTRUMENTOS = ('perfil', 'mini_vlat', 'quiz1', 'quiz2', 'pretest', 'postest', 'transferencia',
                'sus', 'nasa_tlx', 'guiado', 'entrevista')
CAMPOS = ('codigo', 'instrumento', 'forma', 'fecha', 'puntaje', 'maximo')
CABECERAS = ['X-SiGAD-Session'] + [f'X-SiGAD-Phase{i}' for i in range(2, 6)]


def ahora():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def sesiones_fase(numero):
    # En las pruebas unitarias las fases se instancian sin registro.
    locales = OrderedDict()
    def actuales():
        if has_request_context() and hasattr(g, 'fases'):
            return g.fases[numero]
        return locales
    return LocalProxy(actuales)


def clave_local(carpeta, nombre):
    valor = os.getenv(nombre)
    if valor:
        minimo = 8 if nombre == 'SIGAD_ADMIN_KEY' else 16
        if len(valor) < minimo:
            raise RuntimeError(f'{nombre} necesita al menos {minimo} caracteres.')
        return valor
    if os.getenv('DATABASE_URL') or os.getenv('RENDER'):
        raise RuntimeError(f'Falta configurar {nombre}.')
    ruta = carpeta / nombre
    if not ruta.exists():
        with ruta.open('x', encoding='ascii') as f:
            f.write(secrets.token_urlsafe(32))
    return ruta.read_text(encoding='ascii').strip()


class Registro:
    def __init__(self, carpeta):
        self.url = os.getenv('DATABASE_URL')
        self.base = carpeta / 'estudio.sqlite3'
        self.firma = clave_local(carpeta, 'SIGAD_SECRET_KEY').encode()
        self.admin = clave_local(carpeta, 'SIGAD_ADMIN_KEY')
        if self.url:
            from psycopg.rows import dict_row
            opciones = dict(row_factory=dict_row, connect_timeout=10, prepare_threshold=None)
            if os.getenv("RENDER"):
                opciones["sslmode"] = "require"
            try:
                from psycopg_pool import ConnectionPool
            except ImportError:
                # Compatibilidad con instalaciones locales anteriores.
                from psycopg import connect
                self.abrir = lambda: connect(self.url, **opciones)
            else:
                self.pool = ConnectionPool(self.url, kwargs=opciones, min_size=1, max_size=4,
                                           timeout=12, max_idle=120,
                                           check=ConnectionPool.check_connection, open=True)
                self.abrir = self.pool.connection
        with self.conexion() as sql:
            if self.url and os.getenv("SIGAD_PRIVATE_SCHEMA") == "1":
                sql("CREATE SCHEMA IF NOT EXISTS sigad_estudio")
                sql("REVOKE ALL ON SCHEMA sigad_estudio FROM PUBLIC")
            sql("""CREATE TABLE IF NOT EXISTS personas(
                codigo TEXT PRIMARY KEY, clave TEXT NOT NULL, grupo TEXT NOT NULL,
                secuencia TEXT NOT NULL, jornada INTEGER NOT NULL DEFAULT 1,
                fase INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0,
                acceso TEXT, ultimo TEXT, activa INTEGER NOT NULL DEFAULT 1)""")
            sql("""CREATE TABLE IF NOT EXISTS avances(
                codigo TEXT, fase INTEGER, token TEXT, nivel INTEGER, completa INTEGER,
                fecha TEXT, estado BYTEA NOT NULL, PRIMARY KEY(codigo,fase))""")
            sql("""CREATE TABLE IF NOT EXISTS pruebas(
                codigo TEXT REFERENCES personas(codigo), instrumento TEXT, forma TEXT,
                fecha TEXT, puntaje REAL, maximo REAL, registrado TEXT,
                PRIMARY KEY(codigo,instrumento))""")
            sql("""CREATE TABLE IF NOT EXISTS eventos(
                id TEXT PRIMARY KEY, codigo TEXT, jornada INTEGER, fecha TEXT,
                fase INTEGER, accion TEXT, detalle TEXT)""")
            sql("CREATE INDEX IF NOT EXISTS eventos_codigo ON eventos(codigo,fecha)")
            sql("""CREATE TABLE IF NOT EXISTS enlaces_estudio(
                codigo TEXT PRIMARY KEY REFERENCES personas(codigo),
                participante TEXT NOT NULL UNIQUE, alias_test TEXT NOT NULL,
                grupo_estudio TEXT NOT NULL CHECK (grupo_estudio IN ('experimental','control')),
                fecha TEXT NOT NULL)""")
            campo = "grupo_estudio TEXT CHECK (grupo_estudio IN ('experimental','control'))"
            if self.url:
                sql("ALTER TABLE enlaces_estudio ADD COLUMN IF NOT EXISTS " + campo)
            elif not any(c['name']=='grupo_estudio' for c in sql("PRAGMA table_info(enlaces_estudio)")):
                sql("ALTER TABLE enlaces_estudio ADD COLUMN " + campo)
            sql("""UPDATE enlaces_estudio SET grupo_estudio=(
                   SELECT CASE grupo WHEN 'entrenamiento' THEN 'experimental'
                          WHEN 'control' THEN 'control' END
                   FROM personas WHERE personas.codigo=enlaces_estudio.codigo)
                   WHERE grupo_estudio IS NULL""")
            sql("""CREATE TABLE IF NOT EXISTS simulaciones_oe3(
                lote TEXT PRIMARY KEY CHECK (substr(lote,1,4)='SIM-'),
                creado TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                datos JSONB NOT NULL)""")
            sql("""CREATE TABLE IF NOT EXISTS intentos(
                origen TEXT PRIMARY KEY, inicio INTEGER, cantidad INTEGER)""")

    @contextmanager
    def conexion(self):
        if self.url:
            # connection() confirma o revierte la transacción antes de devolver la conexión.
            with self.abrir() as db:
                if os.getenv("SIGAD_PRIVATE_SCHEMA") == "1":
                    db.execute("SET LOCAL search_path TO sigad_estudio")
                yield lambda q, args=(): db.execute(q.replace('?', '%s'), args)
            return
        db = sqlite3.connect(self.base, timeout=20)
        db.row_factory = sqlite3.Row
        try:
            db.execute('PRAGMA foreign_keys=ON')
            yield lambda q, args=(): db.execute(q, args)
            db.commit()
        finally:
            db.close()

    def codificar(self, codigo, fase, estado):
        # Solo se serializan objetos internos. La firma se verifica antes de deserializar.
        datos = zlib.compress(pickle.dumps(estado, protocol=5), 1)
        return self.sello(codigo, fase, datos) + datos

    def sello(self, codigo, fase, datos):
        return hmac.digest(self.firma, f'sigad-v1:{codigo}:{fase}:'.encode() + datos, 'sha256')

    def leer(self, codigo, fase, bloque):
        datos = bytes(bloque)
        if not hmac.compare_digest(datos[:32], self.sello(codigo, fase, datos[32:])):
            raise ValueError('El respaldo de la sesión no pasó la verificación.')
        estado = pickle.loads(zlib.decompress(datos[32:]))
        estado['ultima_actividad'] = time.monotonic()
        return estado

    def evento(self, sql, persona, accion, fase=0, detalle=None):
        sql('INSERT INTO eventos VALUES(?,?,?,?,?,?,?)',
            (secrets.token_hex(12), persona['codigo'], persona['jornada'], ahora(),
             fase, accion, json.dumps(detalle, ensure_ascii=False)))

    def guardar(self, respuesta):
        fase = getattr(g, 'guardar_fase', None)
        if not fase or respuesta.status_code >= 400 or not g.fases[fase]:
            return respuesta
        p = g.persona
        estado = next(reversed(g.fases[fase].values()))
        bloque = self.codificar(p['codigo'], fase, estado)
        with self.conexion() as sql:
            cambio = sql("""UPDATE personas SET version=version+1,fase=?,ultimo=?
                         WHERE codigo=? AND version=? AND acceso=? AND activa=1""",
                         (fase, ahora(), p['codigo'], p['version'], p['acceso']))
            if not cambio.rowcount:
                return jsonify(error='La sesión cambió. Recarga la página antes de continuar.'), 409
            # Un cambio real en el origen requiere volver a validar las fases dependientes.
            if g.nuevo_origen != (estado['token'], estado.get('revision')):
                sql('DELETE FROM avances WHERE codigo=? AND fase>?', (p['codigo'], fase))
            sql("""INSERT INTO avances VALUES(?,?,?,?,?,?,?)
                 ON CONFLICT(codigo,fase) DO UPDATE SET token=excluded.token,
                 nivel=excluded.nivel,completa=excluded.completa,fecha=excluded.fecha,
                 estado=excluded.estado""",
                (p['codigo'], fase, estado['token'], estado['motor'].nivel,
                 int(estado.get('completada', False)), ahora(), bloque))
            self.evento(sql, p, request.path, fase, {'nivel': estado['motor'].nivel,
                        'completa': bool(estado.get('completada')), 'revision': estado.get('revision')})
            for traza in g.trazas:
                traza['participant_id'] = p['codigo']
                self.evento(sql, p, 'traza', fase, traza)
        return respuesta


def descargar(nombre, filas, columnas):
    texto = io.StringIO()
    writer = csv.writer(texto)
    writer.writerow(columnas)
    for fila in filas:
        writer.writerow([fila[c] for c in columnas])
    return Response('\ufeff' + texto.getvalue(), mimetype='text/csv',
                    headers={'Content-Disposition': f'attachment; filename={nombre}.csv'})


def validar_prueba(fila, persona):
    codigo, instrumento, forma, fecha, puntos, maximo = [str(fila[k] if fila.get(k) is not None else '').strip() for k in CAMPOS]
    if not persona or instrumento not in INSTRUMENTOS:
        raise ValueError('Código o instrumento desconocido.')
    forma = forma.upper()
    if instrumento in ('pretest', 'postest'):
        esperada = persona['secuencia'][int(instrumento == 'postest')]
        if forma != esperada:
            raise ValueError(f'{codigo} requiere la forma {esperada} en {instrumento}.')
    elif forma:
        raise ValueError('La forma solo se aplica al pretest y postest.')
    if not fecha or len(fecha) > 35:
        raise ValueError('Indica una fecha ISO, por ejemplo 2026-12-13.')
    datetime.fromisoformat(fecha)
    if puntos or maximo:
        puntos, maximo = float(puntos), float(maximo)
        if not (math.isfinite(maximo) and maximo > 0 and 0 <= puntos <= maximo):
            raise ValueError('Revisa el puntaje y su máximo.')
    else:
        puntos = maximo = None
    return codigo, instrumento, forma, fecha, puntos, maximo, ahora()


def buscar_pretest(sql, dni):
    clave = bytes.fromhex(os.environ.get("DNI_KEY_HEX", ""))
    if len(clave) != 32:
        raise ValueError("Configuración de enlace incompleta")
    huella = hmac.digest(clave, dni.encode("ascii"), "sha256")
    if dni == "00000000":
        huella = hashlib.sha256(b"sigad:ensayo:" + huella).digest()
    return sql("""SELECT p.id,p.alias,p.test_order
        FROM sigad.participants p WHERE p.dni_hash=? AND p.active
        AND EXISTS (SELECT 1 FROM sigad.sessions s WHERE s.participant_id=p.id
                    AND s.stage='pretest' AND s.submitted_at IS NOT NULL)""", (huella,)).fetchone()


GRUPOS_WEB = {'/sin-ayuda': 'control', '/con-ayuda': 'entrenamiento', '/': 'entrenamiento'}


def modalidad_web():
    if not has_request_context():
        return None
    ruta = request.path
    if ruta in ('/api/iniciar', '/api/mi-sesion', '/api/actividad', '/api/vincular') or ruta.startswith('/api/fase'):
        return GRUPOS_WEB.get(request.headers.get('X-SiGAD-Practica'))
    return None


class SesionesPractica(SecureCookieSessionInterface):
    """Distingue las dos prácticas y el panel, incluso en solicitudes simultáneas."""
    def get_cookie_name(self, app):
        base = super().get_cookie_name(app)
        grupo = modalidad_web()
        return f'{base}_{grupo}' if grupo else base


def registrar_estudio(app, directo=False):
    if directo and os.getenv('DATABASE_URL'):
        os.environ['SIGAD_PRIVATE_SCHEMA'] = '1'
    carpeta = Path(os.getenv('SIGAD_INSTANCE', app.instance_path))
    carpeta.mkdir(parents=True, exist_ok=True)
    reg = Registro(carpeta)
    app.extensions['estudio'] = reg
    app.config.update(SECRET_KEY=reg.firma, SESSION_COOKIE_HTTPONLY=True,
                      SESSION_COOKIE_SAMESITE='Strict', SESSION_COOKIE_NAME='sigad',
                      SESSION_COOKIE_SECURE=bool(os.getenv('RENDER')) or os.getenv('SIGAD_HTTPS') == '1',
                      PERMANENT_SESSION_LIFETIME=timedelta(hours=8),
                      SESSION_REFRESH_EACH_REQUEST=False, MAX_CONTENT_LENGTH=2_000_000)

    def pagina(nombre):
        return send_from_directory(Path(app.root_path) / 'front', nombre)

    if directo:
        app.session_interface = SesionesPractica()

        @app.get('/sin-ayuda')
        @app.get('/con-ayuda')
        def entrada_directa():
            return pagina('index.html')

        @app.post('/api/iniciar')
        def comenzar():
            datos = request.get_json()
            enlaces = GRUPOS_WEB
            ruta = datos.get('ruta') if isinstance(datos, dict) else None
            if not isinstance(ruta, str) or ruta not in enlaces:
                abort(400)
            grupo = modalidad_web()
            if grupo and grupo != enlaces[ruta]:
                abort(400)
            if not grupo and request.headers.get('X-SiGAD-Practica'):
                abort(400)
            reiniciar_local = (
                bool(datos.get('nueva'))
                and not reg.url
                and not os.getenv('RENDER')
            )
            with reg.conexion() as sql:
                # Recuperar una práctica previa al despliegue solo en su modalidad original.
                anterior = None if reiniciar_local else session
                if not reiniciar_local and grupo and not session.get('codigo'):
                    anterior = SecureCookieSessionInterface().open_session(app, request)
                if anterior and anterior.get('codigo'):
                    actual = sql('SELECT grupo,activa FROM personas WHERE codigo=? AND acceso=?',
                                 (anterior['codigo'], anterior.get('acceso'))).fetchone()
                    if actual and (actual['grupo'] == enlaces[ruta] or (not grupo and ruta == '/')):
                        if not actual['activa']:
                            return jsonify(error='La práctica está pausada.'), 409
                        if not session.get('codigo'):
                            session.update(codigo=anterior['codigo'], acceso=anterior['acceso'])
                            session.permanent = True
                        return jsonify(ok=True)
                    if actual and (not grupo or session.get('codigo')):
                        return jsonify(error='Recarga la página para actualizar SiGAD.'), 409
                codigo = 'S' + secrets.token_hex(10)
                acceso = secrets.token_urlsafe(24)
                sql("""INSERT INTO personas(codigo,clave,grupo,secuencia,acceso,ultimo)
                    VALUES(?,?,?,?,?,?)""", (codigo,'',enlaces[ruta],'-',acceso,ahora()))
            session.update(codigo=codigo, acceso=acceso)
            session.permanent = True
            return jsonify(ok=True)

        @app.post('/api/vincular')
        def vincular():
            p = g.persona
            datos = request.get_json()
            dni = datos.get('dni') if isinstance(datos,dict) else None
            if not isinstance(dni,str) or not re.fullmatch('[0-9]{8}',dni):
                return jsonify(error='Escribe los ocho dígitos del DNI.'),400
            if datos.get('codigo') != p['codigo']:
                abort(409)
            fallo = 'No se pudo vincular. Revisa el DNI o consulta al investigador.'
            with reg.conexion() as sql:
                if not sql("""SELECT 1 FROM avances WHERE codigo=? AND fase=5 AND completa=1""",
                           (p['codigo'],)).fetchone():
                    return jsonify(error='Primero confirma la conclusión.'),409
                if sql("SELECT COUNT(*) AS n FROM eventos WHERE codigo=? AND accion='intento_enlace'",
                       (p['codigo'],)).fetchone()['n'] >= 6:
                    return jsonify(error='Consulta al investigador para revisar tu entrega.'),429
                if not reg.url and not app.testing:
                    return jsonify(error='El investigador debe configurar la conexión del estudio.'),503
                try:
                    persona = buscar_pretest(sql, dni)
                except ValueError:
                    return jsonify(error='El investigador debe revisar la clave de enlace.'),503
                reg.evento(sql,p,'intento_enlace',5)
                grupo = {'entrenamiento':'experimental','control':'control'}.get(p['grupo'])
                if not persona or not grupo:
                    return jsonify(error=fallo),409
                enlace = sql("""INSERT INTO enlaces_estudio(codigo,participante,alias_test,grupo_estudio,fecha)
                    VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING""",
                    (p['codigo'],str(persona['id']),persona['alias'],grupo,ahora()))
                if not enlace.rowcount:
                    return jsonify(error=fallo),409
                cambio = sql("""UPDATE personas SET secuencia=?,acceso=NULL,version=version+1
                    WHERE codigo=? AND version=? AND acceso=? AND fase=5""",
                    (persona['test_order'] or '-',p['codigo'],p['version'],p['acceso']))
                if not cambio.rowcount:
                    abort(409)
                reg.evento(sql,p,'practica_vinculada',5,{'grupo_estudio':grupo})
            session.pop('codigo',None)
            session.pop('acceso',None)
            return jsonify(ok=True)

    @app.before_request
    def acceso():
        g.inicio_peticion = time.perf_counter()
        ruta = request.path
        if request.method not in ('GET', 'HEAD'):
            if request.headers.get('Sec-Fetch-Site') == 'cross-site' or not request.is_json:
                return jsonify(error='Solicitud no admitida.'), 403
        if ruta == '/investigador/simulaciones':
            return
        if ruta == '/front/seguimiento.html':
            return redirect('/investigador#seguimiento')
        if ruta == '/front/practicas.html':
            return redirect('/investigador')
        if ruta in ('/front/index.html', '/front/panel.html', '/front/acceso.html'):
            return redirect('/investigador' if ruta.endswith('panel.html') else '/')
        if directo and ruta in ('/oe1', '/api/oe1', '/', '/con-ayuda', '/sin-ayuda', '/api/iniciar'):
            return
        if ruta in ('/api/ingreso', '/api/salir', '/investigador') or ruta.startswith('/front/'):
            return
        if ruta == '/api/experimento-lightva' and session.get('admin'):
            return
        if ruta.startswith('/api/admin/'):
            if not session.get('admin'):
                return jsonify(error='Inicia sesión como investigador.'), 403
            if directo and request.method == 'POST':
                abort(403)
            return
        with reg.conexion() as sql:
            p = sql('SELECT * FROM personas WHERE codigo=? AND acceso=? AND activa=1',
                    (session.get('codigo'), session.get('acceso'))).fetchone()
            if not p:
                if ruta == '/':
                    return pagina('acceso.html')
                return jsonify(error='Inicia sesión para continuar.'), 401
            if directo and modalidad_web() and p['grupo'] != modalidad_web():
                abort(403)
            g.persona = dict(p)
            if directo and ruta == '/api/vincular':
                return
            if ruta in ('/', '/api/mi-sesion', '/api/actividad'):
                return
            m = re.fullmatch(r'/api/fase([1-5])/[^/]+', ruta)
            if not m:
                return jsonify(error='Recurso reservado.'), 403
            fase = int(m[1])
            if p['grupo'] == 'control':
                recurso = ruta.rsplit('/', 1)[-1]
                datos = request.get_json(silent=True) if request.method == 'POST' else None
                pide_ayuda = (recurso in ('accion', 'operacion') and isinstance(datos, dict)
                              and datos.get(recurso) in ('ayuda', 'prescribir'))
                if recurso in ('apoyo', 'apoyo-avanzado') or pide_ayuda:
                    return jsonify(error='Esta sesión solo permite trabajo autónomo (L1).'), 403
            g.fases = {i: OrderedDict() for i in range(1, 6)}
            g.trazas = []
            g.nuevo_origen = None
            inicio = ruta.endswith('/sesion')
            if request.headers.get('X-SiGAD-Participant', p['codigo']) != p['codigo']:
                return jsonify(error='El participante cambió. Recarga la página.'), 409
            request.environ['HTTP_X_SIGAD_PARTICIPANT'] = p['codigo']
            request.environ['HTTP_X_SIGAD_MODE'] = p['grupo']
            if request.method == 'GET' and ruta in ('/api/fase1/perfil', '/api/fase1/grafico'):
                return
            for row in sql('SELECT * FROM avances WHERE codigo=? AND fase BETWEEN ? AND ?',
                           (p['codigo'], fase - int(inicio), fase)):
                n = row['fase']
                estado = reg.leer(p['codigo'], n, row['estado'])
                g.fases[n][row['token']] = estado
                if n == fase:
                    g.nuevo_origen = (estado['token'], estado.get('revision'))
            if inicio and fase == 1 and g.fases[1]:
                return jsonify(error='Ya tienes una sesión guardada. Recarga para recuperarla.'), 409
            if request.method == 'POST':
                g.guardar_fase = fase

    @app.after_request
    def finalizar(respuesta):
        antes_guardar = time.perf_counter()
        if respuesta.status_code < 400:
            guardada = reg.guardar(respuesta)
            if isinstance(guardada, tuple):
                respuesta = app.make_response(guardada)
        if request.path.startswith('/api/') and hasattr(g, 'inicio_peticion'):
            proceso = (antes_guardar - g.inicio_peticion) * 1000
            guardado = (time.perf_counter() - antes_guardar) * 1000
            respuesta.headers['Server-Timing'] = f'proceso;dur={proceso:.1f}, guardado;dur={guardado:.1f}'
        estatico = request.endpoint == 'archivos_front' and request.path.endswith(('.js', '.css'))
        respuesta.headers['Cache-Control'] = 'public, no-cache' if estatico and respuesta.status_code in (200, 304) else 'no-store'
        respuesta.headers['X-Content-Type-Options'] = 'nosniff'
        respuesta.headers['X-Frame-Options'] = 'DENY'
        return respuesta

    @app.get('/investigador')
    def investigador():
        return pagina(('practicas.html' if directo else 'panel.html') if session.get('admin') else 'acceso.html')

    @app.post('/api/ingreso')
    def ingresar():
        d = request.get_json()
        if not isinstance(d, dict):
            return jsonify(error='Datos de ingreso no válidos.'), 400
        codigo = str(d.get('codigo', '')).strip().upper()
        clave = str(d.get('clave', ''))
        admin = codigo == 'ADMIN'
        if directo and not admin:
            abort(403)
        origen = hashlib.sha256(f'{request.remote_addr}:{codigo[:12]}'.encode()).hexdigest()
        with reg.conexion() as sql:
            t = int(time.time())
            sql('DELETE FROM intentos WHERE inicio<?', (t-600,))
            sql("""INSERT INTO intentos VALUES(?,?,1) ON CONFLICT(origen)
                   DO UPDATE SET cantidad=intentos.cantidad+1""", (origen, t))
            if sql('SELECT cantidad FROM intentos WHERE origen=?', (origen,)).fetchone()['cantidad'] > 10:
                return jsonify(error='Demasiados intentos. Espera diez minutos.'), 429
            p = sql('SELECT * FROM personas WHERE codigo=? AND activa=1', (codigo,)).fetchone()
            ok = hmac.compare_digest(clave.encode(), reg.admin.encode()) if admin else (
                p and len(clave) <= 128 and check_password_hash(p['clave'], clave))
            if not ok:
                return jsonify(error='Código o clave incorrectos.'), 401
            sql('DELETE FROM intentos WHERE origen=?', (origen,))
            if not admin and p['grupo'] == 'pendiente':
                return jsonify(error='Tu código está registrado. Falta asignar el grupo después del pretest.'), 409
            if not (directo and admin):
                session.clear()
            session.permanent = True
            if admin:
                session['admin'] = True
            else:
                session.update(codigo=codigo, acceso=secrets.token_urlsafe(24))
                sql('UPDATE personas SET acceso=?,ultimo=? WHERE codigo=?',
                    (session['acceso'], ahora(), codigo))
                reg.evento(sql, p, 'ingreso')
        return jsonify(destino='/investigador' if admin else '/')

    @app.post('/api/salir')
    def salir():
        if directo:
            session.pop('admin',None)
            return jsonify(ok=True)
        with reg.conexion() as sql:
            p = sql('SELECT * FROM personas WHERE codigo=? AND acceso=?',
                    (session.get('codigo'), session.get('acceso'))).fetchone()
            if p:
                reg.evento(sql, p, 'salida', p['fase'])
                sql('UPDATE personas SET acceso=NULL WHERE codigo=?', (p['codigo'],))
        session.clear()
        return jsonify(ok=True)

    @app.get('/api/mi-sesion')
    def mi_sesion():
        p = g.persona
        with reg.conexion() as sql:
            tokens = {str(r['fase']): r['token'] for r in sql(
                'SELECT fase,token FROM avances WHERE codigo=?', (p['codigo'],))}
        return jsonify(codigo=p['codigo'], modo=p['grupo'], jornada=p['jornada'],
                       fase=p['fase'], tokens=tokens, contexto=app.extensions.get('contexto_dataset'))

    @app.post('/api/actividad')
    def actividad():
        datos = request.get_json()
        p = g.persona
        segundos = datos.get('segundos')
        fase = datos.get('fase')
        if (datos.get('codigo') != p['codigo'] or type(segundos) is not int
                or not 1 <= segundos <= 30 or type(fase) is not int or fase not in range(6)):
            return jsonify(error='Intervalo no válido.'), 400
        with reg.conexion() as sql:
            reg.evento(sql, p, 'tiempo_activo' if fase else 'tiempo_contexto', fase, segundos)
        return jsonify(ok=True)

    registrar_panel(app, reg)
    if directo:
        from exportacion_oe import registrar_exportacion
        registrar_exportacion(app, reg)
        from oe1 import registrar_oe1
        registrar_oe1(app, reg, buscar_pretest, ahora)
        from simulaciones import registrar_simulaciones
        registrar_simulaciones(app, reg)


def registrar_panel(app, reg):
    # SIM- se reserva para prácticas sintéticas sin DNI.
    normal = " WHERE substr(p.codigo,1,4)<>'SIM-'"
    sim = " WHERE substr(p.codigo,1,4)='SIM-'"

    finales = "SELECT codigo FROM enlaces_estudio WHERE substr(codigo,1,4)<>'SIM-' AND alias_test NOT IN ('P0','PRUEBA')"
    filtros = {
        'finalizadas': ' WHERE p.codigo IN (' + finales + ')',
        'pendientes': normal + ' AND e.codigo IS NULL',
        'simuladas': sim,
        'simuladas_finalizadas': sim + ' AND e.codigo IS NOT NULL',
        'ensayos': " WHERE e.alias_test IN ('P0','PRUEBA')",
    }

    def informe(sql, vista=None):
        filas = []
        for p in sql("""SELECT p.codigo,p.grupo,p.secuencia,p.jornada,p.fase,p.ultimo,p.activa,e.alias_test,e.grupo_estudio
                     FROM personas p LEFT JOIN enlaces_estudio e ON e.codigo=p.codigo""" + filtros.get(vista, normal) + " ORDER BY e.alias_test,p.codigo"):
            fila = dict(p)
            if p['codigo'].startswith('SIM-'):
                fila.update(avances=[], pruebas=[], segundos_activos=None)
                filas.append(fila)
                continue
            codigo = (p['codigo'],)
            fila['avances'] = [dict(r) for r in sql(
                'SELECT fase,nivel,completa,fecha FROM avances WHERE codigo=? ORDER BY fase', codigo)]
            fila['pruebas'] = [dict(r) for r in sql(
                'SELECT instrumento,forma,fecha,puntaje,maximo FROM pruebas WHERE codigo=? ORDER BY fecha', codigo)]
            fila['segundos_activos'] = sum(int(r['detalle']) for r in sql(
                "SELECT detalle FROM eventos WHERE codigo=? AND accion='tiempo_activo'", codigo))
            filas.append(fila)
        return filas

    @app.get('/api/admin/panel')
    def panel():
        with reg.conexion() as sql:
            return jsonify(personas=informe(sql, request.args.get("vista")), instrumentos=INSTRUMENTOS)

    @app.post('/api/admin/crear')
    def crear():
        d = request.get_json()
        cantidad = d.get('cantidad')
        if type(cantidad) is not int or not 1 <= cantidad <= 50:
            return jsonify(error='Indica una cantidad entre 1 y 50.'), 400
        with reg.conexion() as sql:
            inicio = sql("SELECT COUNT(*) AS n FROM personas WHERE substr(codigo,1,4)<>'SIM-'").fetchone()['n']
            secuencias = ['AB' if (inicio + i) % 2 == 0 else 'BA' for i in range(cantidad)]
            secrets.SystemRandom().shuffle(secuencias)
            nuevos = []
            for i, secuencia in enumerate(secuencias, inicio+1):
                codigo = f'P{i:02d}'
                clave = secrets.token_urlsafe(9)
                sql('INSERT INTO personas(codigo,clave,grupo,secuencia) VALUES(?,?,?,?)',
                    (codigo, generate_password_hash(clave), 'pendiente', secuencia))
                nuevos.append(dict(codigo=codigo, clave=clave, secuencia=secuencia))
        return jsonify(credenciales=nuevos)

    @app.post('/api/admin/cambiar')
    def cambiar():
        d = request.get_json()
        codigo, campo, valor = d.get('codigo'), d.get('campo'), d.get('valor')
        permitidos = {'grupo': ('entrenamiento', 'control', 'pendiente'),
                      'jornada': (1, 2), 'activa': (0, 1), 'clave': ('nueva',)}
        if campo not in permitidos or valor not in permitidos[campo]:
            return jsonify(error='Cambio no válido.'), 400
        with reg.conexion() as sql:
            p = sql('SELECT * FROM personas WHERE codigo=?', (codigo,)).fetchone()
            if not p:
                abort(404)
            if campo == 'grupo' and p['fase']:
                return jsonify(error='El grupo no puede cambiar tras iniciar la práctica.'), 409
            clave = secrets.token_urlsafe(9) if campo == 'clave' else None
            if clave:
                valor = generate_password_hash(clave)
            cambio = sql(f'UPDATE personas SET {campo}=?, acceso=NULL, version=version+1 WHERE codigo=? AND version=?',
                         (valor, codigo, p['version']))
            if not cambio.rowcount:
                return jsonify(error='Estado actualizado en otra pestaña. Recarga.'), 409
            reg.evento(sql, p, 'cambio_' + campo, detalle=None if clave else valor)
        return jsonify(clave=clave)

    @app.post('/api/admin/pruebas')
    def importar():
        d = request.get_json()
        try:
            filas = d.get('filas', [])
            if 'csv' in d:
                texto = d['csv'].lstrip('\ufeff')
                dialecto = csv.Sniffer().sniff(texto[:8192], delimiters=',;\t')
                lector = csv.DictReader(io.StringIO(texto), dialect=dialecto)
                filas = []
                for f in lector:
                    if 'codigo' in f and 'instrumento' in f:
                        filas.append(f)
                        continue
                    # En Forms solo se conservan las columnas explícitamente seleccionadas.
                    codigo = f[d['colCodigo']].strip().upper()
                    fecha = f[d['colFecha']].strip()
                    for formato in ('%d/%m/%Y %H:%M:%S', '%d/%m/%Y %H:%M', '%d/%m/%Y'):
                        try:
                            fecha = datetime.strptime(fecha, formato).isoformat()
                            break
                        except ValueError:
                            continue
                    nota = f[d['colNota']].strip() if d.get('colNota') else ''
                    puntos, _, base = nota.replace(',', '.').partition('/')
                    filas.append(dict(codigo=codigo, instrumento=d['instrumento'], forma=d.get('forma',''),
                                      fecha=fecha, puntaje=puntos, maximo=base or d.get('maximo','')))
            if not isinstance(filas, list) or not 1 <= len(filas) <= 1000:
                raise ValueError('Se requieren entre 1 y 1000 filas.')
            vistos = set()
            with reg.conexion() as sql:
                for n, f in enumerate(filas, 1):
                    if not isinstance(f, dict):
                        raise ValueError('Formato no válido.')
                    p = sql('SELECT * FROM personas WHERE codigo=?', (f.get('codigo'),)).fetchone()
                    datos = validar_prueba(f, p)
                    par = datos[:2]
                    if par in vistos or sql('SELECT 1 FROM pruebas WHERE codigo=? AND instrumento=?', par).fetchone():
                        raise ValueError(f'Registro repetido: {par[0]} / {par[1]}.')
                    vistos.add(par)
                    sql('INSERT INTO pruebas VALUES(?,?,?,?,?,?,?)', datos)
                    reg.evento(sql, p, 'registro_' + datos[1])
            return jsonify(total=len(filas))
        except (KeyError, TypeError, csv.Error, AttributeError):
            return jsonify(error='Revisa el separador y los encabezados del CSV.'), 400
        except ValueError as e:
            return jsonify(error=str(e)), 400

    @app.get('/api/admin/exportar/<tipo>')
    def exportar(tipo):
        codigo = request.args.get('codigo', '')
        vista = request.args.get('vista')
        if not vista and codigo.startswith('SIM-') and tipo == 'trazas':
            vista = 'simuladas'
        filtro = ('codigo IN (SELECT p.codigo FROM personas p LEFT JOIN enlaces_estudio e '
                  'ON e.codigo=p.codigo' + filtros.get(vista, normal) + ')')
        with reg.conexion() as sql:
            if tipo == 'pruebas':
                filas = sql('SELECT * FROM pruebas WHERE ' + filtro + ' ORDER BY codigo,fecha').fetchall()
                return descargar(tipo, filas, (*CAMPOS, 'registrado'))
            if tipo == 'resumen':
                filas = informe(sql, vista)
                for fila in filas:
                    for k in INSTRUMENTOS:
                        fila[k] = ''
                    for prueba in fila['pruebas']:
                        fila[prueba['instrumento']] = prueba['puntaje'] if prueba['puntaje'] is not None else 'Registrado'
                return descargar(tipo, filas, ('codigo','alias_test','grupo_estudio','grupo','secuencia','jornada','fase','ultimo','segundos_activos',*INSTRUMENTOS))
            if tipo == 'eventos':
                filas = sql('SELECT * FROM eventos WHERE ' + filtro + ' ORDER BY fecha,id').fetchall()
                return descargar(tipo, filas, ('codigo','jornada','fecha','fase','accion','detalle'))
            if tipo == 'trazas':
                filas = sql("""SELECT jornada,detalle FROM eventos WHERE accion='traza'
                               AND (codigo=? OR ?='') AND """ + filtro + ' ORDER BY fecha,id', (codigo,codigo))
                trazas = [dict(json.loads(r['detalle']), jornada=r['jornada']) for r in filas]
                trazas.sort(key=lambda t: t['timestamp'])
                return Response(json.dumps(trazas, ensure_ascii=False), mimetype='application/json',
                                headers={'Content-Disposition':'attachment; filename=trazas.json'})
            abort(404)

