import requests
import json
import logging
import os
import time
from pathlib import Path
from functools import cached_property
import prompts 
from dotenv import dotenv_values, load_dotenv

# 1. Cargar configuración
ARCHIVO_ENV = Path(__file__).resolve().with_name(".env")
load_dotenv(ARCHIVO_ENV)


def clave_groq():
    archivo = dotenv_values(ARCHIVO_ENV)
    for nombre in ("GROQ_API_KEY", "OPENAI_API_KEY"):
        for valor in (archivo.get(nombre), os.getenv(nombre)):
            if valor and valor.strip():
                return valor.strip()
    raise ValueError("Configura GROQ_API_KEY en el archivo .env de SiGAD.")


def evaluar_problema_groq(respuesta, contexto):
    return solicitar_json_groq(
        prompts.PROMPT_RUBRICA_FASE1,
        prompts.obtener_prompt_rubrica_fase1(respuesta, contexto),
    )


MODELOS_RESPALDO_GROQ = (
    "openai/gpt-oss-20b",
    "llama-3.3-70b-versatile",
    "llama-3.1-8b-instant",
)


def solicitar_json_groq(instrucciones, contenido, *, modelo=None, formato_json=True, max_tokens=4096):
    principal = modelo or os.getenv("SIGAD_FASE1_MODEL") or "openai/gpt-oss-20b"
    candidatos = list(dict.fromkeys([principal, *MODELOS_RESPALDO_GROQ]))
    resultado = None
    for idx_m, mod in enumerate(candidatos):
        entrada = {
            "model": mod,
            "messages": [
                {"role": "system", "content": instrucciones},
                {"role": "user", "content": contenido},
            ],
            "temperature": 0,
            "max_completion_tokens": max_tokens,
        }
        if formato_json:
            entrada["response_format"] = {"type": "json_object"}
        if mod in {"openai/gpt-oss-20b", "openai/gpt-oss-120b"}:
            entrada["reasoning_effort"] = "low"
        for intento in range(2):
            resultado = requests.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={"Authorization": f"Bearer {clave_groq()}"},
                json=entrada, timeout=20,
            )
            if resultado.status_code == 429:
                # Si todavía hay modelos de respaldo con cuota libre, rotar rápido.
                if intento == 0 and idx_m == len(candidatos) - 1:
                    try:
                        espera = min(4.0, max(1.0, float(resultado.headers.get("Retry-After", 2.0))))
                    except (TypeError, ValueError):
                        espera = 2.0
                    time.sleep(espera)
                    continue
                break
            break
        if resultado is not None and resultado.status_code != 429:
            break
    try:
        resultado.raise_for_status()
    except requests.HTTPError as error:
        error.modelo_solicitado = mod
        raise
    opcion = resultado.json()["choices"][0]
    if opcion.get("finish_reason") == "length":
        raise ErrorRespuestaEvaluacion("respuesta_truncada")
    contenido = opcion["message"].get("content")
    if not isinstance(contenido, str) or not contenido.strip():
        raise ErrorRespuestaEvaluacion("respuesta_vacia")
    contenido = contenido.strip()
    if not formato_json and contenido.startswith(("```json\n", "```\n")) and contenido.endswith("```"):
        contenido = contenido.split("\n", 1)[1][:-3].strip()
    return json.loads(contenido)


def contenido_analisis_f4(entrada, compacto=False):
    """Compacta solo la petición externa. Las cifras se validan antes con el gráfico completo."""
    objetivo = entrada.get("objetivo") or {}
    datos = {
        "objetivo": {k: objetivo[k] for k in ("pregunta", "variables") if k in objetivo},
        "rutas": [{k: ruta.get(k) for k in ("tipo", "variable", "secundaria")}
                  for ruta in entrada.get("rutas_objetivo", [])],
        "hallazgos": [],
    }
    if not compacto:
        datos["rubrica"] = entrada["rubrica"]["criterios"]
    for ev in entrada["hallazgos"]:
        item = {k: ev.get(k) for k in ("id", "tipo", "variable", "secundaria", "nota", "vista", "cifras",
                                        "cambios_de_medias_en_la_vista") if ev.get(k) is not None}
        comprobacion = ev.get("comprobacion", {})
        item["cifras_verificadas"] = [[c["citado"], c["origen"]] for c in comprobacion.get("cifras_verificadas", [])]
        item["cifras_no_respaldadas"] = comprobacion.get("cifras_no_respaldadas", [])
        item["alertas"] = [d.get("titulo") for d in ev.get("alertas", [])]
        item["consultas"] = ev.get("consultas", [])[-(2 if compacto else 6):]
        grupos = ev.get("grupos", [])
        if grupos:
            grupos = sorted(grupos, key=lambda g: str(g["categoria"]).casefold() not in ev["nota"].casefold())
            item["grupos_muestra"] = [[g[k] for k in ("categoria", "media", "mediana", "n")]
                                       for g in grupos[:4 if compacto else 12]]
            item["columnas_grupos"] = ["categoria", "media", "mediana", "n"]
        periodos = (ev.get("periodos") or {}).get("periodos", [])
        if periodos:
            item["periodos_seleccionados"] = periodos if len(periodos) <= 12 else periodos[:6] + periodos[-6:]
            item["total_seleccionados"] = len(periodos)
        for serie in ev.get("series", []):
            puntos = serie["puntos"]
            por_fecha = {p["periodo"]: p for p in puntos}
            fechas = [fecha for fecha in por_fecha if fecha in ev["nota"]]
            fechas.extend(item.get("periodos_seleccionados", []))
            if puntos:
                fechas.extend([puntos[0]["periodo"], puntos[-1]["periodo"]])
                if not periodos and not compacto:
                    fechas.extend(list(por_fecha)[::max(1, len(puntos) // 8)])
            muestra = [por_fecha[f] for f in dict.fromkeys(fechas) if f in por_fecha]
            resumen = {"variable": serie["variable"], "columnas": ["periodo", "media", "mediana", "n"],
                       "muestra": [[p["periodo"], p["media"], p["mediana"], p["n"]]
                                   for p in muestra[:4 if compacto else 12]]}
            if serie["variable"] != ev["variable"]:
                resumen["cifras"] = serie["cifras"]
            item.setdefault("series", []).append(resumen)
        datos["hallazgos"].append(item)
    return json.dumps(datos, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


class ErrorRespuestaEvaluacion(ValueError):
    def __init__(self, codigo):
        self.codigo_proveedor = codigo
        super().__init__(codigo)

class MotorAnalisis:
    def __init__(self, *, max_retries=2):
        # La dirección base de tu servidor API
        self.base_url = "http://127.0.0.1:5000/api"
        self.max_retries = max_retries
        # Alternativa a GPT-OSS cuando ese modelo alcanza su cupo diario en Groq.
        self.modelo = "openai/gpt-oss-20b"

    @cached_property
    def client(self):
        from openai import OpenAI
        return OpenAI(base_url="https://api.groq.com/openai/v1",
                      api_key=clave_groq(), max_retries=self.max_retries)

    def evaluar_plan_fase2(self, propuesta, entrada):
        """Valora la rúbrica del Plan con rotación automática de modelos Groq ante 429."""
        entrada = self._entrada_plan_compacta(entrada)
        contenido = json.dumps({"propuesta": propuesta, "entrada": entrada}, ensure_ascii=False)
        return solicitar_json_groq(prompts.PROMPT_RUBRICA_PLAN_FASE2, contenido, modelo=self.modelo)

    @staticmethod
    def _entrada_plan_compacta(entrada):
        """No repetir esquemas de gráficos ni todo el historial en cada llamada."""
        import copy
        salida = copy.deepcopy(entrada)
        c = salida.get('contexto_verificable', {})
        c['variables'] = [{k: v[k] for k in ('columna', 'nombre', 'rol', 'numerica') if k in v}
                          for v in c.get('variables', [])]
        historial = salida.get('historial', [])
        salida['historial'] = [{'respuesta': h.get('respuesta'), 'grado': h.get('grado'),
                               'criterios': h.get('evaluacion', {}).get('criterios')}
                              for h in historial[-2:]]
        salida.pop('dominio', None)  # El evaluador no decide probabilidades.
        return salida

    def generar_apoyo_plan_fase2(self, entrada):
        """Redacta el apoyo LightVA del grado elegido por la política del backend."""
        entrada = self._entrada_plan_compacta(entrada)
        modelo = os.getenv("LIGHTVA_MODEL") or os.getenv("SIGAD_FASE1_MODEL") or self.modelo
        contenido = json.dumps(entrada, ensure_ascii=False)
        try:
            return solicitar_json_groq(prompts.PROMPT_APOYO_PLAN_FASE2, contenido, modelo=modelo)
        except requests.HTTPError as error:
            if error.response is None or error.response.status_code != 400:
                raise
            return solicitar_json_groq(
                prompts.PROMPT_APOYO_PLAN_FASE2 + "\nDevuelve únicamente el objeto JSON, sin texto adicional.",
                contenido, modelo=modelo, formato_json=False,
            )

    def evaluar_analisis_fase4(self, interpretacion, entrada):
        """Valora la rúbrica de Análisis (K13–K16); no decide el grado ni BKT."""
        modelo = os.getenv("SIGAD_FASE1_MODEL") or self.modelo
        # El texto completo ya figura en la nota de cada hallazgo.
        contenido = contenido_analisis_f4(entrada)
        prompt = prompts.PROMPT_RUBRICA_ANALISIS_FASE4
        try:
            return solicitar_json_groq(prompt, contenido, modelo=modelo, max_tokens=1800)
        except requests.HTTPError as error:
            if error.response is None or error.response.status_code not in (400, 413, 422):
                raise
            from fase2 import codigo_respuesta_proveedor
            estado = error.response.status_code
            codigo = codigo_respuesta_proveedor(error)
            rechazado = getattr(error, "modelo_solicitado", modelo)
            alternativo = next(m for m in MODELOS_RESPALDO_GROQ if m != rechazado)
            reducido = contenido_analisis_f4(entrada, compacto=True)
            logging.getLogger(__name__).warning(
                "F4 reintento http=%s codigo=%s modelo=%s alternativo=%s bytes=%d->%d",
                estado, codigo, rechazado, alternativo, len(contenido.encode()), len(reducido.encode()))
            return solicitar_json_groq(
                prompt + "\nResponde solo con el JSON de los cuatro criterios, sin Markdown. Sé breve.",
                reducido, modelo=alternativo, formato_json=(estado == 413), max_tokens=1200)

    def evaluar_conclusion_fase5(self, bloques, entrada):
        """Valora la rúbrica de Conclusión (K17–K20); no decide el grado ni BKT."""
        from fase5 import FormatoEvaluacionF5, validar_evaluacion_fase5
        modelo = os.getenv("SIGAD_FASE1_MODEL") or self.modelo
        contenido = json.dumps({"bloques": bloques, "entrada": entrada}, ensure_ascii=False)
        instrucciones = prompts.PROMPT_RUBRICA_CONCLUSION_FASE5
        for intento in range(2):
            try:
                respuesta = solicitar_json_groq(instrucciones, contenido, modelo=modelo)
                return validar_evaluacion_fase5(respuesta)
            except (FormatoEvaluacionF5, ErrorRespuestaEvaluacion, json.JSONDecodeError) as exc:
                campo = str(exc) if isinstance(exc, FormatoEvaluacionF5) else type(exc).__name__
                logging.warning("F5 formato inválido campo=%s solicitud=%s", campo, intento + 1)
                if intento:
                    raise
                instrucciones += (
                    f"\nCorrige el formato de la respuesta anterior ({campo}). Evalúa de nuevo los mismos datos. "
                    "Devuelve solo JSON con criterios y feedback. Dentro de criterios incluye respuesta, "
                    "evidencia, limitaciones y rigor. Cada uno lleva puntuacion entera de 0 a 2 "
                    "y explicacion breve. Tanto feedback como las explicaciones deben ser textos no vacíos."
                )

    def generar_apoyo_conclusion_fase5(self, entrada):
        """Redacta el apoyo LightVA de Conclusión (F5) acotado al nivel elegido."""
        modelo = os.getenv("LIGHTVA_MODEL") or os.getenv("SIGAD_FASE1_MODEL") or self.modelo
        contenido = json.dumps(entrada, ensure_ascii=False)
        try:
            return solicitar_json_groq(prompts.PROMPT_APOYO_CONCLUSION_FASE5, contenido, modelo=modelo)
        except requests.HTTPError as error:
            if error.response is None or error.response.status_code != 400:
                raise
            return solicitar_json_groq(
                prompts.PROMPT_APOYO_CONCLUSION_FASE5 + "\nDevuelve únicamente el objeto JSON, sin texto adicional.",
                contenido, modelo=modelo, formato_json=False,
            )

    def obtener_taxonomia(self):
        """Obtiene todas las variables disponibles, agrupadas por tipo."""
        response = requests.get(
            f"{self.base_url}/taxonomia-variables", timeout=15
        )
        response.raise_for_status()
        return response.json()

    def generar_descripcion_variables(self):
        """Describe de manera breve qué representa cada variable del dataset."""
        datos = self.obtener_taxonomia()
        mensaje = prompts.obtener_prompt_descripcion_variables(datos)

        respuesta = self.client.chat.completions.create(
            model=self.modelo,
            messages=[{"role": "user", "content": mensaje}]
        )
        return respuesta.choices[0].message.content

    def validar_pregunta_F1_1(self, pregunta):
        """Evalúa si una pregunta se puede responder con las variables del dataset."""
        if not pregunta.strip():
            return "⚠️ Escribe una pregunta para poder evaluarla."

        datos = self.obtener_taxonomia()
        mensaje = prompts.obtener_prompt_validacion_pregunta(pregunta, datos)

        respuesta = self.client.chat.completions.create(
            model=self.modelo,
            messages=[{"role": "user", "content": mensaje}]
        )
        return respuesta.choices[0].message.content

    def generar_tres_preguntas_sugeridas(self):
        """Genera tres preguntas viables para orientar al estudiante."""
        datos = self.obtener_taxonomia()
        mensaje = prompts.obtener_prompt_tres_preguntas_sugeridas(datos)

        respuesta = self.client.chat.completions.create(
            model=self.modelo,
            messages=[{"role": "user", "content": mensaje}]
        )
        return respuesta.choices[0].message.content

    def prescribir_pregunta(self, preguntas):
        """Elige la mejor pregunta sugerida cuando el estudiante no selecciona una."""
        datos = self.obtener_taxonomia()
        opciones = "\n".join(
            f"{indice}. {pregunta}" for indice, pregunta in enumerate(preguntas, 1)
        )
        mensaje = prompts.obtener_prompt_prescripcion_pregunta(opciones, datos)

        respuesta = self.client.chat.completions.create(
            model=self.modelo,
            messages=[{"role": "user", "content": mensaje}]
        )
        return respuesta.choices[0].message.content

    # ─────────────────────────────────────────────
    # FASE 3 — Limpieza de valores nulos (Evaluación LLM)
    # ─────────────────────────────────────────────

    def obtener_analisis_nulos_columna(self, columna: str) -> dict:
        """Llama al endpoint Flask que calcula las estadísticas Pandas de una columna."""
        response = requests.get(
            f"{self.base_url}/fase3/analizar-nulos-columna",
            params={"columna": columna},
            timeout=30,
        )
        response.raise_for_status()
        return response.json()

    def analizar_nulos_columna_fase3(self, columna: str) -> str:
        """Obtiene el análisis mecánico de Pandas y pide al LLM que clasifique
        las 4 opciones de tratamiento (BUENA / MEDIA / MALA) con justificación."""
        analisis = self.obtener_analisis_nulos_columna(columna)

        if analisis.get("nulos", 0) == 0:
            return f"La columna '{columna}' no tiene valores vacíos. No requiere tratamiento."

        # Construye el mensaje usando el prompt que ya tienes en prompts.py
        mensaje = prompts.obtener_prompt_analisis_nulos_fase3(analisis)
        
        respuesta = self.client.chat.completions.create(
            model=self.modelo,
            messages=[{"role": "user", "content": mensaje}],
        )
        return respuesta.choices[0].message.content
    def obtener_analisis_outliers_batch_fase3(self, lista_columnas: list) -> dict:
        """Fase 3 — Outliers: calcula IQR, sesgo y registros atípicos."""
        response = requests.post(
            f"{self.base_url}/fase3/analizar-batch-outliers",
            json={"columnas": lista_columnas},
            timeout=30,
        )
        response.raise_for_status()
        return response.json()

    def analizar_batch_outliers_fase3(self, lista_columnas: list) -> str:
        """Fase 3 — solicita al LLM la recomendación para los outliers."""
        resumen_batch = self.obtener_analisis_outliers_batch_fase3(lista_columnas)

        # La API conserva todos los registros detectados para inspección. Al LLM
        # solo se le entrega una muestra para no exceder el límite de contexto en
        # columnas con muchos outliers.
        resumen_para_llm = {}
        for columna, datos in resumen_batch.items():
            if "registros_outliers" not in datos:
                resumen_para_llm[columna] = datos
                continue
            muestra = datos["registros_outliers"][:20]
            resumen_para_llm[columna] = {
                **datos,
                "registros_outliers": muestra,
                "registros_outliers_omitidos": max(
                    0, len(datos["registros_outliers"]) - len(muestra)
                ),
            }

        # Genera el prompt con los metadatos reales obtenidos de Pandas
        mensaje = prompts.obtener_prompt_batch_outliers(resumen_para_llm)
        
        respuesta = self.client.chat.completions.create(
            model=self.modelo,
            messages=[{"role": "user", "content": mensaje}],
        )
        return respuesta.choices[0].message.content
    def analizar_batch_normalizacion_fase3(self, lista_columnas: list = None) -> str:
        """Fase 3 — analiza el escalado de variables numéricas.
        No normaliza el DataFrame; solo genera la recomendación pedagógica."""
        payload = {"columnas": lista_columnas} if lista_columnas else {}
        
        response = requests.post(
            f"{self.base_url}/fase3/analizar-batch-normalizacion",
            json=payload,
            timeout=30,
        )
        response.raise_for_status()
        resumen_batch = response.json()
        
        mensaje = prompts.obtener_prompt_batch_normalizacion(resumen_batch)
        
        respuesta = self.client.chat.completions.create(
            model=self.modelo,
            messages=[{"role": "user", "content": mensaje}],
        )
        return respuesta.choices[0].message.content

if __name__ == "__main__":
    # Prueba aislada del agente. Para el flujo completo usa: python3 main.py
    motor = MotorAnalisis()
    pregunta_usuario = input("\nEscribe una pregunta sobre el dataset: ")
    resultado_validacion = motor.validar_pregunta_F1_1(pregunta_usuario)
    print("\n--- Validación de la Pregunta ---\n")
    print(resultado_validacion)
