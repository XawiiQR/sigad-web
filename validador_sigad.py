"""Validador determinista de salidas del evaluador LLM antes de BKT (Sección 4.8 y Protocolo §6).

Implementa los tres niveles de verificación determinista:
- Nivel 1 (Esquema JSON y dominio): claves requeridas, tipos y calificaciones en {0, 1, 2, None/"no aplica"}.
- Nivel 2 (Veracidad contra cálculos del backend): columnas citadas, rango de años y métricas numéricas.
- Nivel 3 (Contrato pedagógico por grado): bloquea texto que exceda el grado de ayuda autorizado.

Ninguna salida rechazada consume la oportunidad de práctica ni modifica el estado BKT.
"""
import json
import re

PATRONES_PISTA_O_DIRECCION = (
    r"\b(?:pista|sugerencia|te\s+sugiero|intenta\s+(?:usar|revisar|mirar|comparar)|"
    r"revisa\s+la\s+columna|observa\s+la\s+columna|podrías\s+(?:usar|elegir|revisar)|"
    r"elige\s+entre|opción\s+1|paso\s+1)\b",
)
PATRONES_SOLUCION_MODELO = (
    r"\b(?:la\s+respuesta\s+correcta\s+es|la\s+solución\s+(?:modelo|completa)\s+es|"
    r"debes\s+escribir\s+exactamente|copia\s+esta\s+pregunta|"
    r"la\s+variable\s+que\s+debes\s+seleccionar\s+es|usa\s+exactamente\s+esta\s+respuesta)\b",
)


def _normalizar_puntuacion(valor):
    """Normaliza 0, 1, 2 o 'no aplica'/None; rechaza cualquier otro valor (ej. 3, bool, str)."""
    if valor is None:
        return None
    if isinstance(valor, str):
        limpio = valor.strip().lower()
        if limpio in {"no aplica", "n/a", "na"}:
            return None
        raise ValueError(f"Calificación fuera de dominio: {valor!r}")
    if isinstance(valor, bool) or not isinstance(valor, int) or valor not in (0, 1, 2):
        raise ValueError(f"Calificación fuera de dominio: {valor!r}")
    return valor


def validar_nivel1_esquema(salida_raw, habilidades_esperadas):
    """Nivel 1: valida JSON, claves obligatorias y dominio {0, 1, 2, no aplica}."""
    if isinstance(salida_raw, str):
        try:
            datos = json.loads(salida_raw)
        except json.JSONDecodeError as exc:
            return False, f"nivel1_json_invalido: {exc.msg}", None
    elif isinstance(salida_raw, dict):
        datos = salida_raw
    else:
        return False, "nivel1_tipo_invalido", None

    criterios = datos.get("criterios")
    if not isinstance(criterios, dict):
        return False, "nivel1_falta_criterios", None

    faltantes = set(habilidades_esperadas) - set(criterios)
    extras = set(criterios) - set(habilidades_esperadas)
    if faltantes or extras:
        return False, f"nivel1_habilidades_incompatibles: faltan={sorted(faltantes)} extras={sorted(extras)}", None

    puntuaciones = {}
    justificaciones = {}
    for k in habilidades_esperadas:
        item = criterios.get(k)
        if not isinstance(item, dict) or "puntuacion" not in item:
            return False, f"nivel1_criterio_incompleto:{k}", None
        try:
            puntuaciones[k] = _normalizar_puntuacion(item["puntuacion"])
        except ValueError as exc:
            return False, f"nivel1_{exc}", None
        just = item.get("explicacion", "")
        if not isinstance(just, str) or not just.strip():
            return False, f"nivel1_falta_explicacion:{k}", None
        justificaciones[k] = just.strip()

    normalizado = {
        "puntuaciones": puntuaciones,
        "justificaciones": justificaciones,
        "columnas_citadas": datos.get("columnas_citadas", datos.get("variables_utilizadas", [])),
        "cifras_citadas": datos.get("cifras_citadas", {}),
        "periodo_citado": datos.get("periodo_citado"),
        "texto_estudiante": datos.get("texto_estudiante", datos.get("feedback", "")),
    }
    return True, "ok", normalizado


def validar_nivel2_backend(normalizado, contexto_backend):
    """Nivel 2: contrasta columnas, periodo y cifras citadas contra cálculos reales del backend."""
    if not contexto_backend:
        return True, "ok"

    columnas_validas = set(contexto_backend.get("columnas", ()))
    citadas = normalizado.get("columnas_citadas") or []
    if not isinstance(citadas, list):
        return False, "nivel2_columnas_formato_invalido"
    if columnas_validas:
        for col in citadas:
            if not isinstance(col, str) or col not in columnas_validas:
                return False, f"nivel2_columna_inexistente:{col}"

    # Verificar periodo citado contra [anio_min, anio_max] del backend
    periodo_real = contexto_backend.get("periodo")
    periodo_citado = normalizado.get("periodo_citado")
    if periodo_real and periodo_citado:
        anio_min, anio_max = periodo_real
        anios_encontrados = [int(a) for a in re.findall(r"\b(19\d{2}|20\d{2})\b", str(periodo_citado))]
        for anio in anios_encontrados:
            if anio < anio_min or anio > anio_max:
                return False, f"nivel2_periodo_fuera_de_rango:{anio}"

    # Verificar cifras estructuradas citadas contra métricas reales del backend
    metricas_reales = contexto_backend.get("metricas", {})
    cifras_citadas = normalizado.get("cifras_citadas") or {}
    tolerancia = float(contexto_backend.get("tolerancia_numerica", 0.05))
    if isinstance(cifras_citadas, dict) and metricas_reales:
        for clave, val_citado in cifras_citadas.items():
            if clave not in metricas_reales:
                return False, f"nivel2_metrica_desconocida:{clave}"
            try:
                v_cit = float(val_citado)
                v_real = float(metricas_reales[clave])
            except (TypeError, ValueError):
                return False, f"nivel2_cifra_no_numerica:{clave}"
            escala = max(1.0, abs(v_real))
            if abs(v_cit - v_real) > tolerancia * escala:
                return False, f"nivel2_cifra_inconsistente:{clave}={v_cit}!={v_real}"

    # También revisar referencias explícitas tipo `columna` o columnas inexistentes en justificaciones
    columnas_prohibidas = set(contexto_backend.get("columnas_invalidas_conocidas", ()))
    texto_just = " ".join(normalizado.get("justificaciones", {}).values())
    for col_inv in columnas_prohibidas:
        if re.search(rf"\b{re.escape(col_inv)}\b", texto_just, flags=re.I):
            return False, f"nivel2_justificacion_cita_columna_inexistente:{col_inv}"

    return True, "ok"


def validar_nivel3_grado_pedagogico(texto_estudiante, grado_autorizado):
    """Nivel 3: reglas deterministas que bloquean texto que exceda el grado de ayuda autorizado."""
    texto = (texto_estudiante or "").strip()
    if not texto:
        return True, "ok"

    g = int(grado_autorizado)
    if g == 1:
        # En Autónomo no se permiten pistas, sugerencias de dirección ni soluciones modelo.
        for pat in PATRONES_PISTA_O_DIRECCION + PATRONES_SOLUCION_MODELO:
            if re.search(pat, texto, flags=re.I):
                return False, "nivel3_excede_grado_autonomo"
    elif g in (2, 3):
        # En Orientar y Dirigir no se permite revelar la solución modelo literal.
        for pat in PATRONES_SOLUCION_MODELO:
            if re.search(pat, texto, flags=re.I):
                return False, f"nivel3_revela_solucion_en_grado_{g}"
    return True, "ok"


def aplicar_evaluacion_validada(
    motor,
    *,
    tarea,
    intento,
    salida_modelo,
    contexto_backend=None,
    oportunidad=None,
    es_tarea_principal=True,
    artifact_version=1,
    trazas=None,
    meta_traza=None,
):
    """Valida salida LLM (Niveles 1–3) y, solo si es aceptada, actualiza el motor BKT.

    Si una salida es rechazada:
    - NO consume la oportunidad de práctica en BKT.
    - NO altera las probabilidades de dominio.
    - Registra el rechazo en trazas si se proporcionó `trazas`.
    """
    grado_actual = motor.nivel
    ok1, mot1, norm = validar_nivel1_esquema(salida_modelo, motor.habilidades_definidas)
    if not ok1:
        return _resultado_rechazo(motor, "rejected", mot1, trazas, meta_traza, tarea, oportunidad, intento, salida_modelo)

    ok2, mot2 = validar_nivel2_backend(norm, contexto_backend or {})
    if not ok2:
        return _resultado_rechazo(motor, "rejected", mot2, trazas, meta_traza, tarea, oportunidad, intento, salida_modelo)

    ok3, mot3 = validar_nivel3_grado_pedagogico(norm.get("texto_estudiante", ""), grado_actual)
    if not ok3:
        return _resultado_rechazo(motor, "blocked", mot3, trazas, meta_traza, tarea, oportunidad, intento, salida_modelo)

    puntuaciones = norm["puntuaciones"]
    # Caso especial: todas las habilidades son "no aplica" -> no penaliza ni actualiza BKT
    if all(v is None for v in puntuaciones.values()):
        res = {
            "validator_result": "accepted",
            "validator_reason": "all_not_applicable",
            "completada": None,
            "nivel_usado": grado_actual,
            "bkt_updated": False,
            "puntuaciones": puntuaciones,
        }
        return res

    completada, nivel_usado = motor.registrar(
        tarea,
        intento,
        puntuaciones,
        oportunidad=oportunidad,
        es_tarea_principal=es_tarea_principal,
        artifact_version=artifact_version,
    )
    bkt_updated = any(info.get("bkt_eligible") for info in motor.ultima_evaluacion_bkt.values())

    if trazas is not None:
        meta = meta_traza or {}
        trazas.registrar_evaluacion_motor(
            participant_id=meta.get("participant_id", "anon"),
            session_id=meta.get("session_id", ""),
            phase=meta.get("phase", ""),
            goal_id=meta.get("goal_id", ""),
            goal_version=meta.get("goal_version", 1),
            artifact_version=artifact_version,
            task_id=tarea,
            opportunity_id=oportunidad or tarea,
            attempt_id=intento,
            ids_habilidades=meta.get("ids_habilidades"),
            motor=motor,
            assistance_received=nivel_usado,
            mode=motor.modo,
            response_text=meta.get("response_text"),
            model_output=salida_modelo,
            validator_result="accepted",
            validator_reason="ok",
            model_id=meta.get("model_id", ""),
            prompt_version=meta.get("prompt_version", ""),
            model_params=meta.get("model_params"),
        )

    return {
        "validator_result": "accepted",
        "validator_reason": "ok",
        "completada": completada,
        "nivel_usado": nivel_usado,
        "bkt_updated": bkt_updated,
        "puntuaciones": puntuaciones,
        "evaluacion_bkt": dict(motor.ultima_evaluacion_bkt),
        "decision": dict(motor.decision),
    }


def _resultado_rechazo(motor, estado, motivo, trazas, meta_traza, tarea, oportunidad, intento, salida_modelo):
    if trazas is not None:
        meta = meta_traza or {}
        trazas.registrar(
            participant_id=meta.get("participant_id", "anon"),
            session_id=meta.get("session_id", ""),
            phase=meta.get("phase", ""),
            goal_id=meta.get("goal_id", ""),
            goal_version=meta.get("goal_version", 1),
            task_id=tarea,
            opportunity_id=oportunidad or tarea,
            attempt_id=intento,
            skill_id=meta.get("skill_id", "ALL"),
            event_type="validator_rejected",
            rubric_score=None,
            evidence_valid=False,
            bkt_eligible=False,
            bkt_input="none",
            assistance_received=motor.nivel,
            assistance_next=motor.nivel,
            rule_applied=motivo,
            mode=motor.modo,
            response_text=meta.get("response_text"),
            model_output=salida_modelo,
            validator_result=estado,
            validator_reason=motivo,
            model_id=meta.get("model_id", ""),
            prompt_version=meta.get("prompt_version", ""),
            model_params=meta.get("model_params"),
        )
    return {
        "validator_result": estado,
        "validator_reason": motivo,
        "completada": None,
        "nivel_usado": motor.nivel,
        "bkt_updated": False,
        "puntuaciones": None,
    }
