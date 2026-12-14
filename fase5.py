"""Fase 5 · Conclusión: síntesis trazable en 4 bloques, verificador de cifras/causalidad, BKT y reporte."""
import copy
import hashlib
import html
import json
import re
import secrets
import threading
import uuid
from collections import OrderedDict
from datetime import datetime, timezone

from flask import Response, jsonify, request

from fase2 import error_evaluacion, objeto, texto
from motor_fase5 import HABILIDADES, IDS_HABILIDADES, RUBRICA, MotorFase5

BLOQUES = ("respuesta_directa", "respaldo_evidencia", "limitaciones", "alcance_no_causal")


def _registro_trazas(app):
    return app.extensions.get("trazas")


def normalizar_bloques(datos):
    """Acepta tanto claves largas (respuesta_directa...) como cortas (respuesta/evidencia/limitaciones/rigor)."""
    src = datos.get("bloques") if isinstance(datos.get("bloques"), dict) else datos
    return {
        "respuesta_directa": str(src.get("respuesta_directa") or src.get("respuesta") or "").strip(),
        "respaldo_evidencia": str(src.get("respaldo_evidencia") or src.get("evidencia") or "").strip(),
        "limitaciones": str(src.get("limitaciones") or "").strip(),
        "alcance_no_causal": str(src.get("alcance_no_causal") or src.get("rigor") or "").strip(),
    }

PATRONES_CAUSALES = (
    r"\bcausa(?:n|ndo|do|r)?\b",
    r"\bprovoca(?:n|ndo|do|r)?\b",
    r"\borigina(?:n|ndo|do|r)?\b",
    r"\bproduce(?:n)?\s+directamente\b",
    r"\bgenera(?:n)?\s+directamente\b",
    r"\befecto\s+causal\b",
    r"\bpor\s+culpa\s+de\b",
    r"\bdemuestra\s+que\b",
    r"\bprueba\s+que\b",
    r"\bhace\s+que\s+(?:aumente|disminuya|suba|baje)\b",
)

EXCEPCIONES_PRUDENTES = (
    r"no\s+(?:implica|demuestra|prueba|confirma|establece|significa|indica)\s+(?:una\s+)?causalidad",
    r"sin\s+(?:afirmar|inferir|asumir|atribuir)\s+causalidad",
    r"no\s+es\s+(?:una\s+relación\s+)?causal",
    r"no\s+causa",
    r"no\s+provoca",
    r"correlación\s+no\s+(?:implica|es)\s+causalidad",
    r"asociación\s+no\s+(?:implica|es)\s+causalidad",
)


def recolectar_cifras_reales(evidencias, comparativa_f3=None):
    """Extrae todos los valores numéricos calculados por Python en F3 y F4."""
    reales = []
    for ev in evidencias or []:
        for campo in ("cifras", "stats"):
            for k, v in (ev.get(campo) or {}).items():
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    reales.append((f"{ev.get('id', 'EV')}.{k}", float(v)))
        grafico = ev.get("grafico") or {}
        for g in grafico.get("grupos", []):
            for k in ("n", "porcentaje", "media", "mediana", "iqr"):
                v = g.get(k)
                if isinstance(v, (int, float)):
                    reales.append((f"{g.get('categoria')}.{k}", float(v)))
        for serie in (ev, ev.get("serie_secundaria")):
            if not serie:
                continue
            graf = serie.get("grafico") or {}
            nombre = serie.get("variable", "")
            puntos = graf.get("puntos", [])
            for p in puntos:
                if not isinstance(p, dict):
                    continue
                for k in ("media", "mediana", "n", "x", "y"):
                    if isinstance(p.get(k), (int, float)):
                        reales.append((f"{nombre}.{p.get('periodo', p.get('fila'))}.{k}", p[k]))
            mapa = graf.get("heatmap") or {}
            for c in mapa.get("celdas", []):
                for k in ("valor", "n"):
                    reales.append((f"{nombre}.{c['periodo']}.{mapa['unidad']}.{c['detalle']}.{k}", c[k]))
            seleccion = (ev.get("comparacion_periodos") or {}).get("periodos", [])
            if seleccion:
                medias = {p["periodo"]: p["media"] for p in puntos if p.get("media") is not None}
                for i, periodo in enumerate(seleccion[1:], 1):
                    for base in {seleccion[0], seleccion[i-1]}:
                        if base in medias and periodo in medias:
                            reales.append((f"{nombre}.{periodo} menos {base}", round(medias[periodo] - medias[base], 4)))
        barras = grafico.get("histograma", [])
        total = sum(b["n"] for b in barras)
        for b in barras:
            for k in ("desde", "hasta", "n"):
                reales.append((f"Intervalo {b['desde']} a {b['hasta']}.{k}", b[k]))
            if total:
                reales.append((f"Intervalo {b['desde']} a {b['hasta']}.porcentaje", 100*b["n"]/total))
    if comparativa_f3:
        for lado in ("inicial", "actual"):
            bloque = comparativa_f3.get(lado) or {}
            if isinstance(bloque.get("filas"), (int, float)):
                reales.append((f"F3.{lado}.filas", float(bloque["filas"])))
            for col, n in (bloque.get("nulos") or {}).items():
                if isinstance(n, (int, float)):
                    reales.append((f"F3.{lado}.nulos.{col}", float(n)))
    return reales


def verificar_bloques_determinista(bloques, evidencias, comparativa_f3=None):
    """Verificación unificada de cifras reales F3/F4 y lenguaje causal injustificado."""
    norm = normalizar_bloques(bloques)
    mediciones = {k: re.sub(r"\b(?:19|20)\d{2}-\d{2}(?:-\d{2})?\b", " ", v) for k, v in norm.items()}
    c_cifras = verificar_cifras(mediciones, evidencias, comparativa_f3)
    c_causal = detectar_lenguaje_causal(norm)
    return {
        "cifras": c_cifras,
        "causalidad": c_causal,
        "tiene_alerta_causal": c_causal["alerta_causal"],
        "expresiones_causales": c_causal["expresiones"],
        "cifras_coincidentes_f4": len(c_cifras["cifras_verificadas"]),
        "cifras_no_respaldadas": c_cifras["cifras_no_respaldadas"],
    }


def verificar_cifras(bloques, evidencias, comparativa_f3=None, *, estricto=False):
    """Contrasta números citados por el estudiante contra las cifras reales de F3/F4."""
    texto_completo = " ".join(str(bloques.get(k) or "") for k in BLOQUES)
    reales = recolectar_cifras_reales(evidencias, comparativa_f3)
    # Extraer números (evitando nombres de columnas, etiquetas o conteos de unidades temporales como "3 meses")
    limpio = re.sub(r"\b(?:PM2\.5|PM10|SO2|NO2|O3|CO2|F[1-5]|K\d{2}|L[1-4]|EV\d+)\b", " ", texto_completo, flags=re.I)
    limpio = re.sub(r"\b\d+\s+(?:mes(?:es)?|a[ñn]o(?:s)?|d[ií]a(?:s)?|hora(?:s)?|semana(?:s)?|bloque(?:s)?|fase(?:s)?)\b", " ", limpio, flags=re.I)
    tokens = re.findall(r"-?\d+(?:[.,]\d+)?", limpio)
    verificadas, no_respaldadas = [], []
    vistos = set()
    for tok in tokens:
        if tok in vistos:
            continue
        vistos.add(tok)
        try:
            val = float(tok.replace(",", "."))
        except ValueError:
            continue
        # Ignorar años de calendario comunes (1990-2030) si no aparecen como cifra estadística
        coincidencia = None
        for nombre, real in reales:
            tol = max(0.05, abs(real) * 0.025)
            if estricto:
                decimales = len(tok.replace(",", ".").partition(".")[2])
                coincide = abs(val - real) < 1e-8 or (decimales > 0 and round(real, decimales) == val)
            else:
                coincide = abs(val - real) <= tol or round(val, 1) == round(real, 1) or round(val, 2) == round(real, 2)
            if coincide:
                coincidencia = {"citado": tok, "valor_real": real, "origen": nombre}
                break
        if coincidencia:
            verificadas.append(coincidencia)
        elif not (1990 <= val <= 2035 and val == int(val)):
            no_respaldadas.append(tok)
    return {
        "cifras_verificadas": verificadas,
        "cifras_no_respaldadas": no_respaldadas,
        "tiene_respaldo_numerico": len(verificadas) > 0,
    }


def detectar_lenguaje_causal(bloques):
    """Detecta expresiones causales no justificadas, ignorando cláusulas prudentes."""
    texto_completo = " ".join(str(bloques.get(k) or "") for k in BLOQUES).lower()
    depurado = texto_completo
    for exc in EXCEPCIONES_PRUDENTES:
        depurado = re.sub(exc, " ", depurado, flags=re.I)
    hallazgos = []
    for pat in PATRONES_CAUSALES:
        for m in re.finditer(pat, depurado, flags=re.I):
            frag = m.group(0).strip()
            if frag not in hallazgos:
                hallazgos.append(frag)
    return {
        "alerta_causal": len(hallazgos) > 0,
        "expresiones": hallazgos,
    }


class FormatoEvaluacionF5(ValueError):
    """Identifica el campo inválido sin registrar respuestas ni datos del alumno."""


def validar_evaluacion_fase5(resultado):
    if not isinstance(resultado, (dict, str)):
        raise FormatoEvaluacionF5("objeto")
    r = objeto(resultado)
    criterios = r.get("criterios")
    if not isinstance(criterios, dict):
        raise FormatoEvaluacionF5("criterios")
    if set(criterios) == set(IDS_HABILIDADES.values()):
        criterios = {k: criterios[codigo] for k, codigo in IDS_HABILIDADES.items()}
    if set(criterios) != set(HABILIDADES):
        raise FormatoEvaluacionF5("criterios.claves")
    limpios = {}
    aplicables = []
    for hab, crit in criterios.items():
        if not isinstance(crit, dict):
            raise FormatoEvaluacionF5(hab + ".objeto")
        if "puntuacion" not in crit:
            raise FormatoEvaluacionF5(hab + ".puntuacion_ausente")
        punt = crit.get("puntuacion")
        if isinstance(punt, str) and punt.strip() in ("0", "1", "2"):
            punt = int(punt)
        if type(punt) is float and punt in (0, 1, 2):
            punt = int(punt)
        if punt is not None and (type(punt) is not int or punt not in (0, 1, 2)):
            raise FormatoEvaluacionF5(hab + ".puntuacion")
        try:
            explicacion = texto(crit.get("explicacion"), 1500)
        except ValueError as exc:
            raise FormatoEvaluacionF5(hab + ".explicacion") from exc
        limpios[hab] = {
            "puntuacion": punt,
            "explicacion": explicacion,
        }
        if punt is not None:
            aplicables.append(limpios[hab])
    if not aplicables:
        raise FormatoEvaluacionF5("criterios.sin_puntuaciones")
    completa = all(c["puntuacion"] == 2 for c in aplicables)
    try:
        feedback = texto(r.get("feedback"), 2000)
    except ValueError as exc:
        raise FormatoEvaluacionF5("feedback") from exc
    return {
        "criterios": limpios,
        "feedback": feedback,
        "admisible": True,
        "completa": completa,
    }

def validar_apoyo_fase5(resultado, nivel, pendientes, evidencias):
    if nivel not in (2, 4):
        raise ValueError("El nivel 3 requiere conclusiones completas.")
    guias = objeto(resultado).get("guias")
    if not isinstance(guias, dict) or set(guias) != set(pendientes):
        raise ValueError("Guías incompletas.")
    salida = {}
    for clave, guia in guias.items():
        if not isinstance(guia, dict):
            raise ValueError("Guía inválida.")
        pista = texto(guia.get("pista"), 450)
        ayuda = texto(guia.get("ayuda"), 1200 if nivel >= 3 else 450)
        if re.search(r"\b(?:K1[7-9]|K20|BKT|LightVA|F[1-5]|EV\d+)\b|rúbrica|puntuación|factores externos|\w+_\w+",
                     pista + " " + ayuda, re.I):
            raise ValueError("Texto técnico.")
        if nivel == 2 and (ayuda.count("?") != 1 or not ayuda.endswith("?") or "?" in pista):
            raise ValueError("Se necesita una pregunta.")
        if nivel >= 3:
            limpio = re.sub(r"\b(?:19|20)\d{2}-\d{2}(?:-\d{2})?\b", "", ayuda)
            cifras = verificar_cifras({"respaldo_evidencia": limpio}, evidencias, estricto=True)
            if cifras["cifras_no_respaldadas"] or (clave == "respaldo_evidencia" and not cifras["tiene_respaldo_numerico"]):
                raise ValueError("Modelo sin cifras verificables.")
            if detectar_lenguaje_causal({clave: ayuda})["alerta_causal"]:
                raise ValueError("Modelo con causalidad.")
        salida[clave] = {"pista": pista, "ayuda": ayuda}
        if nivel == 2:
            inicio = texto(guia.get("inicio"), 220)
            if not any(m in inicio for m in ("…", "...", "___", "[")):
                raise ValueError("Falta la frase para completar.")
            salida[clave]["inicio"] = inicio
            if guia.get("contradiccion") is True:
                salida[clave]["contradiccion"] = True
    return salida


def revision_por_campo(s, guias):
    """El estado refleja la evaluación. Las pistas se conservan al editar."""
    criterios = (s.get("resultado") or {}).get("criterios", {})
    evaluado = s["evaluaciones"][-1]["bloques"] if s.get("evaluaciones") else {}
    aciertos = [
        "Tu respuesta describe lo que descubriste y responde a la pregunta inicial.",
        "Las cifras que elegiste respaldan lo que afirmas.",
        "Explicas qué limitan tus datos y cómo afecta eso a tu conclusión.",
        "Delimitas a qué registros se aplica tu conclusión.",
    ]
    revision = {}
    for i, (clave, habilidad) in enumerate(zip(BLOQUES, HABILIDADES)):
        criterio = criterios.get(habilidad, {})
        puntaje = criterio.get("puntuacion")
        detalle = criterio.get("explicacion", "")
        guia = guias.get(clave, {})
        estado = "sin-revisar"
        mensaje = ""
        if puntaje == 2:
            estado, mensaje = "logrado", aciertos[i]
        elif puntaje in (0, 1):
            contradice = guia.get("contradiccion") or re.search(
                r"\b(?:contradice|contradicción con|incompatible con|no coincide[n]? con|cifras sin respaldo directo)\b",
                detalle, re.I)
            estado = "contradiccion" if contradice else "incompleto"
            if not re.search(r"\b(?:K\d+|F[1-5]|EV\d+|BKT|LightVA|Goal)\b|rúbrica|puntuaci|/2\b|\w+_\w+", detalle, re.I):
                mensaje = detalle
        revision[clave] = {"estado": estado, "mensaje": mensaje,
                           "original": evaluado.get(clave, s["borrador"][clave])}
    return revision


def preparar_tarjetas(s, generar=None, contexto=None):
    """Una elección entre cuatro conclusiones completas. La clave queda en la sesión."""
    if generar:
        r = objeto(generar(contexto))
        opciones = r.get("conclusiones")
        if not isinstance(opciones, list) or len(opciones) != 4:
            raise ValueError("Se necesitan cuatro conclusiones.")
        tarjetas = []
        for op in opciones:
            bloques = op.get("bloques")
            if not isinstance(bloques, dict) or set(bloques) != set(BLOQUES):
                raise ValueError("Conclusión incompleta.")
            bloques = {k: texto(bloques[k], 450) for k in BLOQUES}
            error = op["error"]
            if error is not None:
                error = texto(error, 120)
            pista = texto(op.get("pista"), 360)
            if re.search(r"\b(?:K1[7-9]|K20|BKT|EV\d+|F[1-5])\b|\w+_\w+|rúbrica", " ".join(bloques.values()) + " " + pista, re.I):
                raise ValueError("Texto técnico.")
            tarjetas.append(dict(bloques=bloques, error=error, pista=pista))
        if sum(t["error"] is None for t in tarjetas) != 1:
            raise ValueError("Clave ambigua.")
        if len({re.sub(r"[^\w]", "", " ".join(t["bloques"].values()).casefold()) for t in tarjetas}) != 4:
            raise ValueError("Conclusiones repetidas.")
        buena = next(t for t in tarjetas if t["error"] is None)
        validar_apoyo_fase5({"guias": {k: {"pista": buena["pista"], "ayuda": v}
                                       for k, v in buena["bloques"].items()}}, 4, BLOQUES, s["evidencias"])
    else:
        modelo = apoyo_local_fase5(s, 4, BLOQUES)
        base = {k: modelo[k]["ayuda"] for k in BLOQUES}
        tarjetas = [dict(bloques=base, error=None, pista="La comparación coincide con los datos y distingue lo observado de lo que aún se desconoce.")]
        for clave, frase, error, pista in [
            ("respuesta_directa", "Estos resultados demuestran que el mismo comportamiento se repetirá en la siguiente medición.",
             "Predicción sin sustento", "¿Los datos observados permiten asegurar qué pasará en la próxima medición?"),
            ("limitaciones", "Las diferencias entre las mediciones indican que hubo errores de registro, por lo que no se puede confiar en la comparación.",
             "Error no comprobado", "¿Hay pruebas de que se registraron mal los datos o solo observaste diferencias?"),
            ("alcance_no_causal", "Esta conclusión también es válida para otros lugares y periodos con condiciones similares.",
             "Generalización", "¿Qué registros se analizaron realmente? Revisa a qué casos extiende el resultado esta opción."),
        ]:
            tarjetas.append(dict(bloques={**base, clave: frase}, error=error, pista=pista))
        if len(s["evidencias"]) == 1:
            tarjetas = alternativas_mensuales(s["evidencias"][0], tarjetas)
    secrets.SystemRandom().shuffle(tarjetas)
    textos = [t["bloques"] for t in tarjetas]
    if generar:
        consulta = {k: contexto[k] for k in ("objetivo", "evidencias_f4")}
        consulta.update(grado_seleccionado=3, revisar_tarjetas=textos)
        validas = objeto(generar(consulta)).get("validas")
        correcta = next(i for i, t in enumerate(tarjetas) if t["error"] is None)
        if validas != [correcta] or type(validas[0]) is not int:
            raise ValueError("El revisor no identificó una única conclusión válida.")
    return tarjetas, {"id": uuid.uuid4().hex, "opciones": textos, "intentos": []}


def fecha_legible(periodo):
    meses = "enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre".split()
    if re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", periodo):
        return f"{meses[int(periodo[-2:])-1]} de {periodo[:4]}"
    return periodo


def alternativas_mensuales(ev, tarjetas):
    c = ev["cifras"]
    if (ev["tipo"] != "temporal" or ev.get("serie_secundaria") or
            c.get("frecuencia") != "mensual" or c["pico_valor"] == c["min_valor"]):
        return tarjetas
    v = ev["variable"]
    alto, bajo = c["pico_valor"], c["min_valor"]
    pico, minimo, inicio, fin = (fecha_legible(c[k]) for k in ("pico_periodo", "min_periodo", "inicio", "fin"))
    periodo = f"entre {inicio} y {fin}"
    def alternativa(partes, error, pista):
        return dict(bloques=dict(zip(BLOQUES, partes)), error=error, pista=pista)
    return [tarjetas[0],
        alternativa([f"Las medias mensuales de {v} fluctuaron a lo largo del periodo estudiado.",
                     f"El valor más alto se registró en {minimo} ({alto}) y el más bajo en {pico} ({bajo}).",
                     "Estos dos valores por sí solos no permiten identificar un ciclo anual.",
                     f"La comparación se limita a los meses con registros {periodo}."],
                    "Fechas intercambiadas", "Comprueba en la tabla el mes que corresponde a cada valor extremo."),
        alternativa([f"El {v} siguió un ciclo que se repitió cada año en los mismos meses.",
                     f"La media alcanzó {alto} en {pico}, frente a {bajo} en {minimo}.",
                     "Los promedios mensuales ocultan las variaciones de un día a otro.",
                     f"El análisis abarca los datos recogidos {periodo}."],
                    "Repetición no demostrada", "¿Basta con dos valores extremos para demostrar que el ciclo se repite cada año?"),
        alternativa([f"La media de {v} cambió de un mes a otro.",
                     f"Los promedios oscilaron entre {bajo} en {minimo} y {alto} en {pico}.",
                     "El resumen mensual no permite saber en qué días se produjeron los picos.",
                     f"El intervalo observado {periodo} sirve también para fijar los límites de los próximos años."],
                    "Predicción sin respaldo", "¿Los extremos de esta serie fijan los valores posibles de años futuros?")]


def cerrar_conclusion_guiada(s, bloques, origen):
    # Distinguir el cierre asistido de una evaluación de producción autónoma.
    verif = verificar_bloques_determinista(bloques, s["evidencias"], s["comparativa_f3"])
    s["conclusion_sustentada"] = {**bloques, "origen": origen, "verificacion": verif}
    s["completada"] = True
    s["revision"] += 1


def subtareas_lightva_f5(s, nivel):
    if nivel < 2:
        return []
    b = s.get("borrador") or {}
    return [
        {
            "id": "F5_ST01",
            "parent_task_id": s["tarea"],
            "opportunity_id": s["tarea"],
            "fase": "F5",
            "habilidad": "K17, K18",
            "nivel": nivel,
            "proposito": "Responder directamente al Goal citando al menos una cifra verificada de F4.",
            "dependencias": [],
            "estado": "completada" if (len(b.get("respuesta_directa", "").strip()) > 10 and len(b.get("respaldo_evidencia", "").strip()) > 10) else "pendiente",
        },
        {
            "id": "F5_ST02",
            "parent_task_id": s["tarea"],
            "opportunity_id": s["tarea"],
            "fase": "F5",
            "habilidad": "K19",
            "nivel": nivel,
            "proposito": "Declarar limitaciones reales (nulos, extremos, cobertura o agregación) y su efecto.",
            "dependencias": ["F5_ST01"],
            "estado": "completada" if len(b.get("limitaciones", "").strip()) > 10 else "pendiente",
        },
        {
            "id": "F5_ST03",
            "parent_task_id": s["tarea"],
            "opportunity_id": s["tarea"],
            "fase": "F5",
            "habilidad": "K20",
            "nivel": nivel,
            "proposito": "Verificar lenguaje prudente descriptivo/asociativo (sin causalidad) y emitir reporte.",
            "dependencias": ["F5_ST02"],
            "estado": "completada" if s.get("completada") else "pendiente",
        },
    ]


def apoyo_local_fase5(s, nivel, pendientes):
    pregunta = ((s.get("objetivo") or {}).get("pregunta") or "").lower()
    def afinidad(ev):
        nombres = [ev.get("variable"), ev.get("secundaria")]
        return sum(bool(x and x.lower() in pregunta) for x in nombres)
    ev = max(s["evidencias"], key=afinidad)
    c = ev["cifras"]
    variable = ev.get("variable") or "la variable"
    periodo = ""
    if ev["tipo"] == "temporal":
        periodo = f" entre {fecha_legible(c['inicio'])} y {fecha_legible(c['fin'])}"
        patron = f"Los promedios de {variable} variaron durante el periodo analizado." if c["pico_valor"] != c["min_valor"] else f"Los promedios de {variable} se mantuvieron constantes."
        cifras = (f"La media más alta fue {c['pico_valor']} en {fecha_legible(c['pico_periodo'])} "
                  f"y la más baja fue {c['min_valor']} en {fecha_legible(c['min_periodo'])}.")
        limite = "Solo se dispone de registros de este periodo, así que se desconoce si el patrón se repite fuera de él."
        if c.get("frecuencia") == "mensual" and c["pico_valor"] != c["min_valor"]:
            sube = c["pico_periodo"] > c["min_periodo"]
            extremos = sorted([(c["pico_periodo"], c["pico_valor"]), (c["min_periodo"], c["min_valor"])])
            (a, x), (b, y) = extremos
            patron = (f"La media mensual de {variable} alcanzó su mínimo antes de llegar al máximo de la serie."
                      if sube else f"La media mensual de {variable} alcanzó su máximo antes de caer al mínimo de la serie.")
            cifras = f"Pasó de {x} en {fecha_legible(a)} a {y} en {fecha_legible(b)}."
            limite = "Esta diferencia entre dos meses no basta para afirmar que el mismo patrón se repita cada año."
        instruccion = f"Compara las medias de {c['pico_periodo']} y {c['min_periodo']}. Indica si fueron distintas."
        otra = ev.get("serie_secundaria")
        if otra and otra["variable"].lower() in pregunta:
            nombre = otra["variable"]
            otra_c = otra["cifras"]
            patron = (f"Entre el primer y el último periodo, el cambio en la media de {variable} fue "
                      f"{c['cambio_neto']} y el de {nombre} fue {otra_c['cambio_neto']}.")
            cifras = (f"La media de {variable} pasó de {c['valor_inicial']} a {c['valor_final']}. "
                      f"La de {nombre} pasó de {otra_c['valor_inicial']} a {otra_c['valor_final']}.")
            variable += " y " + nombre
            instruccion = "Compara los valores iniciales y finales de cada variable en la tabla."
    elif ev["tipo"] == "relacion":
        r = c["pearson_r"]
        sentido = "positiva" if r > 0 else "negativa" if r < 0 else "nula"
        patron = f"La relación lineal entre {variable} y {ev['secundaria']} fue {sentido}."
        cifras = f"El coeficiente de Pearson fue {r} para {c['pares_validos']} pares de datos."
        limite = "La correlación mide cómo varían juntas las dos variables y por sí sola no permite establecer una causa."
        instruccion = "Indica el valor de Pearson y explica qué significa su signo."
    elif ev["tipo"] == "comparacion":
        patron = (f"Los grupos tuvieron la misma media de {variable}." if c["mayor_media_valor"] == c["menor_media_valor"]
                  else f"El grupo {c['mayor_media_grupo']} tuvo la media más alta de {variable}.")
        cifras = (f"La media de {c['mayor_media_grupo']} fue {c['mayor_media_valor']} "
                  f"y la de {c['menor_media_grupo']} fue {c['menor_media_valor']}.")
        limite = "Comparar promedios no permite saber si todos los integrantes de cada grupo se comportan igual."
        instruccion = "Escribe el promedio de cada grupo que comparaste y explica la diferencia."
    else:
        patron = f"Los valores observados de {variable} se ubicaron entre {c['minimo']} y {c['maximo']}."
        cifras = f"La media fue {c['media']} y la mediana fue {c['mediana']}."
        limite = "Al agrupar los valores en intervalos se pierde el detalle de cada medición."
        instruccion = "Indica la media y la mediana de la variable y compara sus valores."
    modelo = [patron, cifras, limite, f"La conclusión se aplica a los registros de {variable} analizados{periodo}."]
    pistas = [
        ("La respuesta resume lo que descubriste.", f"¿Qué muestran tus hallazgos sobre {variable}?"),
        (instruccion, f"¿Qué valores de {variable} respaldan lo que observaste?"),
        ("Un límite explica por qué queda una duda.", "¿Qué no puedes saber con los datos que tienes?"),
        ("El alcance indica qué casos describe tu conclusión.", "¿A qué registros se aplica lo que descubriste?"),
    ]
    inicios = [
        f"Al analizar {variable} observé que …",
        "En … el promedio fue …, mientras que en … fue …" if ev["tipo"] == "temporal" else "El valor de … fue …, lo que indica …",
        "Solo dispongo de …, por eso no puedo asegurar que …",
        "Mi conclusión se aplica a …",
    ]
    if nivel == 2 and ev["tipo"] == "temporal" and c.get("frecuencia") == "mensual":
        borrador = s.get("borrador") or {}
        respuesta = borrador.get("respuesta_directa", "").lower()
        evidencia = borrador.get("respaldo_evidencia", "").lower()
        if re.search(r"cada año|todos los años|siempre", respuesta):
            pistas[0] = ("Has descrito un patrón. Para decir que se repite cada año, revisa si hay excepciones.",
                         "¿En qué años se observa ese cambio y en cuáles ocurre algo distinto?")
            inicios[0] = "En … observé que …, aunque en …"
        if (re.search(r"inicio|enero|principio|comienzo", respuesta)
                and evidencia.count("diciembre") >= 2 and "enero" not in evidencia):
            pistas[1] = ("Comparar dos diciembres muestra una diferencia entre años. Para comprobar qué pasó al empezar el año siguiente, necesitas comparar meses consecutivos.",
                         "¿Cómo cambió la media de diciembre a enero del año siguiente?")
            inicios[1] = "En diciembre de … la media fue … y en enero de … fue …"
    razones = [
        f"Resume el comportamiento observado de {variable} sin atribuirle una causa.",
        "Indica qué mide cada cifra y permite contrastarla con los datos del gráfico.",
        "Identifica una restricción concreta y explica qué queda sin comprobar.",
        "Delimita los registros estudiados y evita extender el resultado a otros casos.",
    ]
    guias = {}
    for i, clave in enumerate(BLOQUES):
        if clave not in pendientes:
            continue
        if nivel == 2:
            guias[clave] = {"pista": pistas[i][0], "ayuda": pistas[i][1], "inicio": inicios[i]}
        else:
            guias[clave] = {"pista": razones[i], "ayuda": modelo[i]}
    return guias


def evaluar_local_fase5(bloques, verif):
    """Evaluador determinista de respaldo si no hay LLM configurado."""
    c_cifras = verif["cifras"]
    c_causal = verif["causalidad"]
    resp_ok = len(bloques["respuesta_directa"]) >= 20
    ev_ok = len(bloques["respaldo_evidencia"]) >= 20 and c_cifras["tiene_respaldo_numerico"]
    lim_ok = len(bloques["limitaciones"]) >= 20
    rigor_ok = len(bloques["alcance_no_causal"]) >= 15 and not c_causal["alerta_causal"]

    criterios = {
        "respuesta": {
            "puntuacion": 2 if resp_ok else 1,
            "explicacion": "Responde directamente a la pregunta confirmada." if resp_ok else "Amplía la respuesta directa al Goal.",
        },
        "evidencia": {
            "puntuacion": 2 if ev_ok else (1 if c_cifras["tiene_respaldo_numerico"] else 0),
            "explicacion": (
                "Cifras contrastadas con los resultados reales de F4."
                if ev_ok
                else (
                    f"Se detectaron cifras sin respaldo directo en F4: {', '.join(c_cifras['cifras_no_respaldadas'][:4])}."
                    if c_cifras["cifras_no_respaldadas"]
                    else "Cita cifras concretas calculadas en F4 para respaldar la conclusión."
                )
            ),
        },
        "limitaciones": {
            "puntuacion": 2 if lim_ok else 1,
            "explicacion": "Declara limitaciones concretas y su efecto." if lim_ok else "Explica qué limitaciones tienen los datos o transformaciones y cómo influyen.",
        },
        "rigor": {
            "puntuacion": 2 if rigor_ok else 0,
            "explicacion": (
                "Mantiene lenguaje descriptivo/asociativo sin inferencias causales injustificadas."
                if rigor_ok
                else f"Reformula expresiones causales detectadas: {', '.join(c_causal['expresiones'][:3])}."
            ),
        },
    }
    ok = all(c["puntuacion"] == 2 for c in criterios.values())
    return {
        "criterios": criterios,
        "feedback": "Conclusión sustentada aprobada. Ya puedes exportar el reporte completo del ciclo PPDAC." if ok else "Revisa los criterios pendientes antes de confirmar la conclusión final.",
    }


def generar_reporte_html(s):
    """Genera un reporte HTML autocontenido (imprimible a PDF) del ciclo PPDAC completo."""
    esc = html.escape
    objetivo = (s.get("objetivo") or {}).get("pregunta", "No registrado")
    conc = s.get("conclusion_sustentada") or s.get("borrador") or {}
    comp = s.get("comparativa_f3") or {}
    ini = comp.get("inicial") or {}
    act = comp.get("actual") or {}
    hist = s.get("historial_f3") or []
    evs = s.get("evidencias") or []
    fecha = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

    hist_rows = "".join(
        f"<tr><td>{esc(str(h.get('columna', '')))}</td><td>{esc(str(h.get('accion', '')))}</td><td>{esc(str(h.get('cambios', 0)))}</td><td>L{esc(str(h.get('apoyo', 1)))}</td></tr>"
        for h in hist
    ) or "<tr><td colspan='4'>Se conservaron los datos originales sin transformaciones destructivas.</td></tr>"

    ev_cards = []
    for ev in evs:
        cifras_li = "".join(
            f"<li><strong>{esc(str(k))}:</strong> {esc(str(v))}</li>"
            for k, v in (ev.get("cifras") or {}).items()
        )
        ev_cards.append(
            f"<div class='card'><h4>{esc(ev.get('id', ''))} · {esc(ev.get('titulo', ''))}</h4>"
            f"<p><small>Tipo: {esc(ev.get('tipo', ''))}</small></p>"
            f"<ul>{cifras_li}</ul>"
            + (f"<p><em>Hallazgo: {esc(ev['nota'])}</em></p>" if ev.get("nota") else "")
            + "</div>"
        )
    ev_html = "".join(ev_cards) or "<p>Sin evidencias fijadas.</p>"

    return f"""<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <title>Reporte PPDAC · SiGAD</title>
  <style>
    body{{font-family:Inter,system-ui,sans-serif;color:#18181b;background:#f6f6f3;margin:0;padding:28px}}
    .wrap{{max-width:860px;margin:0 auto;background:#fff;border:1px solid #e5e4df;border-radius:10px;padding:28px}}
    h1{{margin:0 0 6px;color:#18181b;letter-spacing:-.02em}} h2{{margin:22px 0 8px;color:#18181b;font-size:1.05rem;border-bottom:1px solid #e5e4df;padding-bottom:5px}}
    .meta{{color:#71717a;font-size:.84rem;margin-bottom:18px}}
    .card{{background:#fafaf8;border:1px solid #e5e4df;border-radius:8px;padding:12px 14px;margin:10px 0}}
    table{{width:100%;border-collapse:collapse;font-size:.86rem}} th,td{{border:1px solid #e5e4df;padding:7px 9px;text-align:left}} th{{background:#f1f0ec;color:#18181b}}
    ul{{columns:2;gap:18px;margin:6px 0}}
    @media print{{body{{background:#fff;padding:0}} .wrap{{border:0}}}}
  </style>
</head>
<body>
  <div class="wrap">
    <h1>Reporte del Ciclo PPDAC · SiGAD</h1>
    <p class="meta">Generado: {esc(fecha)} · Dataset v{esc(str(s.get('dataset_version', 0)))} · Análisis v{esc(str(s.get('analysis_version', 0)))}</p>
    <h2>1. Problema (Goal confirmado)</h2>
    <div class="card"><strong>{esc(objetivo)}</strong></div>
    <h2>2–3. Preparación de Datos (F3)</h2>
    <p>Filas iniciales: <strong>{esc(str(ini.get('filas', '—')))}</strong> → Filas preparadas: <strong>{esc(str(act.get('filas', '—')))}</strong></p>
    <table><thead><tr><th>Variable</th><th>Acción</th><th>Cambios</th><th>Nivel</th></tr></thead><tbody>{hist_rows}</tbody></table>
    <h2>4. Evidencia Analítica (F4)</h2>
    {ev_html}
    <h2>5. Conclusión Sustentada (F5)</h2>
    <div class="card">
      <p><strong>Respuesta directa:</strong> {esc(conc.get('respuesta_directa', ''))}</p>
      <p><strong>Respaldo con evidencia:</strong> {esc(conc.get('respaldo_evidencia', ''))}</p>
      <p><strong>Limitaciones reales:</strong> {esc(conc.get('limitaciones', ''))}</p>
      <p><strong>Alcance no causal:</strong> {esc(conc.get('alcance_no_causal', ''))}</p>
    </div>
  </div>
</body>
</html>"""


def registrar_fase5(app, evaluar=None, generar=None, redactar=None):
    from registro import sesiones_fase
    sesiones, lock = sesiones_fase(5), threading.RLock()
    app.extensions["fase5"] = {"sesiones": sesiones, "lock": lock}

    def recuperar():
        s = sesiones.get(request.headers.get("X-SiGAD-Phase5"))
        if s is None:
            raise KeyError("Sesión de fase 5 no encontrada.")
        return s

    def estado(s):
        apoyo = copy.deepcopy(s.get("apoyo"))
        subs = subtareas_lightva_f5(s, apoyo["grado"] if apoyo else s["motor"].nivel)
        if apoyo is not None:
            apoyo["subtareas"] = subs
        return {
            "sesion": s["token"],
            "origen_fase4": s["origen"],
            "tarea": s["tarea"],
            "revision": s["revision"],
            "dataset_version": s["dataset_version"],
            "analysis_version": s["analysis_version"],
            "completada": s["completada"],
            "nivel": s["motor"].nivel,
            "motor": s["motor"].resumen(),
            "objetivo": copy.deepcopy(s.get("objetivo")),
            "comparativa_f3": copy.deepcopy(s.get("comparativa_f3")),
            "historial_f3": copy.deepcopy(s.get("historial_f3")),
            "evidencias": copy.deepcopy(s["evidencias"]),
            "interpretacion_f4": s.get("interpretacion_f4", ""),
            "borrador": copy.deepcopy(s["borrador"]),
            "verificacion_automatica": copy.deepcopy(s.get("verificacion_automatica")),
            "resultado": copy.deepcopy(s.get("resultado")),
            "apoyo": apoyo,
            "subtareas_lightva": subs,
            "conclusion_sustentada": copy.deepcopy(s.get("conclusion_sustentada")),
            "ayudas": copy.deepcopy(s["ayudas"]),
            "selecciones": copy.deepcopy(s.get("selecciones", [])),
        }

    def entrada_f5(s, bloques, verif):
        return copy.deepcopy({
            "tarea": {
                "id": s["tarea"],
                "fase": "Conclusión",
                "consigna": "Redacta una conclusión sustentada en 4 bloques: respuesta directa, evidencia F4, limitaciones y alcance no causal.",
            },
            "rubrica": {
                "version": "fase5-v1",
                "criterios": RUBRICA,
                "escala": {"0": "ausente o incorrecto", "1": "parcial", "2": "adecuado", "null": "N/A"},
            },
            "objetivo": s.get("objetivo"),
            "comparativa_f3": s.get("comparativa_f3"),
            "evidencias_f4": [
                {"id": e["id"], "titulo": e["titulo"], "cifras": e["cifras"], "diagnosticos": e["diagnosticos"], "hallazgo": e.get("nota")}
                for e in s["evidencias"]
            ],
            "bloques_estudiante": bloques,
            "verificacion_automatica": verif,
            "grado_seleccionado": s["motor"].nivel,
            "restricciones": [
                "No inventar cifras ni modificar BKT ni el grado de ayuda.",
                "Penalizar en rigor (K20) cualquier afirmación causal injustificada y en evidencia (K18) cifras inventadas.",
            ],
        })

    @app.post("/api/fase5/sesion")
    def iniciar_fase5():
        f4 = app.extensions.get("fase4")
        if not f4:
            return jsonify(error="La fase 4 no está configurada."), 503
        d = request.get_json(silent=True) or {}
        modo_req = request.headers.get("X-SiGAD-Mode") or d.get("modo") or "entrenamiento"
        participante = request.headers.get("X-SiGAD-Participant") or d.get("participant_id") or "anon"
        with f4["lock"], lock:
            anterior = f4["sesiones"].get(request.headers.get("X-SiGAD-Phase4"))
            if not anterior:
                return jsonify(error="Completa primero la fase 4 (Análisis)."), 409
            if not anterior.get("completada") and not (modo_req == "control" and anterior.get("evidencias")):
                return jsonify(error="Confirma primero la evidencia analítica en la fase 4."), 409
            aver = anterior.get("analysis_version", 0)
            for s in sesiones.values():
                if s["origen"] == anterior["token"] and s["analysis_version"] == aver and s.get("modo_sesion") == modo_req:
                    return jsonify(estado(s))
            motor = MotorFase5(**app.config.get("FASE5_BKT", {}))
            if modo_req in ("evaluacion_independiente", "control"):
                motor.modo = "evaluacion_independiente"
            token = str(uuid.uuid4())
            s = {
                "token": token,
                "origen": anterior["token"],
                "tarea": str(uuid.uuid4()),
                "modo_sesion": modo_req,
                "participant_id": participante,
                "dataset_version": anterior.get("dataset_version", 0),
                "analysis_version": aver,
                "revision": 0,
                "completada": False,
                "ocupada": False,
                "objetivo": copy.deepcopy(anterior.get("objetivo")),
                "comparativa_f3": copy.deepcopy(anterior.get("comparativa_f3")),
                "historial_f3": copy.deepcopy(anterior.get("historial_f3", [])),
                "evidencias": copy.deepcopy(anterior.get("evidencias", [])),
                "interpretacion_f4": (anterior.get("evidencia_analitica") or {}).get("interpretacion", ""),
                "motor": motor,
                "borrador": {k: "" for k in BLOQUES},
                "verificacion_automatica": None,
                "resultado": None,
                "apoyo": None,
                "apoyo_clave": None,
                "conclusion_sustentada": None,
                "ayudas": [],
                "respuestas": {},
                "evaluaciones": [],
                "eventos": [],
            }
            sesiones[token] = s
            if len(sesiones) > 40:
                sesiones.popitem(last=False)
            return jsonify(estado(s))

    @app.get("/api/fase5/estado")
    def estado_f5():
        with lock:
            try:
                return jsonify(estado(recuperar()))
            except KeyError as e:
                return jsonify(error=str(e)), 404

    @app.post("/api/fase5/redaccion")
    def redaccion_f5():
        d = request.get_json(silent=True)
        if not isinstance(d, dict) or d.get("campo") not in BLOQUES:
            return jsonify(error="Parte de la conclusión inválida."), 400
        nota = d.get("texto")
        if not isinstance(nota, str) or not nota.strip() or len(nota) > 2500:
            return jsonify(error="Texto inválido."), 400
        with lock:
            try:
                s = recuperar()
            except KeyError as e:
                return jsonify(error=str(e)), 404
            if s["modo_sesion"] != "entrenamiento" or s["completada"]:
                return jsonify(error="Edición no disponible."), 409
            pregunta = (s.get("objetivo") or {}).get("pregunta", "")
            evs = s["evidencias"]
            ev = next((e for e in evs if e.get("tipo") == "temporal"), evs[0] if evs else None)
        if not redactar or not ev:
            return jsonify(propuesta=nota)
        return jsonify(redactar(nota, pregunta, ev, d["campo"].replace("_", " ")))

    @app.post("/api/fase5/accion")
    def accion_f5():
        d = request.get_json(silent=True) or {}
        with lock:
            try:
                s = recuperar()
            except KeyError as e:
                return jsonify(error=str(e)), 404
            if s["ocupada"] or ("revision" in d and d.get("revision") != s["revision"]) or s["completada"]:
                return jsonify(error="La sesión cambió o la conclusión ya está confirmada."), 409
            accion = d.get("accion")
            if accion == "ayuda" and "borrador" in d:
                borrador = d["borrador"]
                if not isinstance(borrador, dict) or set(borrador) != set(BLOQUES) or any(
                    not isinstance(v, str) or len(v) > 2500 for v in borrador.values()
                ):
                    return jsonify(error="Revisa el texto de tu conclusión."), 400
                s["borrador"] = borrador
                s["verificacion_automatica"] = None
            anterior = s["motor"].nivel
            if accion == "ayuda":
                s["motor"].ayuda(oportunidad=s["tarea"])
            elif accion == "prescribir":
                s["motor"].prescribir(oportunidad=s["tarea"])
            elif accion == "timeout":
                if not s["motor"].registrar_timeout(s["tarea"]):
                    return jsonify(estado=estado(s))
            else:
                return jsonify(error="Acción no reconocida."), 400
            ev = {"tipo": accion, "anterior": anterior, "nivel": s["motor"].nivel}
            s["ayudas"].append(ev)
            s["apoyo"] = None
            s["apoyo_clave"] = None
            reg = _registro_trazas(app)
            if reg is not None:
                reg.registrar(
                    participant_id=s.get("participant_id", "anon"),
                    session_id=s["token"],
                    phase="F5",
                    task_id=s["tarea"],
                    opportunity_id=s["tarea"],
                    event_type=accion,
                    assistance_received=anterior,
                    assistance_next=s["motor"].nivel,
                    rule_applied=s["motor"].decision.get("regla", ""),
                    mode=s.get("modo_sesion", "entrenamiento"),
                )
            return jsonify(estado=estado(s))

    @app.post("/api/fase5/apoyo")
    def apoyo_f5():
        d = request.get_json(silent=True) or {}
        with lock:
            try:
                s = recuperar()
            except KeyError as e:
                return jsonify(error=str(e)), 404
            if s["ocupada"] or ("revision" in d and d.get("revision") != s["revision"]):
                return jsonify(error="La sesión cambió. Actualiza y reintenta."), 409
            grado = s["motor"].nivel
            if s["completada"] or grado == 1 or (s.get("apoyo") and s.get("apoyo_clave") == grado):
                return jsonify(estado=estado(s))
            verif = s.get("verificacion_automatica") or verificar_bloques_determinista(
                s["borrador"], s["evidencias"], s["comparativa_f3"]
            )
            ctx = entrada_f5(s, s["borrador"], verif)
            criterios = (s.get("resultado") or {}).get("criterios", {})
            pendientes = [b for b, h in zip(BLOQUES, HABILIDADES)
                          if not s["borrador"][b].strip() or criterios.get(h, {}).get("puntuacion") in (0, 1)]
            if grado >= 3 or not criterios or not pendientes:
                pendientes = list(BLOQUES)
            ctx["apartados_pendientes"] = pendientes
            ctx["observaciones"] = {b: criterios[h]["explicacion"] for b, h in zip(BLOQUES, HABILIDADES)
                                    if b in pendientes and h in criterios}
            s["ocupada"] = True
        origen = "lightva_groq" if generar else "local"
        privadas = s.get("tarjetas") or []
        def construir(proveedor):
            if grado == 3:
                tarjetas, publico = preparar_tarjetas(s, proveedor, ctx)
                return tarjetas, {"conclusion": publico}
            if grado == 4 and privadas:
                correcta = next(t for t in privadas if t["error"] is None)
                return [], {k: {"ayuda": v, "pista": correcta["pista"]} for k, v in correcta["bloques"].items()}
            if proveedor:
                return [], validar_apoyo_fase5(proveedor(ctx), grado, pendientes, s["evidencias"])
            return [], apoyo_local_fase5(s, grado, pendientes)
        if grado == 4 and privadas:
            origen = s.get("origen_tarjetas", "local")
        try:
            privadas, guias = construir(generar)
        except Exception as error:
            origen = "local"
            codigo, _ = error_evaluacion(error, "apoyo")
            app.logger.warning("Apoyo fase 5 (respaldo local): grado=%s codigo=%s", grado, codigo)
            try:
                privadas, guias = construir(None)
            except Exception:
                with lock:
                    s["ocupada"] = False
                return jsonify(error="No se pudo preparar la ayuda. Tu borrador sigue guardado."), 502
        apoyo = {"grado": grado, "origen": origen, "guias": guias,
                 "mensaje": {2: "Completa tu conclusión", 3: "Elige una conclusión", 4: "Conclusión final"}[grado]}
        if grado == 2:
            apoyo["revision_campos"] = revision_por_campo(s, guias)
        with lock:
            s["ocupada"] = False
            s["tarjetas"] = privadas
            s["apoyo"] = apoyo
            s["apoyo_clave"] = grado
            if grado == 3:
                s["origen_tarjetas"] = origen
            if grado == 4:
                cerrar_conclusion_guiada(s, {k: guias[k]["ayuda"] for k in BLOQUES}, "prescrito")
                s["motor"].exposicion_prescripcion = True
                for bloque, k in zip(BLOQUES, HABILIDADES):
                    if bloque in pendientes:
                        s["motor"].prescripcion_por_oportunidad.add((s["tarea"], k))
            s["ayudas"].append(copy.deepcopy(apoyo))
            reg = _registro_trazas(app)
            if reg is not None:
                for bloque, habilidad in zip(BLOQUES, HABILIDADES):
                    if grado == 3 or bloque in guias:
                        reg.registrar(participant_id=s.get("participant_id", "anon"), session_id=s["token"],
                                      phase="F5", task_id=s["tarea"], opportunity_id=s["tarea"],
                                      skill_id=IDS_HABILIDADES[habilidad], event_type="apoyo_entregado",
                                      assistance_received=grado, assistance_next=grado,
                                      prescription_exposure=grado == 4, rule_applied=origen, mode=s["modo_sesion"])
            return jsonify(estado=estado(s))

    @app.post("/api/fase5/seleccionar")
    def seleccionar_f5():
        d = request.get_json(silent=True)
        if not isinstance(d, dict) or type(d.get("indice")) is not int or not 0 <= d["indice"] < 4:
            return jsonify(error="Elige una conclusión."), 400
        clave, indice = "conclusion", d["indice"]
        with lock:
            try:
                s = recuperar()
            except KeyError as e:
                return jsonify(error=str(e)), 404
            guia = (s.get("apoyo") or {}).get("guias", {}).get(clave)
            if (s["ocupada"] or s["completada"] or s["motor"].nivel != 3 or not guia
                    or guia.get("id") != d.get("id") or d.get("revision") != s["revision"]
                    or not s.get("tarjetas")):
                return jsonify(error="Estas opciones ya no están activas."), 409
            intentos = guia["intentos"]
            if any(i["indice"] == indice for i in intentos):
                return jsonify(estado=estado(s))
            opcion = s["tarjetas"][indice]
            acierto = opcion["error"] is None
            intentos.append({"indice": indice, "acierto": acierto, "pista": opcion["pista"]})
            if acierto:
                cerrar_conclusion_guiada(s, opcion["bloques"], "seleccion_guiada")
                for previo in s.get("selecciones", []):
                    if previo["id"] == guia["id"]:
                        previo["correcta"] = indice
            evento = {"id": guia["id"], "bloque": clave, "opciones": guia["opciones"], "indice": indice,
                      "correcta": indice if acierto else None,
                      "acierto": acierto, "error": opcion["error"], "intento": len(intentos)}
            s.setdefault("selecciones", []).append(evento)
            reg = _registro_trazas(app)
            if reg is not None:
                reg.registrar(participant_id=s.get("participant_id", "anon"), session_id=s["token"],
                              phase="F5", task_id=s["tarea"], opportunity_id=s["tarea"],
                              skill_id="K17-K20",
                              event_type="seleccion_tarjeta", attempt_id=guia["id"] + "-" + str(len(intentos)),
                              response_text=" ".join(opcion["bloques"].values()), model_output=copy.deepcopy(evento),
                              validator_result="accepted" if acierto else "rejected",
                              validator_reason=opcion["error"] or "", assistance_received=3,
                              assistance_next=3, mode=s["modo_sesion"])
            return jsonify(estado=estado(s))

    @app.post("/api/fase5/evaluar")
    def evaluar_f5():
        d = request.get_json(silent=True) or {}
        try:
            intento = texto(d.get("intento"), 100)
            norm = normalizar_bloques(d)
            bloques = {k: texto(norm[k], 2500) for k in BLOQUES}
        except ValueError:
            return jsonify(error="Completa los cuatro bloques de la conclusión antes de evaluar."), 400
        es_principal = d.get("es_tarea_principal", True) is not False
        with lock:
            try:
                s = recuperar()
            except KeyError as e:
                return jsonify(error=str(e)), 404
            huella = hashlib.sha256(json.dumps(bloques, sort_keys=True).encode()).hexdigest()
            prev = s["respuestas"].get(intento)
            if prev:
                if prev["huella"] != huella:
                    return jsonify(error="Ese intento corresponde a otra conclusión."), 409
                return jsonify(prev["estado"])
            if s["ocupada"] or ("revision" in d and d.get("revision") != s["revision"]) or s["completada"]:
                return jsonify(error="La sesión cambió o la conclusión ya fue confirmada."), 409
            s["borrador"] = copy.deepcopy(bloques)
            verif = verificar_bloques_determinista(bloques, s["evidencias"], s["comparativa_f3"])
            s["verificacion_automatica"] = verif
            ctx = entrada_f5(s, bloques, verif)
            s["ocupada"] = True
        try:
            if evaluar is not None:
                bruto = objeto(evaluar(bloques, ctx))
            else:
                bruto = evaluar_local_fase5(bloques, verif)
            resultado = validar_evaluacion_fase5(bruto)
            if verif["causalidad"]["alerta_causal"] and resultado["criterios"]["rigor"]["puntuacion"] == 2:
                resultado["criterios"]["rigor"]["puntuacion"] = 1
                resultado["criterios"]["rigor"]["explicacion"] += " (Verificador: reformula lenguaje causal.)"
                resultado["completa"] = False
        except Exception as error:
            codigo, mensaje = error_evaluacion(error)
            app.logger.warning("Evaluación fase 5: codigo=%s tipo=%s", codigo, type(error).__name__)
            with lock:
                s["ocupada"] = False
            return jsonify(error=mensaje, codigo=codigo, reintentable=True), 502
        with lock:
            completada, grado = s["motor"].registrar(
                s["tarea"],
                intento,
                {k: v["puntuacion"] for k, v in resultado["criterios"].items()},
                oportunidad=s["tarea"],
                es_tarea_principal=es_principal,
            )
            reg = _registro_trazas(app)
            if reg is not None:
                reg.registrar_evaluacion_motor(
                    participant_id=s.get("participant_id", "anon"),
                    session_id=s["token"],
                    phase="F5",
                    task_id=s["tarea"],
                    opportunity_id=s["tarea"],
                    attempt_id=intento,
                    ids_habilidades=IDS_HABILIDADES,
                    motor=s["motor"],
                    assistance_received=grado,
                    mode=s.get("modo_sesion", "entrenamiento"),
                )
            s["ocupada"] = False
            s["completada"] = completada
            s["resultado"] = resultado
            s["apoyo"] = None
            s["apoyo_clave"] = None
            s["evaluaciones"].append({"bloques": bloques, "verificacion": verif, "evaluacion": resultado, "grado": grado})
            if completada:
                s["conclusion_sustentada"] = {
                    **bloques,
                    "origen": "prescrito" if grado == 4 else "usuario",
                    "verificacion": verif,
                }
            s["revision"] += 1
            resp = estado(s)
            s["respuestas"][intento] = {"huella": huella, "estado": resp}
            return jsonify(resp)

    @app.get("/api/fase5/reporte")
    def descargar_reporte_f5():
        with lock:
            try:
                s = recuperar()
            except KeyError as e:
                return jsonify(error=str(e)), 404
            if request.args.get("formato") == "json":
                return jsonify(estado(s))
            doc = generar_reporte_html(s)
            return Response(
                doc,
                mimetype="text/html; charset=utf-8",
                headers={"Content-Disposition": "attachment; filename=reporte_sigad_ppdac.html"},
            )
