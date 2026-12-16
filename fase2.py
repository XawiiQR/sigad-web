"""Fase Plan: evidencia evaluada, BKT, política y generación independientes."""
import copy
import hashlib
import json
import re
import threading
import time
import uuid
from collections import OrderedDict

from flask import jsonify, request
from motor_fase2 import HABILIDADES, IDS_HABILIDADES, RUBRICA, MotorFase2
from calidad_fase2 import (
    resumen_calidad, detalle_calidad, resumen_cobertura_conjunta, vista_previa_analisis,
)

ACCIONES = {
    'revisar_faltantes': 'Revisar los datos faltantes antes de decidir',
    'imputar': 'Completar valores faltantes (imputación), eligiendo el método en la fase 3',
    'excluir_faltantes': 'Analizar solo registros completos, revisando la pérdida de cobertura',
    'revisar_atipicos': 'Revisar los valores atípicos antes de decidir si son errores',
    'conservar_atipicos': 'Conservar los valores atípicos como observaciones por verificar',
    'construir_fecha': 'Organizar las columnas temporales para construir la fecha',
    'conservar_unidades': 'Conservar las unidades originales',
    'evaluar_escalado': 'Evaluar el escalado según el análisis que se realizará',
    'revisar_categorias': 'Revisar las categorías y sus frecuencias',
    'excluir_identificador': 'Usar el identificador solo para localizar registros',
    'revisar_coordenadas': 'Comprobar las coordenadas y su sistema de referencia',
}


def acciones_disponibles(variable, contexto):
    col, rol = variable['columna'], variable['rol']
    acciones = []
    if contexto['faltantes'].get(col):
        acciones += ['revisar_faltantes', 'imputar', 'excluir_faltantes']
    if col in contexto['atipicos_iqr']:
        acciones += ['revisar_atipicos', 'conservar_atipicos']
    acciones += {'medida': ['conservar_unidades', 'evaluar_escalado'],
                 'tiempo': ['construir_fecha'], 'categoria': ['revisar_categorias'],
                 'identificador': ['excluir_identificador'],
                 'coordenada': ['revisar_coordenadas']}.get(rol, [])
    return acciones


def objeto(resultado):
    if isinstance(resultado, str):
        resultado = json.loads(resultado)
    if not isinstance(resultado, dict):
        raise ValueError("Se esperaba un objeto JSON.")
    return copy.deepcopy(resultado)


def texto(valor, limite=4000):
    if not isinstance(valor, str) or not 1 <= len(valor.strip()) <= limite:
        raise ValueError("Texto ausente o demasiado largo.")
    return valor.strip()


def validar_plan(resultado, columnas):
    plan = objeto(resultado)
    pasos = plan.get('pasos')
    if not isinstance(pasos, list) or not 1 <= len(pasos) <= 15:
        raise ValueError("El plan debe contener entre uno y quince pasos.")
    limpios = []
    for paso in pasos:
        if not isinstance(paso, dict):
            raise ValueError("Paso inválido.")
        variables = paso.get('variables')
        if (not isinstance(variables, list) or not variables or
                any(not isinstance(v, str) or v not in columnas for v in variables)):
            raise ValueError("El plan debe referirse a columnas existentes.")
        limpios.append({'accion': texto(paso.get('accion'), 1500),
                        'variables': list(dict.fromkeys(variables)),
                        'justificacion': texto(paso.get('justificacion'), 1500)})
    return {'pasos': limpios}


def validar_evaluacion(resultado, columnas):
    r = objeto(resultado)
    criterios = r.get('criterios')
    if not isinstance(criterios, dict) or set(criterios) != set(HABILIDADES):
        raise ValueError("Rúbrica incompleta.")
    limpios = {}
    aplicables = []
    for habilidad, criterio in criterios.items():
        if not isinstance(criterio, dict):
            raise ValueError("Puntuación inválida.")
        punt = criterio.get('puntuacion')
        if punt is not None and (type(punt) is not int or punt not in (0, 1, 2)):
            raise ValueError("Puntuación inválida.")
        limpios[habilidad] = {'puntuacion': punt,
                             'explicacion': texto(criterio.get('explicacion'), 1500)}
        if punt is not None:
            aplicables.append(limpios[habilidad])
    if not aplicables:
        raise ValueError("La evaluación debe incluir al menos una habilidad aplicable.")
    variables = r.get('variables_utilizadas')
    if (not isinstance(variables, list) or not variables or
            any(not isinstance(v, str) or v not in columnas for v in variables)):
        raise ValueError("Variables de evaluación inválidas.")
    completa = all(c['puntuacion'] == 2 for c in aplicables)
    # El evaluador no puede cerrar una tarea con una etiqueta de éxito incoherente.
    plan = validar_plan(r.get('plan'), columnas) if completa else None
    return {'criterios': limpios, 'variables_utilizadas': variables,
            'feedback': texto(r.get('feedback'), 2000), 'admisible': True,
            'completa': completa, 'plan': plan}


def validar_apoyo(resultado, nivel, columnas):
    r = objeto(resultado)
    mensaje = texto(r.get('mensaje'), 2000)
    if nivel == 2:
        if set(r) != {'mensaje'}:
            raise ValueError("Orientar solo admite una pista.")
        return {'grado': nivel, 'mensaje': mensaje}
    if nivel == 3:
        opciones = r.get('opciones')
        if not isinstance(opciones, list) or len(opciones) != 3:
            raise ValueError("Dirigir requiere tres planes alternativos.")
        planes = [validar_plan(p, columnas) for p in opciones]
        if len({json.dumps(p, sort_keys=True, ensure_ascii=False) for p in planes}) != 3:
            raise ValueError("Las alternativas deben ser diferentes.")
        return {'grado': nivel, 'mensaje': mensaje, 'opciones': planes}
    if nivel == 4:
        return {'grado': nivel, 'mensaje': mensaje, 'plan': validar_plan(r.get('plan'), columnas)}
    raise ValueError("No corresponde generar apoyo.")


def plan_desde_seleccion(seleccion):
    """Organiza únicamente las decisiones de preparación elegidas; sin pasos fantasma."""
    pasos = []
    for accion, descripcion in ACCIONES.items():
        variables = [v for v in seleccion['variables']
                     if accion in seleccion.get('tratamientos', {}).get(v, [])]
        if variables:
            pasos.append({'accion': descripcion, 'variables': variables,
                          'justificacion': 'Decisión de preparación elegida en el plan.'})
    if not pasos and seleccion.get('variables'):
        pasos.append({'accion': 'Utilizar las variables seleccionadas para la investigación',
                      'variables': list(seleccion['variables']),
                      'justificacion': 'Variables elegidas por el estudiante para responder su pregunta.'})
    return {'pasos': pasos}


def prescribir_plan(contexto):
    """Resuelve el plan desde el objetivo confirmado, no desde elecciones pendientes."""
    objetivo = contexto['objetivo']
    roles = {v['columna']: v['rol'] for v in contexto['variables']}
    columnas = [c for c in objetivo.get('variables', []) if c in roles]
    vista = objetivo.get('contexto', {}).get('vista', '')
    if vista in ('evolucion', 'ciclicidad', 'variabilidad'):
        temporales = [c for c in roles if roles[c] == 'tiempo']
        componentes = [c for c in ('year', 'month', 'day', 'hour') if c in temporales]
        columnas += componentes or temporales[:1]
    columnas = list(dict.fromkeys(columnas))
    if not columnas:
        raise ValueError('El objetivo confirmado no identifica las variables necesarias.')
    tratamientos = {}
    medidas = [c for c in columnas if roles[c] == 'medida']
    for c in columnas:
        acciones = []
        if contexto['faltantes'].get(c):
            acciones.append('revisar_faltantes')
        if c in contexto['atipicos_iqr']:
            acciones.append('conservar_atipicos')
        if roles[c] == 'medida':
            acciones.append('conservar_unidades')
            if len(medidas) > 1:
                acciones.append('evaluar_escalado')
        elif roles[c] == 'tiempo':
            acciones.append('construir_fecha')
        elif roles[c] == 'categoria':
            acciones.append('revisar_categorias')
        elif roles[c] == 'coordenada':
            acciones.append('revisar_coordenadas')
        tratamientos[c] = acciones
    seleccion = {'variables': columnas, 'tratamientos': tratamientos}
    plan = plan_desde_seleccion(seleccion)
    for paso in plan['pasos']:
        paso['justificacion'] = 'Decisión del sistema para responder: ' + objetivo['pregunta']
    return seleccion, plan


def plan_objetivo_referencia(contexto, recomendacion=None):
    """Construye el plan viable de referencia (LightVA + Goal) para evaluar y guiar al estudiante."""
    objetivo = contexto.get('objetivo') or {}
    pregunta = (objetivo.get('pregunta') or '').lower()
    vista = (objetivo.get('contexto') or {}).get('vista') or ''
    roles = {v['columna']: v['rol'] for v in contexto.get('variables', [])}
    vars_objetivo = [c for c in objetivo.get('variables', []) if c in roles]
    medidas_obj = [c for c in vars_objetivo if roles.get(c) == 'medida']
    cats_obj = [c for c in vars_objetivo if roles.get(c) == 'categoria']

    enfoques = []
    if vista == 'ciclicidad' or re.search(r'c[ií]clic|hora|horario|madrugada|tarde|estacion|temporad', pregunta):
        enfoques.extend(['ciclicidad', 'estacional', 'evolucion'])
    if vista == 'evolucion' or re.search(r'evoluc|tendenc|cambia|var[ií]a.*mes|meses|picos|mitad del periodo|periodo|20\d{2}', pregunta):
        enfoques.extend(['evolucion', 'ciclicidad', 'estacional', 'distribucion'])
    if vista == 'relaciones' or (len(medidas_obj) >= 2 and re.search(r'relaci[oó]n|asociaci[oó]n|correlaci[oó]n|juntas|entre .+ y ', pregunta)):
        enfoques.extend(['dispersion', 'evolucion', 'estacional', 'ciclicidad'])
    if vista == 'comparacion' or (cats_obj and medidas_obj):
        enfoques.extend(['comparacion', 'distribucion'])
    if vista in ('distribucion', 'variabilidad') or re.search(r'distribuci[oó]n|cola|cuartil|mediana|dispersi[oó]n|rango|iqr|concentran|at[ií]pic', pregunta):
        enfoques.extend(['distribucion', 'evolucion', 'ciclicidad'])
    if vista == 'frecuencias' or (cats_obj and not medidas_obj):
        enfoques.extend(['descriptivo', 'comparacion'])
    if not enfoques:
        enfoques = ['evolucion', 'ciclicidad', 'estacional', 'dispersion', 'comparacion', 'distribucion', 'descriptivo']
    enfoques = list(dict.fromkeys(enfoques))

    temporales = {c.lower() for c, r in roles.items() if r == 'tiempo'}
    tiene_fecha_separada = {'year', 'month', 'day'}.issubset(temporales)
    tiene_hora = 'hour' in temporales
    tiene_tiempo = bool(contexto.get('temporal', {}).get('disponible') or temporales)
    es_temporal = vista in ('evolucion', 'ciclicidad', 'variabilidad') or bool(
        re.search(r'mes|hora|a[nñ]o|periodo|temporad|estacion|evoluc|c[ií]clic|tiempo', pregunta)
    )

    # Mejor plan de LightVA según el Goal: gráficos clave (1 o 2) + tareas reales de Datos + Conclusión
    nombres_analisis = {
        'evolucion': ('Evolución temporal', 'Ver tendencias, subidas y picos a lo largo del tiempo'),
        'ciclicidad': ('Ciclos (Mes × Hora)' if tiene_hora else 'Ciclos por año', 'Detectar patrones repetitivos por mes y hora'),
        'estacional': ('Por temporada', 'Comparar estaciones del año'),
        'dispersion': ('Dispersión + correlación', 'Evaluar forma y fuerza de la asociación entre variables'),
        'comparacion': ('Comparar categorías', 'Contrastar medias y medianas entre grupos'),
        'distribucion': ('Distribución e IQR', 'Inspeccionar forma, concentración y sesgo'),
        'descriptivo': ('Resumen descriptivo', 'Caracterizar frecuencias y conteos'),
    }

    graficos_requeridos = []
    menciona_horas = bool(re.search(r'hora|horario|madrugada|tarde|c[ií]clic', pregunta))
    menciona_evol = bool(re.search(r'evoluc|tendenc|cambia.*mes|var[ií]a.*mes|meses|periodo|20\d{2}', pregunta))
    if vista == 'relaciones' or (len(medidas_obj) >= 2 and re.search(r'relaci[oó]n|asociaci[oó]n|correlaci[oó]n|juntas|entre .+ y ', pregunta)):
        graficos_requeridos.append('dispersion')
        if tiene_tiempo:
            graficos_requeridos.append('evolucion')
    elif vista == 'ciclicidad' or menciona_horas:
        graficos_requeridos.append('ciclicidad')
        if tiene_tiempo and menciona_evol:
            graficos_requeridos.append('evolucion')
    elif vista == 'comparacion' or (cats_obj and medidas_obj):
        graficos_requeridos.append('comparacion')
        if re.search(r'dispersi[oó]n|distribuci[oó]n|mediana|rango|iqr', pregunta):
            graficos_requeridos.append('distribucion')
    elif vista == 'variabilidad':
        graficos_requeridos.append('distribucion')
        if tiene_tiempo:
            graficos_requeridos.append('evolucion')
    elif vista == 'distribucion' or re.search(r'distribuci[oó]n|cola|cuartil|concentran', pregunta):
        graficos_requeridos.append('distribucion')
    elif vista == 'evolucion' or es_temporal:
        graficos_requeridos.append('evolucion')
        if len(medidas_obj) >= 2:
            graficos_requeridos.append('dispersion')
    elif cats_obj:
        graficos_requeridos.append('descriptivo')
    else:
        graficos_requeridos.append('distribucion')
    graficos_requeridos = list(dict.fromkeys(graficos_requeridos))

    faltantes_obj = {c: contexto.get('faltantes', {}).get(c, 0) for c in vars_objetivo if contexto.get('faltantes', {}).get(c, 0) > 0}
    atipicos_obj = {c: contexto.get('atipicos_iqr', {}).get(c, {}).get('cantidad', 0) for c in vars_objetivo if c in contexto.get('atipicos_iqr', {})}
    cols_fecha = [c for c in ('year', 'month', 'day', 'hour') if c in roles]

    tareas_objetivo = []
    for g_id in graficos_requeridos:
        titulo_g, det_g = nombres_analisis.get(g_id, (g_id, 'Gráfico requerido para el Goal'))
        tareas_objetivo.append({
            'id': f'analisis_{g_id}',
            'categoria': 'Analisis',
            'clave': g_id,
            'esperado': g_id,
            'titulo': f'Gráfico: {titulo_g}',
            'detalle': det_g,
            'variables': vars_objetivo,
        })
    if faltantes_obj:
        total_f = sum(faltantes_obj.values())
        pct_f = (total_f / max(1, contexto.get('filas', 1) * len(faltantes_obj))) * 100
        usar_completos = (not es_temporal) and pct_f < 3.0
        esperado_f = 'excluir_faltantes' if usar_completos else 'revisar_faltantes'
        titulo_f = (
            f'Faltantes: Usar solo completos ({total_f:,})'
            if usar_completos else
            f'Faltantes: Revisar patrón e imputar ({total_f:,})'
        )
        tareas_objetivo.append({
            'id': 'datos_faltantes',
            'categoria': 'Datos',
            'clave': 'faltantes',
            'esperado': esperado_f,
            'titulo': titulo_f,
            'detalle': 'Evita rellenar con 0, ignorar vacíos o romper la serie temporal borrando filas',
            'variables': list(faltantes_obj.keys()),
        })
    if atipicos_obj:
        total_a = sum(atipicos_obj.values())
        tareas_objetivo.append({
            'id': 'datos_atipicos',
            'categoria': 'Datos',
            'clave': 'atipicos',
            'esperado': 'revisar_atipicos',
            'titulo': f'Atípicos: Revisar vecinos ({total_a:,} IQR)',
            'detalle': 'Inspecciona continuidad real antes de modificar; no borres ni promedies ciegamente',
            'variables': list(atipicos_obj.keys()),
        })
    if len(medidas_obj) >= 2:
        rangos = [contexto.get('escalas', {}).get(c, {}).get('rango', 0) for c in medidas_obj]
        rangos = [r for r in rangos if isinstance(r, (int, float)) and r > 0]
        ratio = (max(rangos) / min(rangos)) if len(rangos) >= 2 else 1.0
        esperado_e = 'evaluar_escalado' if ratio >= 10 else 'conservar_unidades'
        titulo_e = (
            'Escalas: Evaluar escala 0–1' + (' + unir fecha' if tiene_fecha_separada else '')
            if ratio >= 10 else
            'Escalas: Conservar unidades' + (' + unir fecha' if tiene_fecha_separada else '')
        )
        tareas_objetivo.append({
            'id': 'datos_escalas',
            'categoria': 'Datos',
            'clave': 'escalas',
            'esperado': esperado_e,
            'titulo': titulo_e,
            'detalle': 'Mantiene interpretabilidad sin normalizar fechas ni columnas de contexto',
            'variables': medidas_obj + (cols_fecha if tiene_fecha_separada else []),
        })
    elif es_temporal and tiene_fecha_separada:
        tareas_objetivo.append({
            'id': 'datos_fecha',
            'categoria': 'Datos',
            'clave': 'fecha',
            'esperado': 'construir_datetime',
            'titulo': 'Fecha: Unir fecha (datetime)',
            'detalle': 'Construye un eje temporal continuo manteniendo las unidades originales',
            'variables': cols_fecha,
        })

    try:
        _, plan_base = prescribir_plan(contexto)
    except ValueError:
        plan_base = {'pasos': []}

    return {
        'objetivo': objetivo.get('pregunta', ''),
        'vista_objetivo': vista,
        'variables_objetivo': vars_objetivo,
        'enfoques_validos': enfoques,
        'graficos_requeridos': graficos_requeridos,
        'requiere_fecha': bool(es_temporal and tiene_fecha_separada),
        'faltantes_objetivo': faltantes_obj,
        'atipicos_objetivo': atipicos_obj,
        'tareas_objetivo': tareas_objetivo,
        'pasos_referencia': plan_base.get('pasos', []),
        'fases_lightva': copy.deepcopy(recomendacion) if recomendacion else None,
    }


def aplicar_guardas_plan_fase2(resultado, propuesta, contexto, borrador, plan_ref):
    """Guardas deterministas: garantiza que el plan sea viable y realmente apoye a lograr el Goal."""
    borrador = borrador or {}
    decisiones = borrador.get('decisiones') or {}
    analisis_sel = borrador.get('analisis') or []
    analisis_ids = [a.get('id') for a in analisis_sel if isinstance(a, dict) and a.get('id')]
    if not analisis_ids and isinstance(decisiones.get('analisis'), list):
        analisis_ids = list(decisiones['analisis'])
    texto_low = (propuesta or '').lower()
    criterios = resultado['criterios']
    problemas = []

    def penalizar(criterio, puntos, explicacion):
        actual = criterios[criterio]['puntuacion']
        if actual is None or actual > puntos:
            criterios[criterio]['puntuacion'] = puntos
            criterios[criterio]['explicacion'] = explicacion

    # 1. Trampas metodológicas: nunca son viables para ningún Goal
    if 'causal' in analisis_ids or 'demostrar causalidad directa' in texto_low:
        penalizar('coherencia', 0, 'Estos datos son observacionales y no permiten demostrar causalidad directa.')
        penalizar('estrategia', 0, 'El enfoque causal no es viable con un dataset observacional.')
        problemas.append('Quita «Demostrar causalidad»: estos datos son observacionales y solo permiten describir patrones o asociaciones.')

    if decisiones.get('faltantes') == 'trampa_cero' or 'rellenar automáticamente todos los vacíos con 0' in texto_low:
        penalizar('calidad', 0, 'Rellenar vacíos con 0 inventa mediciones falsas y sesga los resultados.')
        problemas.append('Evita rellenar vacíos con 0: distorsiona promedios y crea valores falsos.')

    if decisiones.get('faltantes') == 'trampa_eliminar_col' or 'eliminar por completo cualquier columna que tenga algún vacío' in texto_low:
        penalizar('calidad', 0, 'Eliminar columnas completas con vacíos descarta variables clave del Goal.')
        problemas.append('No elimines columnas completas por tener vacíos: perderías variables clave de tu pregunta.')

    if decisiones.get('faltantes') == 'trampa_ignorar_falt':
        penalizar('calidad', 0, 'Ignorar los faltantes sin revisarlos oculta sesgos o periodos sin cobertura.')
        problemas.append('No ignores los valores vacíos sin revisarlos: verifica primero si afectan periodos clave.')

    if decisiones.get('faltantes') == 'trampa_borrar_filas_temp':
        penalizar('calidad', 1, 'Borrar filas en una serie temporal rompe la continuidad de fechas y periodos.')
        problemas.append('En un análisis temporal no conviene borrar filas con vacíos sin revisar antes su patrón.')

    if decisiones.get('atipicos') == 'trampa_borrar' or 'eliminar automáticamente todo valor fuera del límite iqr' in texto_low:
        penalizar('calidad', 0, 'Eliminar extremos sin revisarlos puede borrar episodios reales del fenómeno.')
        problemas.append('No borres todos los valores extremos automáticamente: podrían ser episodios reales importantes para tu pregunta.')

    if decisiones.get('atipicos') == 'trampa_media_atip':
        penalizar('calidad', 0, 'Reemplazar todos los extremos por la media aplasta picos reales y distorsiona la dispersión.')
        problemas.append('No reemplaces los extremos por la media sin inspeccionarlos: borrarías los picos reales del fenómeno.')

    if decisiones.get('atipicos') in ('trampa_ignorar_atip', 'trampa_ignorar_cat', 'trampa_borrar_cat'):
        penalizar('calidad', 0, 'Ignorar extremos o borrar categorías sin revisar puede dejar errores de medición sin detectar.')
        problemas.append('Revisa los valores extremos o categorías raras antes de descartarlos o ignorarlos.')

    if decisiones.get('atipicos') == 'trampa_iqr_cat' or 'aplicar filtro numérico 1,5 × iqr sobre las categorías' in texto_low:
        penalizar('calidad', 0, 'El criterio IQR solo aplica a medidas numéricas, no a categorías.')
        problemas.append('El filtro IQR no aplica a categorías; revisa frecuencias y etiquetas raras.')

    if decisiones.get('escalas') in ('trampa_escalar', 'trampa_codificar', 'trampa_solo_anio', 'trampa_sin_fecha') or any(
        frase in texto_low for frase in (
            'normalizar todas las columnas (incluyendo fechas)',
            'normalizar obligatoriamente todas las columnas entre 0 y 1',
            'tratar las columnas de fecha (year, month, day) como medidas',
            'convertir las categorías a números (1, 2, 3…)',
        )
    ):
        penalizar('transformaciones', 0, 'Esa decisión de escala o fecha distorsiona el calendario o las magnitudes reales.')
        problemas.append('Revisa el bloque Fecha/Escalas: no normalices fechas ni descartes mes/hora cuando tu pregunta es temporal.')

    # 2. Alineación real con el Goal (cuando llega la selección estructurada del tablero F2)
    vars_sel = set(borrador.get('variables') or [])
    vars_obj = [v for v in (plan_ref or {}).get('variables_objetivo', [])]
    if vars_sel and vars_obj:
        faltan_vars = [v for v in vars_obj if v not in vars_sel]
        if faltan_vars:
            penalizar('coherencia', 1, f'Faltan variables clave de tu pregunta confirmada: {", ".join(faltan_vars)}.')
            problemas.append(f'Incluye las variables de tu pregunta ({", ".join(faltan_vars)}) en el plan.')

    enfoques_validos = set((plan_ref or {}).get('enfoques_validos') or [])
    graficos_req = list((plan_ref or {}).get('graficos_requeridos') or [])
    analisis_no_trampa = [a for a in analisis_ids if a != 'causal']
    if analisis_no_trampa and enfoques_validos and not enfoques_validos.intersection(analisis_no_trampa):
        penalizar('coherencia', 1, 'El análisis seleccionado no responde directamente a la pregunta confirmada.')
        penalizar('estrategia', 1, 'El enfoque elegido no coincide con el tipo de patrón que pide tu Goal.')
        problemas.append('El gráfico o análisis elegido no responde directamente a tu pregunta; revisa qué enfoque permite contestarla.')
    elif analisis_no_trampa and len(graficos_req) >= 2:
        etiquetas_g = {
            'evolucion': 'Evolución temporal', 'ciclicidad': 'Ciclos (Mes × Hora)',
            'estacional': 'Por temporada', 'dispersion': 'Dispersión + correlación',
            'comparacion': 'Comparar categorías', 'distribucion': 'Distribución e IQR',
            'descriptivo': 'Resumen descriptivo',
        }
        primario = graficos_req[0]
        validos_elegidos = [a for a in analisis_no_trampa if a in enfoques_validos]
        if primario not in analisis_no_trampa:
            penalizar('estrategia', 1, f'Tu plan necesita incluir el gráfico principal del Goal: {etiquetas_g.get(primario, primario)}.')
            problemas.append(f'Incluye {etiquetas_g.get(primario, primario)} como gráfico principal para responder tu pregunta.')
        elif len(validos_elegidos) < 2:
            sugerido = next((g for g in graficos_req[1:] if g not in analisis_no_trampa), graficos_req[1])
            penalizar('estrategia', 1, f'Para responder bien el Goal combina al menos 2 gráficos (ej. añade {etiquetas_g.get(sugerido, sugerido)}).')
            problemas.append(f'Tu plan necesita combinar 2 gráficos para cumplir bien el Goal: añade {etiquetas_g.get(sugerido, sugerido)}.')

    if problemas:
        resultado['completa'] = False
        resultado['plan'] = None
        resultado['feedback'] = ' '.join(problemas[:2])
    return resultado


def estado_http_proveedor(error):
    return getattr(error, 'status_code', None) or getattr(getattr(error, 'response', None), 'status_code', None)


def codigo_respuesta_proveedor(error):
    respuesta = getattr(error, 'response', None)
    if respuesta is None:
        return None
    try:
        detalle = respuesta.json().get('error', {})
        codigo = detalle.get('code') or detalle.get('type')
    except (ValueError, AttributeError):
        return None
    if isinstance(codigo, str) and re.fullmatch(r'[a-z][a-z0-9_]{0,59}', codigo):
        return codigo
    return None


def error_evaluacion(error, operacion='evaluación'):
    """Mensajes útiles sin mostrar credenciales ni respuestas crudas del proveedor."""
    status = estado_http_proveedor(error)
    nombre = type(error).__name__
    if status == 429:
        return 'proveedor_limite', 'El servicio de IA alcanzó su límite de uso. Tu selección está guardada; vuelve a intentarlo cuando se restablezca la cuota.'
    if status in (401, 403):
        return 'proveedor_acceso', 'El servicio de IA rechazó las credenciales o el acceso al modelo. Revisa la configuración del proveedor.'
    if nombre in ('APITimeoutError', 'TimeoutError', 'Timeout', 'ReadTimeout', 'ConnectTimeout'):
        return 'proveedor_tiempo', 'El servicio de IA tardó demasiado en responder. Tu selección está guardada; puedes reintentar.'
    if nombre in ('APIConnectionError', 'ConnectionError'):
        return 'proveedor_conexion', 'No se pudo conectar con el servicio de IA. Comprueba la conexión y reintenta.'
    if status in (400, 413, 422):
        return 'proveedor_solicitud', 'El servicio de IA rechazó la solicitud o su tamaño. Tu selección está guardada.'
    if isinstance(error, (ValueError, TypeError, KeyError)):
        return 'evaluacion_formato', f'La IA devolvió una {operacion} incompleta o con formato incorrecto. Puedes reintentar.'
    return 'proveedor_error', f'No se pudo completar la {operacion} con el servicio de IA. Puedes reintentar.'


def diagnosticar(explorador, objetivo):
    """Solo calcula resúmenes sobre la copia de datos de fase 1; no transforma."""
    df = explorador.df
    nulos = {str(c): int(n) for c, n in df.isna().sum().items() if n > 0}
    atipicos, escalas = {}, {}
    for col in explorador.numericas:
        s = explorador.numerica(col).dropna()
        if s.empty:
            continue
        q1, q3 = s.quantile([.25, .75])
        iqr = q3 - q1
        n = int(((s < q1 - 1.5 * iqr) | (s > q3 + 1.5 * iqr)).sum())
        if n:
            atipicos[col] = {'cantidad': n, 'limite_inferior': float(q1 - 1.5 * iqr),
                            'limite_superior': float(q3 + 1.5 * iqr)}
        escalas[col] = {'min': float(s.min()), 'max': float(s.max()),
                        'rango': float(s.max() - s.min())}
    return {'version_dataset': explorador.perfil['version'], 'filas': len(df),
            'objetivo': copy.deepcopy(objetivo),
            'variables': copy.deepcopy(explorador.perfil['variables']),
            'faltantes': nulos, 'atipicos_iqr': atipicos, 'escalas': escalas,
            'temporal': copy.deepcopy(explorador.perfil['temporal']),
            'espacial': copy.deepcopy(explorador.perfil['espacial']),
            'advertencias': ['Un valor atípico detectado no es necesariamente un error.',
                'Escalar depende del método y objetivo, no solo de los rangos.',
                'Las decisiones del plan no ejecutan cambios sobre los datos.']}


def plan_principal_local(contexto):
    objetivo = contexto['objetivo']
    disponibles = {v['columna'] for v in contexto['variables']}
    variables = [v for v in objetivo.get('variables', []) if v in disponibles]
    if not variables:
        raise ValueError('Confirma una pregunta que identifique las variables del análisis.')
    nombres = ', '.join(variables)
    tareas = (
        (3, 'Datos', f'Revisar cobertura y calidad de {nombres}',
         'Identificar faltantes y observaciones que requieran revisión antes de preparar el conjunto de datos.'),
        (4, 'Análisis', f'Explorar {nombres} para responder la pregunta',
         'Elegir una visualización y una comparación acordes con la pregunta y las variables disponibles.'),
        (5, 'Conclusiones', 'Redactar una respuesta respaldada por el análisis',
         'Vincular la conclusión con la evidencia e indicar los límites de los datos y del método.'),
    )
    return [dict(numero=n, nombre=nombre, tareas=[
        dict(id=f'F{n}T1', accion=accion, justificacion=motivo, variables=variables, subtareas=[])
    ]) for n, nombre, accion, motivo in tareas]


def registrar_fase2(app, evaluar, generar, recomendar=None):
    from registro import sesiones_fase
    sesiones, lock = sesiones_fase(2), threading.RLock()
    app.extensions['fase2'] = {'sesiones': sesiones, 'lock': lock}

    def recuperar():
        token = request.headers.get('X-SiGAD-Phase2', '')
        s = sesiones.get(token)
        if s is None:
            raise KeyError('Sesión no encontrada.')
        sesiones.move_to_end(token)
        s['ultima_actividad'] = time.monotonic()
        return s

    def estado(s):
        return copy.deepcopy({'sesion': s['token'], 'origen_fase1': s['origen'],
            'tarea': s['tarea'], 'revision': s['revision'], 'completada': s['completada'],
            'contexto': s['contexto'], 'motor': s['motor'].resumen(),
            'resultado': s.get('resultado'), 'apoyo': s.get('apoyo'), 'plan': s.get('plan'),
            'lightva': recomendar is not None, 'recomendacion': s.get('recomendacion'),
            'origen_recomendacion': s.get('origen_recomendacion'),
            'plan_referencia': plan_objetivo_referencia(s['contexto'], s.get('recomendacion')),
            'borrador': s.get('borrador', {'variables': [], 'tratamientos': {}})})

    def entrada(s):
        return copy.deepcopy({'tarea': {'id': s['tarea'], 'fase': 'Plan',
                'consigna': 'Propón un plan viable de análisis y preparación que permita lograr la pregunta confirmada.'},
            'rubrica': {'version': 'fase2-v1', 'criterios': RUBRICA,
                       'escala': {'0': 'ausente o incorrecto', '1': 'parcial', '2': 'adecuado'}},
            'contexto_verificable': s['contexto'],
            'plan_referencia_lightva': plan_objetivo_referencia(s['contexto'], s.get('recomendacion')),
            'seleccion_usuario': s.get('borrador'),
            'grado_seleccionado': s['motor'].nivel,
            'dominio': s['motor'].resumen()['habilidades'],
            'ayuda_recibida': {'grado': s['motor'].nivel, 'autonoma': s['motor'].nivel == 1,
                              'contenido': s.get('apoyo'), 'historial': s['ayudas'][-5:]},
            'historial': s['evaluaciones'][-5:], 'respuesta_usuario': s.get('ultima_respuesta'),
            'evaluacion_actual': s.get('resultado'),
            'restricciones': ['No modificar datos, dominio ni grado de ayuda.',
                              'Respetar objetivo, cobertura y columnas verificadas.']})

    def comprobar_revision(s, datos):
        return s['ocupada'] or type(datos.get('revision')) is not int or datos['revision'] != s['revision']

    @app.post('/api/fase2/sesion')
    def sesion_f2():
        # El objetivo proviene del servidor; no se acepta un objetivo inventado por el cliente.
        fase1 = app.extensions.get('fase1')
        if not fase1:
            return jsonify(error='La fase 1 no está configurada.'), 503
        origen = request.headers.get('X-SiGAD-Session', '')
        with fase1['lock']:
            anterior = fase1['sesiones'].get(origen)
            if not anterior:
                return jsonify(error='Inicia o recupera tu sesión de fase 1.'), 404
            if not anterior['completada'] or not anterior.get('objetivo'):
                return jsonify(error='Primero confirma una pregunta en la fase 1.'), 409
            objetivo = copy.deepcopy(anterior['objetivo'])
            tarea_origen = anterior['tarea']
            rev_origen = anterior.get('revision', 0)
            goal_ver = anterior.get('goal_version', 1)
            modo_req = (
                request.headers.get('X-SiGAD-Mode')
                or anterior.get('modo_sesion')
                or 'entrenamiento'
            )
            participante = (
                request.headers.get('X-SiGAD-Participant')
                or anterior.get('participant_id')
                or 'anon'
            )
        with lock:
            ahora = time.monotonic()
            for token in list(sesiones):
                if ahora - sesiones[token]['ultima_actividad'] > 24 * 3600:
                    del sesiones[token]
            for s in sesiones.values():
                if (s['origen'] == origen and s['tarea_origen'] == tarea_origen
                        and s.get('revision_origen') == rev_origen
                        and s.get('modo_sesion') == modo_req):
                    return jsonify(estado(s))
            token = str(uuid.uuid4())
            motor = MotorFase2(**app.config.get('FASE2_BKT', {}))
            if modo_req in ('evaluacion_independiente', 'control'):
                motor.modo = 'evaluacion_independiente'
            s = {'token': token, 'origen': origen, 'tarea_origen': tarea_origen,
                 'revision_origen': rev_origen, 'goal_version': goal_ver,
                 'modo_sesion': modo_req, 'participant_id': participante,
                 'tarea': str(uuid.uuid4()), 'revision': 0, 'completada': False,
                 'contexto': diagnosticar(fase1['explorador'], objetivo),
                 'motor': motor,
                 'ocupada': False, 'ultima_actividad': ahora, 'respuestas': {},
                 'eventos': [], 'evaluaciones': [], 'ayudas': [],
                 'borrador': {'variables': [], 'tratamientos': {}}}
            sesiones[token] = s
            if len(sesiones) > 500:
                sesiones.popitem(last=False)
            return jsonify(estado(s))

    @app.get('/api/fase2/estado')
    def estado_f2():
        with lock:
            try:
                return jsonify(estado(recuperar()))
            except KeyError:
                return jsonify(error='Sesión de fase 2 no encontrada.'), 404

    @app.post('/api/fase2/recomendar')
    def recomendar_f2():
        if recomendar is None:
            return jsonify(error='LightVA no está configurado.'), 503
        datos = request.get_json(silent=True)
        with lock:
            try:
                s = recuperar()
            except KeyError:
                return jsonify(error='Sesión de fase 2 no encontrada.'), 404
            if not isinstance(datos, dict) or comprobar_revision(s, datos) or s['completada']:
                return jsonify(error='Actualiza la sesión antes de generar el plan.'), 409
            local = datos.get('local') is True
            forzar = datos.get('forzar') is True
            if s.get('recomendacion') and not (forzar and not local and s.get('origen_recomendacion') == 'local'):
                return jsonify(estado(s))
            contexto = copy.deepcopy(s['contexto'])
            s['ocupada'] = True
        try:
            fases = plan_principal_local(contexto) if local else recomendar(contexto)
            with lock:
                s['recomendacion'] = fases
                s['origen_recomendacion'] = 'local' if local else 'lightva'
                s['revision'] += 1
                return jsonify(estado(s))
        except Exception as error:
            if local and isinstance(error, ValueError):
                return jsonify(error=str(error)), 400
            codigo, mensaje = error_evaluacion(error, 'recomendación')
            status = estado_http_proveedor(error)
            motivo = codigo_respuesta_proveedor(error)
            app.logger.warning('LightVA fase 2: codigo=%s tipo=%s status=%s groq=%s',
                               codigo, type(error).__name__, status, motivo)
            if status is not None:
                referencia = f'HTTP {status}' + (f', {motivo}' if motivo else '')
                mensaje = f'{mensaje} ({referencia})'
            return jsonify(error=mensaje, codigo=codigo), 502
        finally:
            with lock:
                s['ocupada'] = False

    @app.post('/api/fase2/confirmar-tareas')
    def confirmar_tareas_f2():
        datos = request.get_json(silent=True)
        with lock:
            try:
                s = recuperar()
            except KeyError:
                return jsonify(error='Sesión de fase 2 no encontrada.'), 404
            if not isinstance(datos, dict) or comprobar_revision(s, datos) or s['completada'] or not s.get('recomendacion'):
                return jsonify(error='Genera o recupera el plan antes de confirmarlo.'), 409
            ids = datos.get('tareas')
            if not isinstance(ids, list) or any(not isinstance(id_, str) for id_ in ids):
                return jsonify(error='Selecciona tareas válidas.'), 400
            fases = [{**fase, 'tareas': [t for t in fase['tareas'] if t['id'] in ids]}
                     for fase in s['recomendacion']]
            if any(not fase['tareas'] for fase in fases) or set(ids) != {
                t['id'] for fase in fases for t in fase['tareas']
            }:
                return jsonify(error='Selecciona al menos una tarea de cada fase.'), 400
            pasos = fases[0]['tareas']
            variables = {c for t in pasos for c in t['variables']}
            if not set(s['contexto']['objetivo'].get('variables', [])).issubset(variables):
                return jsonify(error='Las tareas de Datos deben cubrir las variables de tu pregunta.'), 400
            ref = plan_objetivo_referencia(s['contexto'])
            analisis_plan = [
                {'id': t['clave'], 'titulo': t['titulo'].replace('Gráfico: ', '')}
                for t in ref.get('tareas_objetivo', []) if t.get('categoria') == 'Analisis'
            ]
            s['plan'] = {'origen': s['origen_recomendacion'],
                         'contenido': {'fases': fases, 'pasos': pasos, 'analisis': analisis_plan},
                         'objetivo': s['contexto']['objetivo'],
                         'version_dataset': s['contexto']['version_dataset'],
                         'ejecutado': False}
            s['completada'] = True
            if s['motor'].nivel == 4:
                s['motor'].exposicion_prescripcion = True
                for k in HABILIDADES:
                    s['motor'].prescripcion_por_oportunidad.add((s['tarea'], k))
            s['revision'] += 1
            return jsonify(estado(s))

    @app.get('/api/fase2/muestra')
    def muestra_f2():
        with lock:
            try:
                s = recuperar()
            except KeyError:
                return jsonify(error='Sesión de fase 2 no encontrada.'), 404
        df = app.extensions['fase1']['explorador'].df
        # Esta muestra es solo para la interfaz; no se añade al contexto del LLM.
        muestra = json.loads(df.head(5).to_json(orient='split', date_format='iso'))
        ejemplos = {}
        for col in df.columns:
            valores = json.loads(df[col].dropna().head(30).to_json(orient='values', date_format='iso'))
            ejemplos[str(col)] = list(dict.fromkeys(v for v in valores if v is not None))[:3]
        return jsonify(columnas=[str(c) for c in df.columns], filas=muestra['data'],
                       ejemplos=ejemplos, total_filas=len(df), calidad_visual=True,
                       acciones={v['columna']: [{'id': a, 'texto': ACCIONES[a]}
                                 for a in acciones_disponibles(v, s['contexto'])]
                                 for v in s['contexto']['variables']})

    @app.get('/api/fase2/calidad')
    def calidad_f2():
        with lock:
            try:
                recuperar()
            except KeyError:
                return jsonify(error='Sesión de fase 2 no encontrada.'), 404
        try:
            explorador = app.extensions['fase1']['explorador']
            variable = request.args.get('variable', '')
            if request.args.get('fila') is not None:
                return jsonify(detalle_calidad(explorador, variable, int(request.args['fila'])))
            return jsonify(resumen_calidad(explorador, variable))
        except (ValueError, TypeError):
            return jsonify(error='Selecciona una variable y una observación válidas.'), 400

    @app.get('/api/fase2/panorama')
    def panorama_f2():
        with lock:
            try:
                s = recuperar()
            except KeyError:
                return jsonify(error='Sesión de fase 2 no encontrada.'), 404
            objetivo_vars = list(s['contexto']['objetivo'].get('variables', []))
            contexto_vars = [v['columna'] for v in s['contexto']['variables']]
            escalas = copy.deepcopy(s['contexto']['escalas'])
            temporal = copy.deepcopy(s['contexto']['temporal'])
            espacial = copy.deepcopy(s['contexto']['espacial'])
        solicitadas = [v for v in request.args.getlist('variables') if v in contexto_vars]
        if not solicitadas:
            solicitadas = [v for v in objetivo_vars if v in contexto_vars]
        if not solicitadas:
            solicitadas = contexto_vars[:2]
        try:
            explorador = app.extensions['fase1']['explorador']
            return jsonify(
                variables=solicitadas,
                cobertura_conjunta=resumen_cobertura_conjunta(explorador, solicitadas),
                vista_analisis=vista_previa_analisis(explorador, solicitadas),
                escalas={v: escalas[v] for v in solicitadas if v in escalas},
                temporal=temporal,
                espacial=espacial,
            )
        except (ValueError, TypeError):
            return jsonify(error='No se pudo calcular el panorama de las variables seleccionadas.'), 400

    @app.post('/api/fase2/borrador')
    def borrador_f2():
        datos = request.get_json(silent=True)
        if not isinstance(datos, dict):
            return jsonify(error='Solicitud inválida.'), 400
        with lock:
            try:
                s = recuperar()
            except KeyError:
                return jsonify(error='Sesión de fase 2 no encontrada.'), 404
            if comprobar_revision(s, datos) or s['completada']:
                return jsonify(error='La sesión cambió o el plan ya fue confirmado.'), 409
            variables, tratamientos = datos.get('variables'), datos.get('tratamientos', {})
            disponibles = {v['columna']: acciones_disponibles(v, s['contexto'])
                           for v in s['contexto']['variables']}
            if (not isinstance(variables, list) or
                    any(not isinstance(v, str) or v not in disponibles for v in variables)
                    or not isinstance(tratamientos, dict)):
                return jsonify(error='Selecciona columnas existentes.'), 400
            if any(v not in variables or not isinstance(acciones, list) or
                   any(not isinstance(a, str) or a not in disponibles[v] for a in acciones)
                   for v, acciones in tratamientos.items()):
                return jsonify(error='La preparación no corresponde a las variables seleccionadas.'), 400
            # No aceptar tratamientos mutuamente excluyentes como una decisión final.
            if any({'imputar', 'excluir_faltantes'}.issubset(a) or
                   {'conservar_unidades', 'evaluar_escalado'}.issubset(a)
                   for a in tratamientos.values()):
                return jsonify(error='Elige una alternativa de tratamiento por decisión.'), 400
            analisis_plan = datos.get('analisis')
            analisis_limpio = []
            if isinstance(analisis_plan, list):
                for item in analisis_plan[:6]:
                    if isinstance(item, dict) and isinstance(item.get('id'), str) and isinstance(item.get('titulo'), str):
                        analisis_limpio.append({'id': item['id'][:40], 'titulo': item['titulo'][:200]})
            decisiones_raw = datos.get('decisiones')
            decisiones_limpias = {}
            if isinstance(decisiones_raw, dict):
                for clave in ('faltantes', 'atipicos', 'escalas'):
                    val = decisiones_raw.get(clave)
                    if isinstance(val, str) and val.strip():
                        decisiones_limpias[clave] = val.strip()[:60]
                if isinstance(decisiones_raw.get('analisis'), list):
                    decisiones_limpias['analisis'] = [
                        str(x).strip()[:40] for x in decisiones_raw['analisis'][:6] if isinstance(x, str) and x.strip()
                    ]
            s['borrador'] = {'variables': list(dict.fromkeys(variables)),
                'tratamientos': {v: list(dict.fromkeys(a)) for v, a in tratamientos.items()},
                'analisis': analisis_limpio,
                'decisiones': decisiones_limpias}
            s.pop('resultado', None)
            s['eventos'].append({'tipo': 'seleccion_variables', 'grado': s['motor'].nivel,
                                 'borrador': copy.deepcopy(s['borrador'])})
            s['revision'] += 1
            return jsonify(estado(s))

    @app.post('/api/fase2/evaluar')
    def evaluar_f2():
        datos = request.get_json(silent=True)
        if not isinstance(datos, dict):
            return jsonify(error='Solicitud inválida.'), 400
        try:
            propuesta = texto(datos.get('propuesta'))
            intento = texto(datos.get('intento'), 100)
        except ValueError:
            return jsonify(error='Escribe tu plan (máximo 4000 caracteres) e identifica el intento.'), 400
        huella = hashlib.sha256(propuesta.encode()).hexdigest()
        with lock:
            try:
                s = recuperar()
            except KeyError:
                return jsonify(error='Sesión de fase 2 no encontrada.'), 404
            anterior = s['respuestas'].get(intento)
            if anterior:
                if anterior['huella'] != huella:
                    return jsonify(error='Ese intento corresponde a otra respuesta.'), 409
                return jsonify(anterior['estado'])
            if comprobar_revision(s, datos) or s['completada']:
                return jsonify(error='La sesión cambió o el plan ya fue confirmado.'), 409
            contexto = entrada(s)
            contexto['respuesta_usuario'] = propuesta
            s['ocupada'] = True
        try:
            respuesta_modelo = objeto(evaluar(propuesta, contexto))
            elegidas = contexto.get('seleccion_usuario', {}).get('variables', [])
            if elegidas:
                # La rúbrica y el plan son responsabilidades distintas: un plan
                # mal redactado por el LLM no invalida sus criterios de evaluación.
                respuesta_modelo['plan'] = plan_desde_seleccion(contexto['seleccion_usuario'])
            resultado = validar_evaluacion(respuesta_modelo,
                [v['columna'] for v in s['contexto']['variables']])
            resultado = aplicar_guardas_plan_fase2(
                resultado, propuesta, s['contexto'], s.get('borrador'),
                contexto.get('plan_referencia_lightva'),
            )
            if resultado['completa'] and elegidas:
                for paso in resultado['plan']['pasos']:
                    if not set(paso['variables']).issubset(elegidas):
                        raise ValueError('El plan añade columnas no elegidas por el estudiante.')
        except Exception as error:
            codigo, mensaje = error_evaluacion(error)
            app.logger.warning('Evaluación fase 2: codigo=%s tipo=%s status=%s',
                               codigo, type(error).__name__, getattr(error, 'status_code', None))
            with lock:
                s['ocupada'] = False
            return jsonify(error=mensaje, codigo=codigo, reintentable=True), 502
        with lock:
            antes = s['motor'].resumen()
            completada, grado = s['motor'].registrar(
                s['tarea'], intento,
                {k: v['puntuacion'] for k, v in resultado['criterios'].items()},
                oportunidad=s['tarea'],
                es_tarea_principal=datos.get('es_tarea_principal', True) is not False,
            )
            reg = app.extensions.get('trazas')
            if reg is not None:
                reg.registrar_evaluacion_motor(
                    participant_id=s.get('participant_id', 'anon'),
                    session_id=s['token'],
                    phase='F2',
                    goal_id=s.get('tarea_origen', ''),
                    goal_version=s.get('goal_version', 1),
                    task_id=s['tarea'],
                    opportunity_id=s['tarea'],
                    attempt_id=intento,
                    ids_habilidades=IDS_HABILIDADES,
                    motor=s['motor'],
                    assistance_received=grado,
                    mode=s.get('modo_sesion', 'entrenamiento'),
                )
            s['ocupada'] = False
            s['completada'], s['resultado'] = completada, resultado
            s['ultima_respuesta'] = propuesta
            s.pop('apoyo', None)
            observacion = {'respuesta': propuesta, 'evaluacion': resultado, 'grado': grado}
            s['evaluaciones'].append(copy.deepcopy(observacion))
            s['eventos'].append({'tipo': 'evaluacion', 'intento': intento, 'entrada': contexto,
                                'antes': antes, 'despues': s['motor'].resumen(), **observacion})
            if completada:
                contenido_plan = copy.deepcopy(resultado['plan'])
                if s.get('borrador', {}).get('analisis'):
                    contenido_plan['analisis'] = copy.deepcopy(s['borrador']['analisis'])
                s['plan'] = {'origen': 'usuario', 'contenido': contenido_plan,
                             'propuesta_original': propuesta, 'objetivo': s['contexto']['objetivo'],
                             'version_dataset': s['contexto']['version_dataset'], 'ejecutado': False}
            s['revision'] += 1
            respuesta = estado(s)
            s['respuestas'][intento] = {'huella': huella, 'estado': respuesta}
            return jsonify(respuesta)

    @app.post('/api/fase2/accion')
    def accion_f2():
        datos = request.get_json(silent=True)
        if not isinstance(datos, dict):
            return jsonify(error='Solicitud inválida.'), 400
        with lock:
            try:
                s = recuperar()
            except KeyError:
                return jsonify(error='Sesión de fase 2 no encontrada.'), 404
            if comprobar_revision(s, datos) or s['completada']:
                return jsonify(error='La sesión cambió o el plan ya fue confirmado.'), 409
            accion = datos.get('accion')
            anterior = s['motor'].nivel
            if accion == 'ayuda':
                s['motor'].ayuda(oportunidad=s['tarea'])
            elif accion == 'prescribir':
                s['motor'].prescribir(oportunidad=s['tarea'])
            elif accion == 'timeout':
                if not s['motor'].registrar_timeout(s['tarea']):
                    return jsonify(estado(s))
            else:
                return jsonify(error='Acción no disponible.'), 400
            evento = {'tipo': accion, 'grado': s['motor'].nivel}
            s['ayudas'].append(evento)
            s['eventos'].append(evento)
            s.pop('apoyo', None)
            reg = app.extensions.get('trazas')
            if reg is not None:
                reg.registrar(
                    participant_id=s.get('participant_id', 'anon'),
                    session_id=s['token'],
                    phase='F2',
                    goal_id=s.get('tarea_origen', ''),
                    goal_version=s.get('goal_version', 1),
                    task_id=s['tarea'],
                    opportunity_id=s['tarea'],
                    event_type=accion,
                    assistance_received=anterior,
                    assistance_next=s['motor'].nivel,
                    rule_applied=s['motor'].decision.get('regla', ''),
                    mode=s.get('modo_sesion', 'entrenamiento'),
                )
            s['revision'] += 1
            if not (datos.get('incluir_apoyo') is True and accion == 'ayuda'
                    and s['modo_sesion'] == 'entrenamiento' and s['motor'].nivel in (2, 3)):
                return jsonify(estado(s))
            revision = s['revision']
        return generar_guia({'revision': revision})

    @app.post('/api/fase2/apoyo')
    def apoyo_f2():
        datos = request.get_json(silent=True)
        if not isinstance(datos, dict):
            return jsonify(error='Solicitud inválida.'), 400
        return generar_guia(datos)

    def generar_guia(datos):
        with lock:
            try:
                s = recuperar()
            except KeyError:
                return jsonify(error='Sesión de fase 2 no encontrada.'), 404
            if comprobar_revision(s, datos):
                return jsonify(error='La sesión cambió. Actualiza y reintenta.'), 409
            if s['completada'] or s['motor'].nivel == 1 or s.get('apoyo'):
                return jsonify(estado(s))
            contexto = entrada(s)
            grado = s['motor'].nivel
            s['ocupada'] = True
        try:
            if grado == 4:
                seleccion_prescrita, plan_prescrito = prescribir_plan(s['contexto'])
                ref = plan_objetivo_referencia(s['contexto'])
                plan_prescrito['analisis'] = [
                    {'id': tarea['clave'], 'titulo': tarea['titulo'].removeprefix('Gráfico: ')}
                    for tarea in ref['tareas_objetivo'] if tarea['categoria'] == 'Analisis'
                ]
                cubiertas = {col for paso in plan_prescrito['pasos'] for col in paso['variables']}
                restantes = [col for col in seleccion_prescrita['variables'] if col not in cubiertas]
                if restantes:
                    plan_prescrito['pasos'].append({
                        'accion': 'Conservar las variables del objetivo',
                        'variables': restantes,
                        'justificacion': 'Mantenerlas disponibles para el análisis de la pregunta.',
                    })
                apoyo = {'grado': 4, 'origen': 'local', 'mensaje': 'El sistema seleccionó las variables del objetivo y estructuró su preparación. El plan pasa a la fase Datos; todavía no se ejecutaron tratamientos.', 'plan': plan_prescrito}
            else:
                apoyo = validar_apoyo(generar(contexto), grado,
                                      [v['columna'] for v in s['contexto']['variables']])
                apoyo['origen'] = app.config.get('ORIGEN_APOYO_F2', 'lightva_groq')
        except Exception as error:
            codigo, mensaje = error_evaluacion(error, 'apoyo')
            status = estado_http_proveedor(error)
            motivo = codigo_respuesta_proveedor(error)
            app.logger.warning('Apoyo fase 2: grado=%s codigo=%s tipo=%s status=%s groq=%s',
                               grado, codigo, type(error).__name__, status, motivo)
            with lock:
                s['ocupada'] = False
            return jsonify(error=mensaje, codigo=codigo, reintentable=True), 502
        with lock:
            s['ocupada'] = False
            s['apoyo'] = apoyo
            s['ayudas'].append(copy.deepcopy(apoyo))
            s['eventos'].append({'tipo': 'apoyo', 'contenido': copy.deepcopy(apoyo)})
            if grado == 4:
                s['borrador'] = seleccion_prescrita
                s['completada'] = True
                s['motor'].exposicion_prescripcion = True
                for k in HABILIDADES:
                    s['motor'].prescripcion_por_oportunidad.add((s['tarea'], k))
                s['plan'] = {'origen': 'prescrito', 'contenido': apoyo['plan'],
                             'objetivo': s['contexto']['objetivo'],
                             'version_dataset': s['contexto']['version_dataset'], 'ejecutado': False}
                reg = app.extensions.get('trazas')
                if reg is not None:
                    reg.registrar(
                        participant_id=s.get('participant_id', 'anon'),
                        session_id=s['token'],
                        phase='F2',
                        goal_id=s.get('tarea_origen', ''),
                        goal_version=s.get('goal_version', 1),
                        task_id=s['tarea'],
                        opportunity_id=s['tarea'],
                        event_type='prescription_applied',
                        assistance_received=4,
                        assistance_next=3,
                        prescription_exposure=True,
                        rule_applied=s['motor'].decision.get('regla', 'prescripcion'),
                        mode=s.get('modo_sesion', 'entrenamiento'),
                    )
            s['revision'] += 1
            return jsonify(estado(s))

    @app.post('/api/fase2/seleccionar')
    def seleccionar_f2():
        datos = request.get_json(silent=True)
        if not isinstance(datos, dict):
            return jsonify(error='Solicitud inválida.'), 400
        with lock:
            try:
                s = recuperar()
            except KeyError:
                return jsonify(error='Sesión de fase 2 no encontrada.'), 404
            if comprobar_revision(s, datos) or s['completada'] or s['motor'].nivel != 3:
                return jsonify(error='La selección ya no está disponible.'), 409
            apoyo, indice = s.get('apoyo'), datos.get('indice')
            if not apoyo or type(indice) is not int or indice not in range(3):
                return jsonify(error='Selecciona uno de los tres planes.'), 400
            s['plan'] = {'origen': 'sugerido', 'contenido': copy.deepcopy(apoyo['opciones'][indice]),
                         'objetivo': s['contexto']['objetivo'],
                         'version_dataset': s['contexto']['version_dataset'], 'ejecutado': False}
            s['completada'] = True
            s['eventos'].append({'tipo': 'seleccion_asistida', 'indice': indice})
            s['revision'] += 1
            return jsonify(estado(s))
