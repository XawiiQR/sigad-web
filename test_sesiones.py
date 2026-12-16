"""Pruebas aisladas sin acceso a Supabase ni a Groq."""
import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch

import pandas as pd
from flask import Flask
from registro import registrar_estudio
from fase1 import registrar_fase1
from trazas import registrar_trazas
from contexto_dataset import crear_ficha


class TestSesiones(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        env = patch.dict(os.environ, SIGAD_INSTANCE=tmp.name, DATABASE_URL='', RENDER='',
                         SIGAD_ADMIN_KEY='', SIGAD_SECRET_KEY='', SIGAD_HTTPS='0')
        env.start()
        self.addCleanup(env.stop)
        self.app = Flask(__name__)
        self.app.testing = True
        registrar_trazas(self.app)
        registrar_fase1(self.app, pd.read_csv('Data/Data.csv', nrows=500), None)
        registrar_estudio(self.app, directo=True)

    def iniciar(self, cliente, ruta, anterior=False):
        h = {} if anterior else {'X-SiGAD-Practica':ruta}
        r = cliente.post('/api/iniciar', headers=h, json={'ruta':ruta})
        self.assertEqual(r.status_code, 200, r.data)
        datos = cliente.get('/api/mi-sesion', headers=h).get_json()
        self.assertEqual(datos['modo'], 'control' if ruta=='/sin-ayuda' else 'entrenamiento')
        return datos

    def fase1(self, cliente, ruta):
        codigo = self.iniciar(cliente,ruta)['codigo']
        h = {'X-SiGAD-Practica':ruta, 'X-SiGAD-Participant':codigo}
        r = cliente.post('/api/fase1/sesion', headers=h, json={'variable':'PM2.5','vista':'evolucion'})
        self.assertEqual(r.status_code,200,r.data)
        token = r.json['sesion']
        h['X-SiGAD-Session'] = token
        a = cliente.post('/api/fase1/accion',headers=h,json={'accion':'ayuda','revision':0})
        self.assertEqual(a.status_code, 403 if ruta=='/sin-ayuda' else 200)
        return codigo,token

    def test_contexto_comun_sin_avances(self):
        ficha = crear_ficha(pd.read_csv('Data/Data.csv'), 'Data/Data.csv')
        self.app.extensions['contexto_dataset'] = ficha
        self.assertEqual(ficha['estaciones'], 1)
        self.assertIn('aire', ficha['titulo'])
        variables = [v for grupo in ficha['grupos'] for v in grupo['variables']]
        self.assertEqual(len(variables), ficha['campos'])
        self.assertTrue(all(len(v) == 4 and all(v) for v in variables))
        cliente = self.app.test_client()
        for ruta in ('/sin-ayuda', '/con-ayuda'):
            info = self.iniciar(cliente, ruta)
            self.assertEqual(info['contexto'], ficha)
            h = {'X-SiGAD-Practica': ruta}
            r = cliente.post('/api/actividad', headers=h,
                             json=dict(codigo=info['codigo'], fase=0, segundos=12))
            self.assertEqual(r.status_code, 200)
            self.assertFalse(cliente.get('/api/mi-sesion', headers=h).json['tokens'])
            with self.app.extensions['estudio'].conexion() as sql:
                evento = sql("SELECT * FROM eventos WHERE codigo=?", (info['codigo'],)).fetchone()
                self.assertEqual((evento['accion'], evento['fase'], evento['detalle']),
                                 ('tiempo_contexto', 0, '12'))

    def test_contexto_otro_esquema(self):
        df = pd.DataFrame({'fecha': ['2026-12-01'], 'ventas': [10]})
        for ruta in ('Data/Data.csv', 'ventas.csv'):
            ficha = crear_ficha(df, ruta)
            self.assertNotIn('aire', ficha['titulo'])
            self.assertEqual(ficha['campos'], 2)
            self.assertIn('01/12/2026', ficha['periodo'])
            self.assertIsNone(ficha['estaciones'])

    def test_dos_pestanas(self):
        c = self.app.test_client()
        x = self.fase1(c,'/con-ayuda')
        y = self.fase1(c,'/sin-ayuda')
        self.assertNotEqual(x[0],y[0])
        self.assertNotEqual(x[1],y[1])
        for ruta,par,otro in [('/con-ayuda',x,y),('/sin-ayuda',y,x)]:
            datos = self.iniciar(c,ruta)
            self.assertEqual((datos['codigo'],datos['tokens']['1']),par)
            h = {'X-SiGAD-Practica':ruta,'X-SiGAD-Session':otro[1]}
            self.assertEqual(c.get('/api/fase1/estado', headers=h).status_code,404)
        with self.app.extensions['estudio'].conexion() as sql:
            self.assertEqual(sql('SELECT COUNT(*) n FROM avances').fetchone()['n'],2)
            self.assertFalse(sql("SELECT 1 FROM eventos WHERE codigo=? AND accion='traza'",(y[0],)).fetchone())
            self.assertTrue(sql("SELECT 1 FROM eventos WHERE codigo=? AND accion='traza'",(x[0],)).fetchone())

    def test_recupera_cookie_anterior(self):
        c = self.app.test_client()
        original = self.iniciar(c,'/sin-ayuda',True)
        self.assertNotEqual(original['codigo'],self.iniciar(c,'/con-ayuda')['codigo'])
        self.assertEqual(original,self.iniciar(c,'/sin-ayuda'))

    def test_entrega_aislada(self):
        c=self.app.test_client()
        x=self.fase1(c,'/sin-ayuda')
        y=self.fase1(c,'/con-ayuda')
        with self.app.extensions['estudio'].conexion() as sql:
            sql("UPDATE personas SET fase=5 WHERE codigo=?",(x[0],))
            sql("INSERT INTO avances VALUES(?,5,'demo',1,1,'hoy',?)",(x[0],b'prueba'))
        persona=dict(id='demo',alias='P01',test_order='BA')
        with patch('registro.buscar_pretest',return_value=persona):
            r=c.post('/api/vincular',headers={'X-SiGAD-Practica':'/sin-ayuda'},
                     json={'codigo':x[0],'dni':'00123456'})
        self.assertEqual(r.status_code,200)
        self.assertEqual(c.get('/api/mi-sesion',headers={'X-SiGAD-Practica':'/sin-ayuda'}).status_code,401)
        self.assertEqual(self.iniciar(c,'/con-ayuda')['codigo'],y[0])

    def test_filtros_seguimiento(self):
        c=self.app.test_client()
        reg=self.app.extensions['estudio']
        c.post('/api/ingreso',json={'codigo':'ADMIN','clave':reg.admin})
        with reg.conexion() as sql:
            for codigo,alias in [('real','P01'),('ensayo','P0'),('pendiente',None)]:
                sql("INSERT INTO personas(codigo,clave,grupo,secuencia) VALUES(?,?,?,?)",
                    (codigo,'','control','AB'))
                if alias:
                    sql("INSERT INTO enlaces_estudio VALUES(?,?,?,?,?)",(codigo,codigo,alias,'control','hoy'))
                reg.evento(sql,{'codigo':codigo,'jornada':1},'traza',1,
                           {'timestamp':'hoy','participant_id':codigo})
        for vista,codigo in [('finalizadas','real'),('pendientes','pendiente'),('ensayos','ensayo')]:
            filas=c.get('/api/admin/panel?vista='+vista).json['personas']
            self.assertEqual([p['codigo'] for p in filas],[codigo])
        for tipo in ('resumen','eventos','trazas'):
            texto=c.get('/api/admin/exportar/'+tipo+'?vista=finalizadas').get_data(as_text=True)
            self.assertIn('real',texto)
            self.assertNotIn('pendiente',texto)
            self.assertNotIn('ensayo',texto)
        self.assertEqual(len(c.get('/api/admin/exportar/trazas?codigo=pendiente').json),1)

    def test_ocho_en_paralelo(self):
        inicio = Barrier(8)
        def practicar(i):
            cliente = self.app.test_client()
            inicio.wait(timeout=15)
            return self.fase1(cliente,'/con-ayuda')
        with ThreadPoolExecutor(max_workers=8) as pool:
            pares = list(pool.map(practicar, range(8)))
        self.assertEqual(len({c for c,t in pares}),8)
        self.assertEqual(len({t for c,t in pares}),8)


if __name__=='__main__':
    unittest.main()
