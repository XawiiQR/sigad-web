import tempfile, os, unittest
from unittest.mock import patch
from flask import Flask
from oe1 import KEYS
from registro import registrar_estudio

class TestOE1(unittest.TestCase):
    def test_formulario(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ,SIGAD_INSTANCE=tmp,DATABASE_URL='',RENDER=''), patch('registro.buscar_pretest',return_value={'id':'demo','alias':'P01'}):
            app=Flask(__name__)
            app.testing=True
            registrar_estudio(app,True)
            c=app.test_client()
            reg=app.extensions['estudio']
            self.assertEqual(c.get('/oe1').text.count('type="radio"'),98)
            self.assertEqual(c.get('/api/admin/oe1.csv').status_code,403)
            datos=dict(dni='00000001',respuestas=dict.fromkeys(KEYS,4))
            def enviar():
                return c.post('/api/oe1',json=datos).status_code
            self.assertEqual(enviar(),409)
            with reg.conexion() as sql:
                sql("INSERT INTO personas(codigo,clave,grupo,secuencia) VALUES('A','!','control','AB')")
                sql("INSERT INTO enlaces_estudio(codigo,participante,alias_test,grupo_estudio,fecha) VALUES('A','demo','P01','control','hoy')")
                sql("INSERT INTO avances VALUES('A',5,'t',1,1,'hoy',?)",(b'x',))
            self.assertEqual(enviar(),409)
            with reg.conexion() as sql:
                sql("UPDATE enlaces_estudio SET grupo_estudio='experimental'")
            datos['respuestas']['h1']=8
            self.assertEqual(enviar(),400)
            datos['respuestas']['h1']=7
            self.assertEqual(enviar(),200)
            self.assertEqual(enviar(),409)
            with c.session_transaction() as s:s['admin']=True
            csv=c.get('/api/admin/oe1.csv').text
            self.assertIn('P01,',csv)
            self.assertNotIn(datos['dni'],csv)
            self.assertTrue(csv.strip().endswith(',7,4,4,4'))
