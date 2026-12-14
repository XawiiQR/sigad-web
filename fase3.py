"""Preparación reversible, calculada localmente sobre una copia del archivo."""
import copy
import hashlib
import io
import json
import threading
import uuid
from collections import OrderedDict
import pandas as pd
import numpy as np
from flask import request, jsonify, send_file

from fase2 import (
    ACCIONES,
    codigo_respuesta_proveedor,
    error_evaluacion,
    estado_http_proveedor,
    objeto,
    texto,
)
from motor_fase3 import HABILIDADES, IDS_HABILIDADES, RUBRICA, MotorFase3

ACCIONES_VALIDAS = (
    'conservar',
    'media',
    'mediana',
    'moda',
    'excluir_nulos',
    'limitar_iqr',
    'winsorizar',
    'log1p',
    'excluir_atipicos',
    'normalizar',
    'estandarizar',
    'construir_fecha',
)


def transformar(datos, columna, accion):
    if accion == 'construir_fecha':
        if not {'year', 'month', 'day'}.issubset(datos.columns):
            raise ValueError('No existen columnas year, month y day para construir la fecha.')
        copia = datos.copy(deep=True)
        cols_fecha = [c for c in ('year', 'month', 'day', 'hour') if c in copia.columns]
        copia['datetime'] = pd.to_datetime(copia[cols_fecha], errors='coerce')
        return copia, int(copia['datetime'].notna().sum())
    if columna not in datos:
        raise ValueError('Selecciona una columna existente.')
    copia = datos.copy(deep=True)
    serie = copia[columna]
    if accion == 'conservar':
        return copia, 0
    if accion == 'excluir_nulos':
        return copia.loc[serie.notna()].copy(), int(serie.isna().sum())
    if accion == 'moda':
        validos = serie.dropna()
        if validos.empty:
            raise ValueError('No hay valores válidos para calcular este tratamiento.')
        modas = validos.mode()
        if modas.empty:
            raise ValueError('No se pudo determinar una moda válida.')
        copia[columna] = serie.fillna(modas.iloc[0])
        cambios = ~(serie.eq(copia[columna]) | (serie.isna() & copia[columna].isna()))
        return copia, int(cambios.sum())
    if not pd.api.types.is_numeric_dtype(serie):
        raise ValueError('Este tratamiento requiere una variable numérica.')
    validos = serie.dropna()
    if validos.empty:
        raise ValueError('No hay valores válidos para calcular este tratamiento.')
    if accion in ('media', 'mediana'):
        copia[columna] = serie.fillna(validos.mean() if accion == 'media' else validos.median())
    elif accion == 'normalizar':
        amplitud = validos.max() - validos.min()
        copia[columna] = (serie - validos.min()) / amplitud if amplitud else serie.where(serie.isna(), 0)
    elif accion == 'estandarizar':
        media_v = float(validos.mean())
        desv_v = float(validos.std(ddof=0))
        copia[columna] = (serie.astype(float) - media_v) / desv_v if desv_v > 0 else serie.where(serie.isna(), 0.0)
    elif accion == 'winsorizar':
        p05, p95 = validos.quantile([.05, .95])
        copia[columna] = serie.clip(p05, p95)
    elif accion == 'log1p':
        if (validos < 0).any():
            raise ValueError('La transformación log(1+x) requiere valores mayores o iguales a 0 (esta variable contiene negativos).')
        copia[columna] = np.log1p(serie.astype(float))
    elif accion in ('limitar_iqr', 'excluir_atipicos'):
        q1, q3 = validos.quantile([.25, .75])
        inferior, superior = q1 - 1.5*(q3-q1), q3 + 1.5*(q3-q1)
        if accion == 'excluir_atipicos':
            mascara = serie.notna() & ((serie < inferior) | (serie > superior))
            return copia.loc[~mascara].copy(), int(mascara.sum())
        copia[columna] = serie.clip(inferior, superior)
    else:
        raise ValueError('Tratamiento no reconocido.')
    cambios = ~(serie.eq(copia[columna]) | (serie.isna() & copia[columna].isna()))
    return copia, int(cambios.sum())


def grafico_preparacion(datos, columna, fechas=None):
    """Agrega todos los registros; conserva huecos y posiciones al excluir filas."""
    from fase1 import fechas_del_dataset
    serie = datos[columna]
    if not pd.api.types.is_numeric_dtype(serie):
        return None
    if fechas is None:
        fechas = fechas_del_dataset(datos)
    temporal = bool(fechas.notna().any())
    idx_series = pd.Series(datos.index.to_numpy(), index=datos.index)
    es_nulo = serie.isna()
    if temporal:
        grupos = fechas.dt.to_period('M')
        calendario = pd.period_range(grupos.min(), grupos.max(), freq='M')
        if len(calendario) > 2400:
            grupos = fechas.dt.to_period('Y')
            calendario = pd.period_range(grupos.min(), grupos.max(), freq='Y')
        agregado = pd.DataFrame({'grupo': grupos, 'valor': serie}).groupby('grupo')['valor'].agg(['mean', 'count', 'size']).reindex(calendario)
        primero_nulo = idx_series[es_nulo].groupby(grupos[es_nulo]).first().to_dict() if es_nulo.any() else {}
        primero_todos = idx_series.groupby(grupos).first().to_dict()
        puntos = []
        for i, r in agregado.iterrows():
            idx_sel = primero_nulo.get(i, primero_todos.get(i))
            puntos.append(dict(
                x=str(i),
                valor=None if pd.isna(r['mean']) else float(r['mean']),
                disponibles=int(r['count']) if pd.notna(r['count']) else 0,
                total=int(r['size']) if pd.notna(r['size']) else 0,
                fila=int(idx_sel) + 1 if idx_sel is not None else None,
            ))
    else:
        # Los índices originales no se renumeran al excluir registros.
        grupos = pd.Series(datos.index // max(1, int((datos.index.max() + 1) / 120)) if len(datos) else [], index=datos.index, dtype='int64')
        agregado = pd.DataFrame({'grupo': grupos, 'valor': serie}).groupby('grupo')['valor'].agg(['mean', 'count', 'size'])
        primero_nulo = idx_series[es_nulo].groupby(grupos[es_nulo]).first().to_dict() if es_nulo.any() else {}
        primero_todos = idx_series.groupby(grupos).first().to_dict()
        puntos = []
        for i, r in agregado.iterrows():
            idx_sel = primero_nulo.get(i, primero_todos.get(i))
            puntos.append(dict(
                x='Bloque ' + str(int(i) + 1),
                valor=None if pd.isna(r['mean']) else float(r['mean']),
                disponibles=int(r['count']),
                total=int(r['size']),
                fila=int(idx_sel) + 1 if idx_sel is not None else None,
            ))
    return dict(temporal=temporal, puntos=puntos,
                media=None if serie.dropna().empty else float(serie.mean()),
                disponibles=int(serie.notna().sum()), nulos=int(serie.isna().sum()),
                sin_fecha=int(fechas.isna().sum()) if temporal else 0)


def ventana_nulos(antes, columna, despues=None, fila=None, fechas_pre=None):
    """Mismas posiciones antes/después, dentro de una estación si existe."""
    from fase1 import fechas_del_dataset
    if antes.empty:
        return []
    faltantes = antes.index[antes[columna].isna()]
    centro = fila if fila in antes.index else faltantes[0] if len(faltantes) else antes.index[0]
    grupo = antes
    if 'station' in antes and pd.notna(antes.at[centro, 'station']):
        mascara_est = antes['station'].eq(antes.at[centro, 'station'])
        grupo = antes.loc[mascara_est]
        fechas = fechas_pre.loc[mascara_est] if fechas_pre is not None else fechas_del_dataset(grupo)
    else:
        fechas = fechas_pre if fechas_pre is not None else fechas_del_dataset(grupo)
    orden = fechas.sort_values(kind='stable', na_position='last').index if fechas.notna().any() else grupo.index
    posicion = orden.get_loc(centro)
    indices = orden[max(0, posicion - 10):posicion + 21]
    salida = []
    for idx in indices:
        original = antes.at[idx, columna]
        eliminado = despues is not None and idx not in despues.index
        nuevo = despues.at[idx, columna] if despues is not None and not eliminado else original
        def limpio(v):
            return None if pd.isna(v) else v.item() if isinstance(v, np.generic) else v
        salida.append(dict(fila=int(idx) + 1, fecha=None if pd.isna(fechas.at[idx]) else fechas.at[idx].isoformat(),
                           estacion=limpio(antes.at[idx, 'station']) if 'station' in antes else None,
                           antes=limpio(original), despues=None if eliminado else limpio(nuevo),
                           eliminado=eliminado, imputado=bool(pd.isna(original) and not eliminado and pd.notna(nuevo))))
    return salida


def comparar_kde(serie):
    """KDE gaussiana exacta con rejilla y ancho comunes para las tres curvas."""
    if not pd.api.types.is_numeric_dtype(serie):
        return None
    observados = serie.dropna().to_numpy(dtype=float)
    observados = observados[np.isfinite(observados)]
    n, faltantes = len(observados), int(serie.isna().sum())
    def estadisticas(valores):
        return dict(n=len(valores), media=float(np.mean(valores)) if len(valores) else None,
                    desviacion=float(np.std(valores,ddof=1)) if len(valores)>1 else None,
                    varianza=float(np.var(valores,ddof=1)) if len(valores)>1 else None)
    base = dict(observados=n, faltantes=faltantes, estadisticas={'original':estadisticas(observados)})
    if n < 2 or np.ptp(observados) == 0:
        base.update(x=[], curvas={}, motivo='La KDE requiere al menos dos valores distintos. No se inventa una curva para datos constantes o insuficientes.')
        return base
    media, mediana = float(np.mean(observados)), float(np.median(observados))
    q1,q3 = np.quantile(observados,[.25,.75])
    sigma = float(np.std(observados,ddof=1))
    escala = min(sigma,float((q3-q1)/1.34)) if q3>q1 else sigma
    h = 1.06 * escala * n**(-.2)
    if not np.isfinite(h) or h <= 0:
        base.update(x=[],curvas={},motivo='No se pudo calcular un ancho de banda válido.')
        return base
    x = np.linspace(observados.min()-3*h,observados.max()+3*h,256)
    valores,pesos = np.unique(observados,return_counts=True)
    densidad = np.zeros(len(x))
    for inicio in range(0,len(valores),1024):
        z=(x[:,None]-valores[None,inicio:inicio+1024])/h
        densidad += np.exp(-.5*z*z) @ pesos[inicio:inicio+1024]
    densidad /= n*h*np.sqrt(2*np.pi)
    total=n+faltantes
    curvas={'original':densidad.tolist()}
    for nombre,centro in (('media',media),('mediana',mediana)):
        pico=np.exp(-.5*((x-centro)/h)**2)/(h*np.sqrt(2*np.pi))
        curvas[nombre]=(densidad*n/total+pico*faltantes/total).tolist()
        completos=np.concatenate([observados,np.full(faltantes,centro)])
        base['estadisticas'][nombre]=estadisticas(completos)
    base.update(x=x.tolist(),curvas=curvas,ancho_banda=float(h),
                centros={'media':media,'mediana':mediana}, motivo=None)
    return base


def dispersion_registros(antes, columna, despues=None):
    validos = antes[columna].dropna()
    if validos.empty:
        return []
    q1,q3=validos.quantile([.25,.75])
    inferior,superior=q1-1.5*(q3-q1),q3+1.5*(q3-q1)
    posiciones=np.linspace(0,len(validos)-1,min(800,len(validos)),dtype=int)
    puntos=[]
    for idx,v in validos.iloc[posiciones].items():
        eliminado=despues is not None and idx not in despues.index
        nuevo=despues.at[idx,columna] if despues is not None and not eliminado else v
        puntos.append(dict(fila=int(idx)+1, valor=float(v), atipico=bool(v<inferior or v>superior),
                           despues=None if eliminado or pd.isna(nuevo) else float(nuevo), eliminado=eliminado))
    return puntos


def _diagnostico_columna(datos, c):
    if not pd.api.types.is_numeric_dtype(datos[c]):
        return None
    validos = datos[c].dropna()
    if validos.empty:
        return None
    q1, q3 = validos.quantile([.25, .75])
    inferior, superior = q1 - 1.5 * (q3 - q1), q3 + 1.5 * (q3 - q1)
    candidatos = validos[(validos < inferior) | (validos > superior)]
    return dict(
        minimo=float(validos.min()),
        maximo=float(validos.max()),
        candidatos=len(candidatos),
        disponibles=len(validos),
        media=float(validos.mean()),
        dispersion=dispersion_registros(datos, c),
        inferior=float(inferior),
        superior=float(superior),
        q1=float(q1),
        mediana=float(validos.median()),
        q3=float(q3),
        asimetria=round(float(validos.skew()), 3) if len(validos) > 2 else 0.0,
        bigote_inferior=float(validos[validos >= inferior].min()),
        bigote_superior=float(validos[validos <= superior].max()),
        puntos=[
            dict(fila=int(idx) + 1, valor=float(v), atipico=bool(v < inferior or v > superior))
            for idx, v in pd.concat([
                validos.loc[~validos.index.isin(candidatos.index)].iloc[::max(1, len(validos) // 80)].head(80),
                candidatos.iloc[::max(1, len(candidatos) // 80)].head(80),
            ]).items()
        ],
        ejemplos=[dict(fila=int(i) + 1, valor=float(v)) for i, v in candidatos.head(8).items()],
    )


def resumen(datos, columnas, fechas=None, base=None, modificadas=None):
    """Calcula el resumen completo o actualiza solo columnas modificadas reutilizando caché."""
    from fase1 import fechas_del_dataset
    muestra = datos[columnas].head(8).astype(object).where(datos[columnas].head(8).notna(), None)
    if fechas is None:
        fechas = fechas_del_dataset(datos)
    if base is not None and modificadas is not None and len(datos) == base['filas']:
        mod_set = set(modificadas)
        diagnostico = dict(base['diagnostico'])
        kde = dict(base['kde'])
        ventanas = dict(base['ventanas'])
        graficos = dict(base['graficos'])
        nulos = dict(base['nulos'])
        for c in columnas:
            if c not in mod_set:
                continue
            nulos[c] = int(datos[c].isna().sum())
            ventanas[c] = ventana_nulos(datos, c, fechas_pre=fechas)
            if pd.api.types.is_numeric_dtype(datos[c]):
                kde[c] = comparar_kde(datos[c])
                graficos[c] = grafico_preparacion(datos, c, fechas=fechas)
                d = _diagnostico_columna(datos, c)
                if d is not None:
                    diagnostico[c] = d
                else:
                    diagnostico.pop(c, None)
        return {
            'kde': kde,
            'ventanas': ventanas,
            'graficos': graficos,
            'diagnostico': diagnostico,
            'filas': len(datos),
            'columnas': columnas,
            'nulos': nulos,
            'muestra': muestra.to_dict(orient='records'),
            'numericas': list(base['numericas']),
        }

    diagnostico = {}
    kde = {}
    graficos = {}
    ventanas = {}
    for c in columnas:
        ventanas[c] = ventana_nulos(datos, c, fechas_pre=fechas)
        if pd.api.types.is_numeric_dtype(datos[c]):
            kde[c] = comparar_kde(datos[c])
            graficos[c] = grafico_preparacion(datos, c, fechas=fechas)
            d = _diagnostico_columna(datos, c)
            if d is not None:
                diagnostico[c] = d
    return {
        'kde': kde,
        'ventanas': ventanas,
        'graficos': graficos,
        'diagnostico': diagnostico,
        'filas': len(datos),
        'columnas': columnas,
        'nulos': {c: int(datos[c].isna().sum()) for c in columnas},
        'muestra': muestra.to_dict(orient='records'),
        'numericas': [c for c in columnas if pd.api.types.is_numeric_dtype(datos[c])],
    }


def metricas_compactas(datos, columnas):
    """Resumen numérico compacto para comparar estado inicial vs. preparado."""
    columnas_existentes = [c for c in columnas if c in datos.columns]
    estadisticos = {}
    for c in columnas_existentes:
        if not pd.api.types.is_numeric_dtype(datos[c]):
            continue
        validos = datos[c].dropna()
        if validos.empty:
            continue
        q1, q3 = validos.quantile([.25, .75])
        inferior, superior = q1 - 1.5 * (q3 - q1), q3 + 1.5 * (q3 - q1)
        candidatos = int(((validos < inferior) | (validos > superior)).sum())
        estadisticos[c] = {
            'disponibles': int(len(validos)),
            'media': round(float(validos.mean()), 4),
            'mediana': round(float(validos.median()), 4),
            'desviacion': round(float(validos.std(ddof=1)), 4) if len(validos) > 1 else 0.0,
            'minimo': round(float(validos.min()), 4),
            'maximo': round(float(validos.max()), 4),
            'candidatos_iqr': candidatos,
        }
    return {
        'filas': int(len(datos)),
        'nulos': {c: int(datos[c].isna().sum()) for c in columnas_existentes},
        'tiene_datetime': 'datetime' in datos.columns,
        'estadisticos': estadisticos,
    }


def comparativa_antes_despues(s):
    actual = metricas_compactas(s['datos'], s['variables'])
    inicial = s['metricas_iniciales']
    return {
        'inicial': copy.deepcopy(inicial),
        'actual': actual,
        'delta_filas': actual['filas'] - inicial['filas'],
        'operaciones_aplicadas': len(s['historial']),
        'dataset_version': s['dataset_version'],
    }


def validar_evaluacion_fase3(resultado):
    r = objeto(resultado)
    criterios = r.get('criterios')
    if not isinstance(criterios, dict) or set(criterios) != set(HABILIDADES):
        raise ValueError('Rúbrica de fase 3 incompleta.')
    limpios = {}
    aplicables = []
    for habilidad, criterio in criterios.items():
        if not isinstance(criterio, dict):
            raise ValueError('Puntuación inválida.')
        punt = criterio.get('puntuacion')
        if punt is not None and (type(punt) is not int or punt not in (0, 1, 2)):
            raise ValueError('Puntuación inválida.')
        limpios[habilidad] = {
            'puntuacion': punt,
            'explicacion': texto(criterio.get('explicacion'), 1500),
        }
        if punt is not None:
            aplicables.append(limpios[habilidad])
    if not aplicables:
        raise ValueError('La evaluación debe incluir al menos una habilidad aplicable.')
    completa = all(c['puntuacion'] == 2 for c in aplicables)
    return {
        'criterios': limpios,
        'feedback': texto(r.get('feedback'), 2000),
        'admisible': True,
        'completa': completa,
    }


def _validar_paso_f3(paso, columnas):
    if not isinstance(paso, dict):
        raise ValueError('Paso de preparación inválido.')
    col = paso.get('columna')
    accion = paso.get('accion')
    if not isinstance(col, str) or (accion != 'construir_fecha' and col not in columnas):
        raise ValueError('La operación debe referirse a una variable del plan.')
    if accion not in ACCIONES_VALIDAS:
        raise ValueError('Acción de preparación no permitida.')
    return {
        'columna': col,
        'accion': accion,
        'justificacion': texto(paso.get('justificacion'), 1500),
    }


def validar_apoyo_fase3(resultado, nivel, columnas):
    r = objeto(resultado)
    mensaje = texto(r.get('mensaje'), 2000)
    if nivel == 2:
        if set(r) != {'mensaje'}:
            raise ValueError('Orientar solo admite una pista.')
        return {'grado': 2, 'mensaje': mensaje}
    if nivel == 3:
        opciones = r.get('opciones')
        if not isinstance(opciones, list) or len(opciones) != 3:
            raise ValueError('Dirigir requiere exactamente tres secuencias alternativas.')
        limpias = []
        for op in opciones:
            if not isinstance(op, dict):
                raise ValueError('Alternativa inválida.')
            pasos = op.get('pasos')
            if not isinstance(pasos, list) or not 1 <= len(pasos) <= 4:
                raise ValueError('Cada alternativa debe contener entre uno y cuatro pasos.')
            limpias.append({
                'titulo': texto(op.get('titulo'), 200),
                'pasos': [_validar_paso_f3(p, columnas) for p in pasos],
                'riesgo': texto(op.get('riesgo'), 600),
            })
        if len({json.dumps(op['pasos'], sort_keys=True, ensure_ascii=False) for op in limpias}) != 3:
            raise ValueError('Las tres secuencias alternativas deben ser diferentes.')
        return {'grado': 3, 'mensaje': mensaje, 'opciones': limpias}
    if nivel == 4:
        op = _validar_paso_f3(r.get('operacion'), columnas)
        return {'grado': 4, 'mensaje': mensaje, 'operacion': op}
    raise ValueError('No corresponde generar apoyo en este nivel.')


def subtareas_lightva_f3(s, nivel, foco):
    """Descompone la tarea principal de F3 en hasta 3 subtareas heredando opportunity_id."""
    if nivel < 2:
        return []
    aplicadas = len(s['historial']) > 0
    tiene_previa = s.get('previa') is not None
    evaluada = s.get('completada', False)
    return [
        {
            'id': 'F3_ST01',
            'parent_task_id': s['tarea'],
            'opportunity_id': s['tarea'],
            'fase': 'F3',
            'habilidad': 'K10',
            'nivel': nivel,
            'proposito': f'Previsualizar el efecto sobre {foco} sin alterar el CSV original.',
            'dependencias': [],
            'estado': 'completada' if (tiene_previa or aplicadas or evaluada) else 'pendiente',
        },
        {
            'id': 'F3_ST02',
            'parent_task_id': s['tarea'],
            'opportunity_id': s['tarea'],
            'fase': 'F3',
            'habilidad': 'K11',
            'nivel': nivel,
            'proposito': 'Comparar filas, nulos y distribución antes y después antes de confirmar.',
            'dependencias': ['F3_ST01'],
            'estado': 'completada' if (aplicadas or evaluada) else 'pendiente',
        },
        {
            'id': 'F3_ST03',
            'parent_task_id': s['tarea'],
            'opportunity_id': s['tarea'],
            'fase': 'F3',
            'habilidad': 'K12',
            'nivel': nivel,
            'proposito': 'Explicar el impacto de tu preparación y confirmar el dataset preparado.',
            'dependencias': ['F3_ST02'],
            'estado': 'completada' if evaluada else 'pendiente',
        },
    ]


def diagnosticar_optimo_datos(df, columnas, medidas, objetivo=None):
    """Analiza estadísticamente cada columna (asimetría y continuidad secuencial con vecinos)
    para determinar el método más óptimo de nulos y atípicos, adaptable a cualquier CSV."""
    pregunta = ((objetivo or {}).get('pregunta') or '').lower()
    pide_relacion = any(p in pregunta for p in ('relaci', 'correlaci', 'asociaci', 'regresi'))
    resultado = {}
    for col in columnas:
        if col not in df.columns:
            continue
        serie = df[col]
        n_nulos = int(serie.isna().sum())
        es_num = col in medidas and pd.api.types.is_numeric_dtype(serie)
        info = {'columna': col, 'numerica': es_num, 'nulos': n_nulos}
        if es_num:
            validos = serie.dropna()
            if len(validos) > 2:
                asim = round(float(validos.skew()), 2)
                media_v = round(float(validos.mean()), 2)
                mediana_v = round(float(validos.median()), 2)
                q1, q3 = validos.quantile([0.25, 0.75])
                iqr = q3 - q1
                lim_inf, lim_sup = q1 - 1.5 * iqr, q3 + 1.5 * iqr
                mask_iqr = (serie < lim_inf) | (serie > lim_sup)
                cant_iqr = int(mask_iqr.sum())
                info.update(asimetria=asim, media=media_v, mediana=mediana_v, candidatos_iqr=cant_iqr)

                # 1. Método óptimo para nulos
                if n_nulos > 0:
                    if abs(asim) >= 0.8 or cant_iqr > 0:
                        info['nulos_optimo'] = 'mediana'
                        info['nulos_motivo'] = (
                            f'Asimetría {asim:+.2f} con extremos (media {media_v} vs. mediana {mediana_v}): '
                            'la mediana protege el centro sin dejarse arrastrar por picos.'
                        )
                    else:
                        info['nulos_optimo'] = 'media'
                        info['nulos_motivo'] = (
                            f'Distribución simétrica (asimetría {asim:+.2f}): la media ({media_v}) '
                            'aprovecha toda la información sin sesgo.'
                        )

                # 2. Análisis real de continuidad secuencial con vecinos para atípicos
                if cant_iqr > 0:
                    prev_s = serie.shift(1)
                    next_s = serie.shift(-1)
                    vecino_prom = pd.concat([prev_s, next_s], axis=1).mean(axis=1)
                    out_vals = serie[mask_iqr]
                    out_vec = vecino_prom[mask_iqr]
                    pares_val = out_vec.notna() & (out_vals.abs() > 1e-9)
                    if pares_val.any():
                        diff_rel = ((out_vals[pares_val] - out_vec[pares_val]).abs() / out_vals[pares_val].abs())
                        pct_sec = round(float((diff_rel < 0.45).mean() * 100), 1)
                    else:
                        pct_sec = 0.0
                    info['pct_en_secuencia'] = pct_sec
                    if pct_sec >= 50.0:
                        es_log_viable = pide_relacion and asim >= 1.5 and float(validos.min()) >= 0
                        info['atipicos_optimo'] = 'log1p' if es_log_viable else 'conservar'
                        info['atipicos_validos'] = ['conservar', 'log1p'] if float(validos.min()) >= 0 else ['conservar']
                        info['atipicos_motivo'] = (
                            f'El {pct_sec:.0f}% de los extremos siguen una secuencia continua con sus vecinos '
                            '(son episodios reales, no fallos aislados). '
                            + ('Usar log(1+x) comprime la cola para relación lineal sin borrar episodios; conservarlos también es válido con Spearman.'
                               if es_log_viable else
                               'Conservarlos mantiene los picos reales del fenómeno; borrarlos o recortarlos mutilaría la serie.')
                        )
                    else:
                        info['atipicos_optimo'] = 'limitar_iqr'
                        info['atipicos_validos'] = ['limitar_iqr', 'conservar']
                        info['atipicos_motivo'] = (
                            f'Solo el {pct_sec:.0f}% de los extremos siguen secuencia con sus vecinos (saltos bruscos aislados). '
                            'Recorte IQR contiene esos picos anómalos sin borrar filas completas.'
                        )
        elif n_nulos > 0:
            info['nulos_optimo'] = 'moda'
            info['nulos_motivo'] = 'Variable categórica: la moda completa vacíos con la etiqueta más frecuente.'
        resultado[col] = info
    return resultado


def apoyo_local_fase3(s, nivel):
    """Guía pedagógica basada en métricas reales (asimetría, IQR, nulos); nunca modifica BKT ni los datos."""
    comp = comparativa_antes_despues(s)
    actual = comp['actual']
    nulos = actual['nulos']
    estadisticos = actual['estadisticos']
    con_nulos = [c for c in s['variables'] if nulos.get(c, 0) > 0]
    con_iqr = [c for c in s['medidas'] if estadisticos.get(c, {}).get('candidatos_iqr', 0) > 0]
    foco = con_nulos[0] if con_nulos else (con_iqr[0] if con_iqr else (s['medidas'][0] if s['medidas'] else s['variables'][0]))
    es_num = foco in estadisticos
    cant_nulos = nulos.get(foco, 0)
    cant_iqr = estadisticos.get(foco, {}).get('candidatos_iqr', 0)
    est = estadisticos.get(foco) or {}
    media_v = est.get('media')
    mediana_v = est.get('mediana')
    asimetria = 0.0
    if es_num and foco in s['datos']:
        serie_v = s['datos'][foco].dropna()
        if len(serie_v) > 2:
            asimetria = round(float(serie_v.skew()), 2)
    es_asimetrica = abs(asimetria) >= 0.8 or cant_iqr > 0
    falta_fecha = {'year', 'month', 'day'}.issubset(s['datos'].columns) and not (
        'datetime' in s['datos'].columns or any(h['accion'] == 'construir_fecha' for h in s['historial'])
    )

    if nivel == 2:
        diag_opt = (s.get('diagnostico_optimo') or {}).get(foco) or {}
        if cant_nulos > 0 and es_num:
            msg = (
                f'En {foco} quedan {cant_nulos:,} vacíos. Su distribución tiene asimetría {asimetria:+.2f} '
                f'(media {media_v:.1f} vs. mediana {mediana_v:.1f}). '
                + ('Cuando hay asimetría y extremos, ¿la media o la mediana representa mejor el centro sin dejarse arrastrar por los picos?'
                   if es_asimetrica else
                   'Como la distribución es simétrica, compara en el gráfico KDE cómo se comportan la media y la mediana.')
            )
        elif cant_nulos > 0:
            msg = f'En {foco} (categórica) hay {cant_nulos:,} vacíos. Revisa si conviene imputar con la moda o conservar los huecos.'
        elif cant_iqr > 0:
            pct_s = diag_opt.get('pct_en_secuencia')
            sec_txt = f' El análisis de vecinos muestra que {pct_s:.0f}% siguen una secuencia continua.' if pct_s is not None else ''
            msg = (
                f'En {foco} hay {cant_iqr:,} extremos IQR.{sec_txt} Pulsa un punto ámbar en el gráfico para ver sus registros vecinos: '
                '¿son episodios reales en secuencia o saltos aislados de error?'
            )
        elif falta_fecha:
            msg = 'Tus columnas de fecha (year, month, day, hour) siguen separadas. Revisa la pestaña Fecha para ver cómo quedarían unidas en datetime.'
        else:
            msg = f'Revisa la comparativa antes y después en {foco} ({actual["filas"]:,} filas) y comprueba si ya cumpliste tu plan.'
        return {'grado': 2, 'origen': 'local', 'mensaje': msg}

    if nivel == 3:
        if cant_nulos > 0:
            if es_num and es_asimetrica:
                opt_imp = ('Imputar con mediana (óptima en datos asimétricos)', 'mediana',
                           f'Resiste picos (asimetría {asimetria:+.2f}; mediana {mediana_v:.1f} vs. media {media_v:.1f}) sin perder filas.',
                           'Concentra los valores rellenados en la mediana.')
            elif es_num:
                opt_imp = ('Imputar con media (adecuada en datos simétricos)', 'media',
                           f'Tu distribución es simétrica (asimetría {asimetria:+.2f}): aprovecha el promedio ({media_v:.1f}) sin sesgo.',
                           'Reduce ligeramente la desviación estándar.')
            else:
                opt_imp = ('Imputar con moda (categoría más frecuente)', 'moda',
                           f'Completa los {cant_nulos:,} vacíos de {foco} con la etiqueta más común.',
                           'Aumenta la frecuencia de la categoría dominante.')
            opciones = [
                {
                    'titulo': opt_imp[0],
                    'pasos': [{'columna': foco, 'accion': opt_imp[1], 'justificacion': opt_imp[2]}],
                    'riesgo': opt_imp[3],
                },
                {
                    'titulo': 'Conservar los valores nulos sin inventar datos',
                    'pasos': [{'columna': foco, 'accion': 'conservar',
                               'justificacion': f'Mantiene intacta la distribución real observada de {foco}.'}],
                    'riesgo': 'Los huecos siguen presentes en los cálculos posteriores.',
                },
                {
                    'titulo': 'Excluir registros incompletos',
                    'pasos': [{'columna': foco, 'accion': 'excluir_nulos',
                               'justificacion': f'Trabaja únicamente con registros completos en {foco}.'}],
                    'riesgo': f'Pierde {cant_nulos:,} filas completas y sus mediciones en otras columnas.',
                },
            ]
        elif cant_iqr > 0:
            diag_opt = (s.get('diagnostico_optimo') or {}).get(foco) or {}
            pct_s = diag_opt.get('pct_en_secuencia')
            es_sec = pct_s is not None and pct_s >= 50.0
            opciones = [
                {
                    'titulo': 'Conservar extremos en sus unidades reales',
                    'pasos': [{'columna': foco, 'accion': 'conservar',
                               'justificacion': f'Preserva los {cant_iqr:,} extremos de {foco}; en Análisis usa mediana e IQR.'}],
                    'riesgo': (f'La media será mayor que la mediana ({pct_s:.0f}% de extremos siguen secuencia con vecinos).'
                               if es_sec else
                               'Si existen picos de error aislado, pueden distorsionar promedios.'),
                },
                {
                    'titulo': 'Recorte IQR (Capping) sin borrar filas',
                    'pasos': [{'columna': foco, 'accion': 'limitar_iqr',
                               'justificacion': f'Acota solo los valores fuera de 1,5 × IQR en {foco} sin tocar la cola sana.'}],
                    'riesgo': ('Oculta la magnitud máxima real de episodios continuos en secuencia.'
                               if es_sec else
                               'Acota los saltos bruscos al bigote superior sin perder filas.'),
                },
                {
                    'titulo': 'Transformar con log(1+x) para reducir asimetría',
                    'pasos': [{'columna': foco, 'accion': 'log1p',
                               'justificacion': f'Comprime la cola larga (asimetría {asimetria:+.2f}) manteniendo el orden.'}],
                    'riesgo': 'Cambia la lectura a escala logarítmica; dificulta leer unidades físicas originales.',
                },
            ]
        elif falta_fecha:
            opciones = [
                {
                    'titulo': 'Unir fecha en datetime',
                    'pasos': [{'columna': 'datetime', 'accion': 'construir_fecha',
                               'justificacion': 'Crea un eje temporal continuo desde year, month, day y hour.'}],
                    'riesgo': 'Ninguno: conserva intactas todas las columnas originales.',
                },
                {
                    'titulo': 'Conservar columnas originales sin cambios',
                    'pasos': [{'columna': foco, 'accion': 'conservar',
                               'justificacion': 'Mantiene la tabla sin añadir la columna datetime.'}],
                    'riesgo': 'Dificulta ordenar series temporales continuas en Fase 4.',
                },
                {
                    'titulo': 'Verificar unidades de ' + foco,
                    'pasos': [{'columna': foco, 'accion': 'conservar',
                               'justificacion': f'Confirma las unidades físicas reales de {foco}.'}],
                    'riesgo': 'Sigue pendiente construir el eje temporal.',
                },
            ]
        else:
            opciones = [
                {
                    'titulo': 'Conservar las unidades originales',
                    'pasos': [{'columna': foco, 'accion': 'conservar',
                               'justificacion': f'Permite interpretar magnitudes físicas directas de {foco}.'}],
                    'riesgo': 'Si combinas medidas de rangos muy distintos, la escala visual difiere.',
                },
                {
                    'titulo': 'Normalizar en escala 0 a 1' if es_num else 'Revisar nulos con exclusión',
                    'pasos': [{'columna': foco, 'accion': 'normalizar' if es_num else 'excluir_nulos',
                               'justificacion': f'Ajusta {foco} para comparar patrones en escala común.'}],
                    'riesgo': 'Se pierde la lectura en unidades originales.',
                },
                {
                    'titulo': 'Estandarizar (Z-Score)' if es_num else 'Imputar con moda',
                    'pasos': [{'columna': foco, 'accion': 'estandarizar' if es_num else 'moda',
                               'justificacion': f'Centra {foco} en media 0 y DE 1.'}],
                    'riesgo': 'Expresa los valores en desviaciones estándar.',
                },
            ]
        return {
            'grado': 3,
            'origen': 'local',
            'mensaje': f'Compara estas alternativas para {foco} según su ventaja y riesgo real:',
            'opciones': opciones,
        }

    if nivel == 4:
        diag_opt = (s.get('diagnostico_optimo') or {}).get(foco) or {}
        if cant_nulos > 0:
            accion = diag_opt.get('nulos_optimo') or ('mediana' if (es_num and es_asimetrica) else ('media' if es_num else 'moda'))
            just = f'Método más óptimo para {foco}: {accion}. ' + (diag_opt.get('nulos_motivo') or 'Completa los vacíos protegiendo la distribución real.')
        elif cant_iqr > 0:
            accion = diag_opt.get('atipicos_optimo') or 'conservar'
            just = f'Método más óptimo para {foco}: {accion}. ' + (diag_opt.get('atipicos_motivo') or 'Preserva los episodios reales verificados en vecinos.')
        elif falta_fecha:
            accion = 'construir_fecha'
            foco = 'datetime'
            just = 'Paso más óptimo: Unir year, month, day y hour en datetime para ordenar correctamente el eje temporal.'
        else:
            accion = 'conservar'
            just = f'Método más óptimo para {foco}: Conservar los valores y unidades originales para una interpretación clara.'
        return {
            'grado': 4,
            'origen': 'local',
            'mensaje': 'Esta es la operación más óptima según el análisis automático de tus datos:',
            'operacion': {'columna': foco, 'accion': accion, 'justificacion': just},
        }
    raise ValueError('No corresponde generar apoyo en este nivel.')


def resolver_preparacion_prescrita(s):
    """Construye y ejecuta una sola receta sobre el original antes de publicar los cambios."""
    datos = s['datos_originales'].copy(deep=True)
    pasos = []

    def preparar(columna, accion, motivo, parametros=None):
        nonlocal datos
        cambios = 0
        if accion != 'conservar':
            datos, cambios = transformar(datos, columna, accion)
        pasos.append(dict(columna=columna, accion=accion, cambios=cambios,
                          apoyo=4, variables=[columna], parametros=parametros or {},
                          justificacion=motivo))

    pasos_f2 = s['plan'].get('pasos', [])
    excluidas = {c for paso in pasos_f2 if paso['accion'] == ACCIONES['excluir_faltantes']
                 for c in paso['variables']}
    objetivo = s.get('objetivo') or {}
    vista = (objetivo.get('contexto') or {}).get('vista')
    requiere_fecha = vista in ('evolucion', 'ciclicidad', 'variabilidad') or any(
        paso['accion'] == ACCIONES['construir_fecha'] for paso in pasos_f2
    ) or any(paso.get('id') in ('evolucion', 'ciclicidad', 'estacional') for paso in s['plan'].get('analisis', []))
    componentes = [c for c in ('year', 'month', 'day', 'hour') if c in datos]
    unir_fecha = requiere_fecha and {'year', 'month', 'day'}.issubset(componentes) and 'datetime' not in datos
    if unir_fecha:
        preparar('datetime', 'construir_fecha', 'Unir las columnas del calendario para el análisis temporal.',
                 {'columnas': componentes})
    for columna in s['variables']:
        if unir_fecha and columna in componentes:
            continue
        serie = datos[columna]
        if not serie.isna().any():
            preparar(columna, 'conservar', 'Mantener los valores observados y sus unidades.')
            continue
        if columna in excluidas and serie.notna().any():
            preparar(columna, 'excluir_nulos', 'Usar registros completos según el plan de Fase 2.')
            continue
        if serie.dropna().empty or columna not in s['medidas']:
            preparar(columna, 'conservar', 'Mantener los faltantes para evitar completar valores sin respaldo.')
            continue
        diagnostico = s['diagnostico_optimo'].get(columna, {})
        accion = diagnostico.get('nulos_optimo') or 'mediana'
        valor = float(serie.mean() if accion == 'media' else serie.median())
        preparar(columna, accion, f'Completar faltantes con {accion}; conservar valores observados y unidades.',
                 {'valor': valor})
    return datos, pasos


def registrar_fase3(app, evaluar=None, generar=None):
    from registro import sesiones_fase
    sesiones, lock = sesiones_fase(3), threading.RLock()
    app.extensions['fase3'] = {'sesiones': sesiones, 'lock': lock}

    def recuperar():
        s = sesiones.get(request.headers.get('X-SiGAD-Phase3'))
        if s is None:
            raise ValueError('Vuelve a abrir la fase 3 desde tu plan confirmado.')
        return s

    def asegurar_cache(s):
        """Preprocesa y cachea fechas, resumen y comparativa por dataset_version."""
        if s.get('_cache_ver') == s['dataset_version'] and s.get('_cache_resumen') is not None:
            return
        from fase1 import fechas_del_dataset
        fechas = fechas_del_dataset(s['datos'])
        s['_cache_fechas'] = fechas
        s['_cache_resumen'] = resumen(s['datos'], s['variables'], fechas=fechas)
        s['_cache_comparativa'] = comparativa_antes_despues(s)
        s['_cache_previas'] = {}
        s['_cache_ver'] = s['dataset_version']

    def estado(s):
        asegurar_cache(s)
        foco = s['variables'][0] if s['variables'] else ''
        apoyo = copy.deepcopy(s.get('apoyo'))
        if apoyo is not None:
            foco_apoyo = (
                apoyo.get('operacion', {}).get('columna')
                or (apoyo.get('opciones', [{}])[0].get('pasos', [{}])[0].get('columna') if apoyo.get('opciones') else None)
                or foco
            )
            apoyo['subtareas'] = subtareas_lightva_f3(s, apoyo.get('grado', s['motor'].nivel), foco_apoyo)
        cols_fecha_disp = [c for c in ('year', 'month', 'day', 'hour') if c in s['datos'].columns]
        tiene_sep = {'year', 'month', 'day'}.issubset(s['datos'].columns)
        fecha_const = 'datetime' in s['datos'].columns or any(h['accion'] == 'construir_fecha' for h in s['historial'])
        muestra_fecha = []
        if tiene_sep:
            head_f = s['datos'].head(6)
            for idx_f, row_f in head_f.iterrows():
                item_f = {'fila': int(idx_f) + 1}
                for cf in cols_fecha_disp:
                    val = row_f[cf]
                    item_f[cf] = None if pd.isna(val) else (val.item() if isinstance(val, np.generic) else val)
                if 'datetime' in s['datos'].columns:
                    dtv = row_f['datetime']
                    item_f['datetime'] = None if pd.isna(dtv) else str(dtv)
                muestra_fecha.append(item_f)
        return dict(
            sesion=s['token'],
            modo_sesion=s.get('modo_sesion', 'entrenamiento'),
            tarea=s['tarea'],
            revision=s['revision'],
            dataset_version=s['dataset_version'],
            completada=s['completada'],
            nivel=s['motor'].nivel,
            motor=s['motor'].resumen(),
            objetivo=copy.deepcopy(s.get('objetivo')),
            fecha_info={
                'tiene_separadas': tiene_sep,
                'construida': fecha_const,
                'columnas': cols_fecha_disp,
                'muestra': muestra_fecha,
            },
            plan=s['plan'],
            variables=s['variables'],
            medidas=s['medidas'],
            historial=s['historial'],
            ayudas=s.get('ayudas', []),
            resultado=copy.deepcopy(s.get('resultado')),
            apoyo=apoyo,
            subtareas_lightva=apoyo['subtareas'] if apoyo is not None else subtareas_lightva_f3(s, s['motor'].nivel, foco),
            dataset_preparado=copy.deepcopy(s.get('dataset_preparado')),
            diagnostico_optimo=copy.deepcopy(s.get('diagnostico_optimo') or {}),
            comparativa=s['_cache_comparativa'],
            datos=s['_cache_resumen'],
        )

    def entrada_f3(s):
        comp = comparativa_antes_despues(s)
        acciones_hist = {h['accion'] for h in s['historial']}
        acciones_verif = {v.get('accion') for v in s.get('verificaciones', [])}
        estado_verificable = {
            'unidades_conservadas': not bool(acciones_hist & {'normalizar', 'estandarizar'}),
            'atipicos_revisados': bool(
                (acciones_hist | acciones_verif)
                & {'conservar', 'limitar_iqr', 'winsorizar', 'log1p', 'excluir_atipicos'}
            ),
            'nulos_actuales_en_plan': sum(comp['actual']['nulos'].values()),
            'fecha_construida': 'construir_fecha' in acciones_hist or 'datetime' in s['datos'].columns,
            'total_vistas_previas_inspeccionadas': len(s.get('verificaciones', [])),
            'diagnostico_optimo_por_columna': copy.deepcopy(s.get('diagnostico_optimo') or {}),
        }
        return copy.deepcopy({
            'tarea': {
                'id': s['tarea'],
                'fase': 'Datos',
                'consigna': 'Ejecuta y verifica la preparación reversible de datos según tu plan confirmado e interpreta su impacto.',
            },
            'rubrica': {
                'version': 'fase3-v1',
                'criterios': RUBRICA,
                'escala': {'0': 'ausente o incorrecto', '1': 'parcial', '2': 'adecuado', 'null': 'N/A'},
            },
            'objetivo': s.get('objetivo'),
            'plan': s['plan'],
            'variables': s['variables'],
            'medidas': s['medidas'],
            'comparativa': comp,
            'estado_verificable_python': estado_verificable,
            'historial_operaciones': s['historial'],
            'verificaciones_realizadas': s.get('verificaciones', []),
            'grado_seleccionado': s['motor'].nivel,
            'ayuda_recibida': {
                'grado': s['motor'].nivel,
                'autonoma': s['motor'].nivel == 1,
                'contenido': s.get('apoyo'),
                'historial': s['ayudas'][-5:],
            },
            'historial_evaluaciones': s['evaluaciones'][-5:],
            'restricciones': [
                'No modificar datos, dominio BKT ni grado de ayuda.',
                'Basar la evaluación únicamente en la comparativa real calculada por Python.',
            ],
        })

    def materializar_dataset(s, origen, justificacion):
        s['datos_limpios'] = s['datos'].copy(deep=True)
        archivo_limpio = None
        if not app.testing and 'estudio' not in app.extensions:
            try:
                import os
                os.makedirs('output', exist_ok=True)
                archivo_limpio = f"output/datos_limpios_{s['token'][:8]}.csv"
                s['datos_limpios'].to_csv(archivo_limpio, index=False, encoding='utf-8-sig')
            except OSError:
                archivo_limpio = None
        s['dataset_preparado'] = {
            'origen': origen,
            'dataset_version': s['dataset_version'],
            'variables': list(s['variables']),
            'medidas': list(s['medidas']),
            'historial': copy.deepcopy(s['historial']),
            'comparativa': comparativa_antes_despues(s),
            'justificacion': justificacion,
            'objetivo': copy.deepcopy(s.get('objetivo')),
            'archivo_limpio': archivo_limpio,
        }

    @app.post('/api/fase3/sesion')
    def iniciar_datos():
        f2 = app.extensions['fase2']
        d = request.get_json(silent=True) or {}
        with f2['lock'], lock:
            anterior = f2['sesiones'].get(request.headers.get('X-SiGAD-Phase2'))
            if not anterior or not anterior.get('completada') or not anterior.get('plan'):
                return jsonify(error='Confirma primero el plan de la fase 2.'), 409
            rev_origen = anterior.get('revision', 0)
            modo_req = (
                request.headers.get('X-SiGAD-Mode')
                or d.get('modo')
                or anterior.get('modo_sesion')
                or 'entrenamiento'
            )
            participante = (
                request.headers.get('X-SiGAD-Participant')
                or d.get('participant_id')
                or anterior.get('participant_id')
                or 'anon'
            )
            for s in sesiones.values():
                if (s['origen'] == anterior['token']
                        and s.get('revision_origen') == rev_origen
                        and s.get('modo_sesion') == modo_req):
                    return jsonify(estado(s))
            plan = anterior['plan']['contenido']
            columnas = list(dict.fromkeys(c for paso in plan['pasos'] for c in paso['variables']))
            original = app.extensions['fase1']['explorador'].df
            if not columnas or any(c not in original for c in columnas):
                return jsonify(error='El plan no contiene variables válidas.'), 400
            roles = {v['columna']: v.get('rol') for v in anterior.get('contexto', {}).get('variables', [])}
            medidas = [c for c in columnas if roles.get(c) == 'medida' or (
                c not in roles and pd.api.types.is_numeric_dtype(original[c])
                and c.lower() not in ('year','month','day','hour','no','id','latitude','longitude','latitud','longitud'))]
            copia_inicial = original.copy(deep=True)
            objetivo = copy.deepcopy(
                anterior.get('contexto', {}).get('objetivo')
                or anterior.get('plan', {}).get('objetivo')
            )
            motor = MotorFase3(**app.config.get('FASE3_BKT', {}))
            if modo_req in ('evaluacion_independiente', 'control'):
                motor.modo = 'evaluacion_independiente'
            token = str(uuid.uuid4())
            s = dict(
                token=token,
                origen=anterior['token'],
                revision_origen=rev_origen,
                goal_id=anterior.get('tarea_origen', ''),
                goal_version=anterior.get('goal_version', 1),
                modo_sesion=modo_req,
                participant_id=participante,
                tarea=str(uuid.uuid4()),
                objetivo=objetivo,
                plan=plan,
                variables=columnas,
                medidas=medidas,
                datos_originales=copia_inicial.copy(deep=True),
                datos=copia_inicial,
                datos_limpios=None,
                diagnostico_optimo=diagnosticar_optimo_datos(copia_inicial, columnas, medidas, objetivo),
                metricas_iniciales=metricas_compactas(copia_inicial, columnas),
                motor=motor,
                revision=0,
                dataset_version=0,
                completada=False,
                ocupada=False,
                historial=[],
                verificaciones=[],
                anteriores=[],
                previa=None,
                ayudas=[],
                resultado=None,
                apoyo=None,
                apoyo_clave=None,
                dataset_preparado=None,
                respuestas={},
                evaluaciones=[],
                eventos=[],
            )
            sesiones[token] = s
            if len(sesiones) > 40:
                sesiones.popitem(last=False)
            return jsonify(estado(s))

    @app.get('/api/fase3/estado')
    def estado_datos():
        with lock:
            try:
                return jsonify(estado(recuperar()))
            except ValueError as e:
                return jsonify(error=str(e)), 404

    @app.post('/api/fase3/operacion')
    def operar_datos():
        with lock:
            try:
                s = recuperar()
                d = request.get_json(silent=True) or {}
                operacion = d.get('operacion')
                prescripcion_lista = s['completada'] and bool((s.get('apoyo') or {}).get('pasos'))
                if operacion == 'resolver_prescripcion' and prescripcion_lista:
                    return jsonify(estado=estado(s))
                if s['ocupada'] or d.get('revision') != s['revision']:
                    return jsonify(error='La vista cambió. Vuelve a abrir la fase 3.'), 409
                if prescripcion_lista and operacion in (
                    'aplicar', 'deshacer', 'quitar_paso', 'reiniciar'
                ):
                    return jsonify(error='La preparación prescrita ya está lista para Análisis.'), 409
                if operacion == 'resolver_prescripcion':
                    if s['motor'].modo != 'entrenamiento' or s['motor'].nivel != 4 or s['completada']:
                        return jsonify(error='La preparación prescrita requiere el nivel Prescribir activo.'), 409
                    preparado, pasos = resolver_preparacion_prescrita(s)
                    s['eventos'].append({'tipo': 'prescripcion_aplicada', 'borrador_anterior': copy.deepcopy(s['historial'])})
                    s['datos'] = preparado
                    s['historial'] = pasos
                    s['previa'] = None
                    s['resultado'] = None
                    s['dataset_version'] += 1
                    s['revision'] += 1
                    s['completada'] = True
                    apoyo = {'grado': 4, 'origen': 'local', 'mensaje': 'El sistema preparó el dataset para tu pregunta.',
                             'pasos': copy.deepcopy(pasos)}
                    s['apoyo'] = apoyo
                    s['ayudas'].append(copy.deepcopy(apoyo))
                    s['motor'].exposicion_prescripcion = True
                    for habilidad in HABILIDADES:
                        s['motor'].prescripcion_por_oportunidad.add((s['tarea'], habilidad))
                    materializar_dataset(s, 'prescrito', apoyo['mensaje'])
                    reg = app.extensions.get('trazas')
                    if reg is not None:
                        reg.registrar(
                            participant_id=s.get('participant_id', 'anon'), session_id=s['token'],
                            phase='F3', goal_id=s.get('goal_id', ''), goal_version=s.get('goal_version', 1),
                            artifact_version=s['dataset_version'],
                            task_id=s['tarea'], opportunity_id=s['tarea'], event_type='prescription_applied',
                            assistance_received=4, assistance_next=4, prescription_exposure=True,
                            mode=s.get('modo_sesion', 'entrenamiento'),
                        )
                    return jsonify(estado=estado(s))
                if operacion in ('ayuda', 'prescribir', 'timeout'):
                    if s['motor'].modo == 'evaluacion_independiente':
                        return jsonify(estado=estado(s))
                    anterior = s['motor'].nivel
                    if operacion == 'ayuda':
                        s['motor'].ayuda(oportunidad=s['tarea'])
                    elif operacion == 'prescribir':
                        s['motor'].prescribir(oportunidad=s['tarea'])
                    else:
                        if not s['motor'].registrar_timeout(s['tarea']):
                            return jsonify(estado=estado(s))
                    evento = dict(tipo=operacion, anterior=anterior, nivel=s['motor'].nivel, revision=s['revision'])
                    s['ayudas'].append(evento)
                    s['eventos'].append(evento)
                    s['apoyo'] = None
                    s['apoyo_clave'] = None
                    reg = app.extensions.get('trazas')
                    if reg is not None:
                        reg.registrar(
                            participant_id=s.get('participant_id', 'anon'),
                            session_id=s['token'],
                            phase='F3',
                            goal_id=s.get('goal_id', ''),
                            goal_version=s.get('goal_version', 1),
                            task_id=s['tarea'],
                            opportunity_id=s['tarea'],
                            event_type=operacion,
                            assistance_received=anterior,
                            assistance_next=s['motor'].nivel,
                            rule_applied=s['motor'].decision.get('regla', ''),
                            mode=s.get('modo_sesion', 'entrenamiento'),
                        )
                elif operacion == 'ventana':
                    asegurar_cache(s)
                    c, fila = d.get('columna'), d.get('fila')
                    if c not in s['variables'] or type(fila) is not int or fila - 1 not in s['datos'].index:
                        raise ValueError('Selecciona un registro existente.')
                    s.setdefault('verificaciones', []).append({'tipo': 'ventana', 'columna': c, 'fila': fila})
                    previa = s['previa']
                    despues = previa['datos'] if previa and previa['columna'] == c else None
                    return jsonify(estado=estado(s), ventana=ventana_nulos(s['datos'], c, despues, fila - 1, fechas_pre=s['_cache_fechas']))
                elif operacion == 'comparar':
                    asegurar_cache(s)
                    c = d.get('columna')
                    if c not in s['variables']:
                        raise ValueError('Selecciona una variable de tu plan.')
                    alternativas = {}
                    for accion in ('conservar', 'media', 'mediana', 'excluir_nulos', 'limitar_iqr', 'excluir_atipicos', 'normalizar'):
                        try:
                            copia, cambios = transformar(s['datos'], c, accion)
                            f_copia = s['_cache_fechas'].loc[copia.index] if len(copia) != len(s['datos']) else s['_cache_fechas']
                            alternativas[accion] = dict(cambios=cambios, datos=resumen(copia, [c], fechas=f_copia),
                                                       grafico=grafico_preparacion(copia, c, fechas=f_copia))
                        except ValueError as e:
                            alternativas[accion] = dict(error=str(e))
                    return jsonify(estado=estado(s), escenarios=alternativas)
                elif operacion == 'escalas':
                    asegurar_cache(s)
                    columnas = d.get('variables')
                    accion = d.get('accion')
                    if (not isinstance(columnas, list) or not columnas or
                            any(not isinstance(c, str) or c not in s['medidas'] for c in columnas)
                            or accion not in ('normalizar', 'estandarizar', 'conservar')):
                        raise ValueError('Selecciona medidas de tu plan para comparar sus escalas.')
                    columnas = list(dict.fromkeys(columnas))
                    s.setdefault('verificaciones', []).append({'tipo': 'escalas', 'variables': columnas, 'accion': accion})
                    clave_esc = ('escalas', tuple(columnas), accion)
                    en_cache = s['_cache_previas'].get(clave_esc)
                    if en_cache is not None:
                        s['previa'] = en_cache['previa_obj']
                        return jsonify(estado=estado(s), previa=en_cache['payload'])
                    nuevo = s['datos'].copy(deep=True)
                    ejemplos, parametros = [], {}
                    afectadas = pd.Series(False, index=nuevo.index)
                    for c in columnas:
                        serie = s['datos'][c]
                        validos = serie.dropna()
                        if validos.empty:
                            raise ValueError('La variable ' + c + ' no tiene valores válidos para normalizar.')
                        parametros[c] = dict(minimo=float(validos.min()), maximo=float(validos.max()))
                        nuevo, _ = transformar(nuevo, c, accion)
                        mascara = ~(serie.eq(nuevo[c]) | (serie.isna() & nuevo[c].isna()))
                        afectadas |= mascara
                        for idx in serie.index[mascara][:3]:
                            ejemplos.append(dict(fila=int(idx) + 1, columna=c, antes=float(serie.at[idx]), despues=float(nuevo.at[idx, c])))
                    cambios = int(afectadas.sum())
                    previa_obj = dict(datos=nuevo, columna=', '.join(columnas), accion=accion,
                                      cambios=cambios, variables=columnas, parametros=parametros)
                    s['previa'] = previa_obj
                    preparada = resumen(nuevo, s['variables'], fechas=s['_cache_fechas'], base=s['_cache_resumen'], modificadas=columnas)
                    payload = dict(cambios=cambios, ejemplos=ejemplos, variables=columnas, parametros=parametros, datos=preparada)
                    s['_cache_previas'][clave_esc] = {'previa_obj': previa_obj, 'payload': payload}
                    return jsonify(estado=estado(s), previa=payload)
                elif operacion == 'previsualizar':
                    asegurar_cache(s)
                    c, accion = d.get('columna'), d.get('accion')
                    if accion != 'construir_fecha' and c not in s['variables']:
                        raise ValueError('Selecciona una variable de tu plan.')
                    s.setdefault('verificaciones', []).append({'tipo': 'previsualizar', 'columna': c, 'accion': accion})
                    clave_prev = ('prev', c, accion)
                    en_cache = s['_cache_previas'].get(clave_prev)
                    if en_cache is not None:
                        s['previa'] = en_cache['previa_obj']
                        return jsonify(estado=estado(s), previa=en_cache['payload'])
                    nuevo, cambios = transformar(s['datos'], c, accion)
                    antes = s['datos']
                    if accion == 'construir_fecha':
                        cols_f = [cf for cf in ('year', 'month', 'day', 'hour') if cf in nuevo.columns]
                        ejemplos = []
                        for idx_f, row_f in nuevo.head(8).iterrows():
                            partes = {cf: (None if pd.isna(row_f[cf]) else (row_f[cf].item() if isinstance(row_f[cf], np.generic) else row_f[cf])) for cf in cols_f}
                            dtv = row_f['datetime']
                            ejemplos.append({
                                'fila': int(idx_f) + 1,
                                'partes': partes,
                                'despues': None if pd.isna(dtv) else str(dtv),
                            })
                        validas_dt = nuevo['datetime'].dropna()
                        dispersion = []
                        ventana = []
                        columna_previa = 'datetime'
                        preparada = resumen(nuevo, s['variables'], fechas=s.get('_cache_fechas'), base=s.get('_cache_resumen'), modificadas=[])
                        fecha_preview = {
                            'columnas': cols_f,
                            'inicio': str(validas_dt.min()) if not validas_dt.empty else None,
                            'fin': str(validas_dt.max()) if not validas_dt.empty else None,
                            'validas': int(len(validas_dt)),
                            'invalidas': int(nuevo['datetime'].isna().sum()),
                        }
                    else:
                        fecha_preview = None
                        indices = antes.index.difference(nuevo.index) if accion in ('excluir_nulos', 'excluir_atipicos') else antes.index[~(antes[c].eq(nuevo[c]) | (antes[c].isna() & nuevo[c].isna()))]
                        ejemplos = [{'fila': int(i) + 1,
                                     'antes': None if pd.isna(antes.at[i, c]) else antes.at[i, c].item() if isinstance(antes.at[i, c], np.generic) else antes.at[i, c],
                                     'despues': None if i not in nuevo.index or pd.isna(nuevo.at[i, c]) else (nuevo.at[i, c].item() if isinstance(nuevo.at[i, c], np.generic) else nuevo.at[i, c])}
                                    for i in indices[:8]]
                        dispersion = dispersion_registros(antes, c, nuevo) if pd.api.types.is_numeric_dtype(antes[c]) else []
                        ventana = ventana_nulos(antes, c, nuevo, fechas_pre=s['_cache_fechas'])
                        columna_previa = c
                        f_nuevo = s['_cache_fechas'].loc[nuevo.index] if len(nuevo) != len(antes) else s['_cache_fechas']
                        if len(nuevo) == len(antes):
                            preparada = resumen(nuevo, s['variables'], fechas=f_nuevo, base=s['_cache_resumen'], modificadas=[c])
                        else:
                            preparada = resumen(nuevo, s['variables'], fechas=f_nuevo)
                    previa_obj = dict(datos=nuevo, columna=columna_previa, accion=accion, cambios=cambios)
                    s['previa'] = previa_obj
                    payload = dict(cambios=cambios, ejemplos=ejemplos, datos=preparada, dispersion=dispersion, ventana=ventana, fecha_preview=fecha_preview)
                    s['_cache_previas'][clave_prev] = {'previa_obj': previa_obj, 'payload': payload}
                    return jsonify(estado=estado(s), previa=payload)
                elif operacion == 'aplicar':
                    p = s['previa']
                    if not p:
                        raise ValueError('Revisa primero una vista previa.')
                    s['datos'] = p['datos']
                    s['historial'].append(dict(
                        columna=p['columna'],
                        accion=p['accion'],
                        cambios=p['cambios'],
                        apoyo=s['motor'].nivel,
                        variables=p.get('variables', [p['columna']]),
                        parametros=p.get('parametros', {}),
                    ))
                    s['previa'] = None
                    s['dataset_version'] += 1
                    s['completada'] = False
                    s['datos_limpios'] = None
                    s['dataset_preparado'] = None
                    s['resultado'] = None
                    s['apoyo'] = None
                    s['apoyo_clave'] = None
                    s['revision'] += 1
                elif operacion in ('deshacer', 'quitar_paso', 'reiniciar'):
                    if operacion == 'deshacer':
                        if not s['historial']:
                            raise ValueError('No hay cambios para deshacer.')
                        s['historial'].pop()
                    elif operacion == 'quitar_paso':
                        idx = d.get('indice')
                        if type(idx) is not int or idx < 0 or idx >= len(s['historial']):
                            raise ValueError('Paso del borrador no encontrado.')
                        s['historial'].pop(idx)
                    else:
                        if not s['historial']:
                            return jsonify(estado=estado(s))
                        s['historial'] = []
                    # Reconstruye siempre desde el CSV original intacto (borrador no destructivo).
                    df_rec = s['datos_originales'].copy(deep=True)
                    hist_rec = []
                    for paso in s['historial']:
                        acc_p = paso['accion']
                        vars_p = paso.get('variables') or [paso['columna']]
                        if acc_p in ('normalizar', 'estandarizar') and len(vars_p) > 1:
                            afect = pd.Series(False, index=df_rec.index)
                            for vc in vars_p:
                                ant = df_rec[vc]
                                df_rec, _ = transformar(df_rec, vc, acc_p)
                                afect |= ~(ant.eq(df_rec[vc]) | (ant.isna() & df_rec[vc].isna()))
                            camb_p = int(afect.sum())
                        else:
                            col_p = vars_p[0] if vars_p else paso['columna']
                            df_rec, camb_p = transformar(df_rec, col_p, acc_p)
                        hist_rec.append({**paso, 'cambios': camb_p})
                    s['datos'] = df_rec
                    s['historial'] = hist_rec
                    s['previa'] = None
                    s['dataset_version'] += 1
                    s['completada'] = False
                    s['datos_limpios'] = None
                    s['dataset_preparado'] = None
                    s['resultado'] = None
                    s['apoyo'] = None
                    s['apoyo_clave'] = None
                    s['revision'] += 1
                else:
                    raise ValueError('Operación no reconocida.')
                return jsonify(estado=estado(s))
            except (ValueError, TypeError) as e:
                return jsonify(error=str(e)), 400

    @app.post('/api/fase3/apoyo')
    def apoyo_datos():
        datos = request.get_json(silent=True)
        if not isinstance(datos, dict):
            return jsonify(error='Solicitud inválida.'), 400
        with lock:
            try:
                s = recuperar()
            except ValueError as e:
                return jsonify(error=str(e)), 404
            if s['ocupada'] or type(datos.get('revision')) is not int or datos['revision'] != s['revision']:
                return jsonify(error='La vista cambió. Actualiza y reintenta.'), 409
            grado = s['motor'].nivel
            clave = (grado, s['dataset_version'])
            if s['completada'] or grado == 1 or (s.get('apoyo') and s.get('apoyo_clave') == clave):
                return jsonify(estado=estado(s))
            contexto = entrada_f3(s)
            columnas = list(s['variables'])
            s['ocupada'] = True
        try:
            if generar is not None:
                apoyo = validar_apoyo_fase3(generar(contexto), grado, columnas)
                apoyo['origen'] = 'lightva_groq'
            else:
                apoyo = apoyo_local_fase3(s, grado)
        except Exception as error:
            codigo, _ = error_evaluacion(error, 'apoyo')
            status = estado_http_proveedor(error)
            motivo = codigo_respuesta_proveedor(error)
            app.logger.warning('Apoyo fase 3 (respaldo local): grado=%s codigo=%s tipo=%s status=%s groq=%s',
                               grado, codigo, type(error).__name__, status, motivo)
            with lock:
                apoyo = apoyo_local_fase3(s, grado)
        with lock:
            s['ocupada'] = False
            s['apoyo'] = apoyo
            s['apoyo_clave'] = clave
            if grado == 4:
                s['motor'].exposicion_prescripcion = True
                for k in HABILIDADES:
                    s['motor'].prescripcion_por_oportunidad.add((s['tarea'], k))
            s['ayudas'].append(copy.deepcopy(apoyo))
            s['eventos'].append({'tipo': 'apoyo', 'contenido': copy.deepcopy(apoyo)})
            return jsonify(estado=estado(s))

    @app.post('/api/fase3/evaluar')
    def evaluar_datos():
        if evaluar is None:
            return jsonify(error='El evaluador de fase 3 no está configurado.'), 503
        datos = request.get_json(silent=True)
        if not isinstance(datos, dict):
            return jsonify(error='Solicitud inválida.'), 400
        try:
            intento = texto(datos.get('intento'), 100)
        except ValueError:
            return jsonify(error='Falta identificar el intento de evaluación.'), 400
        nota_bruta = datos.get('justificacion')
        if nota_bruta is not None and isinstance(nota_bruta, str) and nota_bruta.strip():
            justificacion = nota_bruta.strip()[:4000]
        else:
            justificacion = None
        es_principal = datos.get('es_tarea_principal', True) is not False
        with lock:
            try:
                s = recuperar()
            except ValueError as e:
                return jsonify(error=str(e)), 404
            asegurar_cache(s)
            comp = s['_cache_comparativa']
            if justificacion is None:
                ops_txt = ', '.join(
                    f"{h['columna']}:{h['accion']} ({h['cambios']} cambios)" for h in s['historial']
                ) or 'sin modificaciones aplicadas (datos conservados)'
                justificacion = (
                    f"Auditoría automática de acciones en F3 · "
                    f"Operaciones: {ops_txt} · "
                    f"Filas: {comp['inicial']['filas']} -> {comp['actual']['filas']} · "
                    f"Vistas previas inspeccionadas: {len(s.get('verificaciones', []))}."
                )
            huella = hashlib.sha256(
                json.dumps({'j': justificacion, 'v': s['dataset_version'], 'h': s['historial']}, sort_keys=True).encode()
            ).hexdigest()
            anterior = s['respuestas'].get(intento)
            if anterior:
                if anterior['huella'] != huella:
                    return jsonify(error='Ese intento corresponde a otra respuesta.'), 409
                return jsonify(anterior['estado'])
            if s['ocupada'] or type(datos.get('revision')) is not int or datos['revision'] != s['revision'] or s['completada']:
                return jsonify(error='La sesión cambió o la preparación ya fue confirmada.'), 409
            contexto = entrada_f3(s)
            contexto['justificacion_usuario'] = justificacion
            s['ocupada'] = True
        try:
            respuesta_modelo = objeto(evaluar(justificacion, contexto))
            resultado = validar_evaluacion_fase3(respuesta_modelo)
            # Guarda pedagógica: si borró episodios reales en secuencia continua, enseñar por qué conviene conservarlos.
            for paso in s['historial']:
                if paso['accion'] == 'excluir_atipicos':
                    d_col = (s.get('diagnostico_optimo') or {}).get(paso['columna']) or {}
                    if (d_col.get('pct_en_secuencia') or 0) >= 50.0:
                        resultado['criterios']['impacto'] = {
                            'puntuacion': 1,
                            'explicacion': (
                                f'Excluiste extremos de {paso["columna"]} que siguen una secuencia continua con sus vecinos '
                                f'({d_col["pct_en_secuencia"]:.0f}%). Son episodios reales: quita ese paso y consérvalos o usa log(1+x).'
                            ),
                        }
                        resultado['completa'] = False
                        resultado['feedback'] = resultado['criterios']['impacto']['explicacion']
                        break
        except Exception as error:
            codigo, mensaje = error_evaluacion(error)
            app.logger.warning('Evaluación fase 3: codigo=%s tipo=%s status=%s',
                               codigo, type(error).__name__, getattr(error, 'status_code', None))
            with lock:
                s['ocupada'] = False
            return jsonify(error=mensaje, codigo=codigo, reintentable=True), 502
        with lock:
            antes = s['motor'].resumen()
            completada, grado = s['motor'].registrar(
                s['tarea'],
                intento,
                {k: v['puntuacion'] for k, v in resultado['criterios'].items()},
                oportunidad=s['tarea'],
                es_tarea_principal=es_principal,
            )
            reg = app.extensions.get('trazas')
            if reg is not None:
                reg.registrar_evaluacion_motor(
                    participant_id=s.get('participant_id', 'anon'),
                    session_id=s['token'],
                    phase='F3',
                    goal_id=s.get('goal_id', ''),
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
            s['completada'] = completada
            s['resultado'] = resultado
            s['apoyo'] = None
            s['apoyo_clave'] = None
            observacion = {
                'justificacion': justificacion,
                'evaluacion': resultado,
                'grado': grado,
                'bkt': copy.deepcopy(s['motor'].ultima_evaluacion_bkt),
            }
            s['evaluaciones'].append(copy.deepcopy(observacion))
            s['eventos'].append({
                'tipo': 'evaluacion',
                'intento': intento,
                'antes': antes,
                'despues': s['motor'].resumen(),
                **observacion,
            })
            if completada:
                materializar_dataset(s, 'prescrito' if grado == 4 else 'usuario', justificacion)
            s['revision'] += 1
            respuesta = estado(s)
            s['respuestas'][intento] = {'huella': huella, 'estado': respuesta}
            return jsonify(respuesta)

    @app.get('/api/fase3/descargar')
    def descargar_datos():
        with lock:
            try:
                s = recuperar()
                df_out = s['datos_limpios'] if s.get('datos_limpios') is not None else s['datos']
                archivo = io.BytesIO(df_out.to_csv(index=False).encode('utf-8-sig'))
                return send_file(archivo, mimetype='text/csv', as_attachment=True, download_name='datos_limpios.csv')
            except ValueError as e:
                return jsonify(error=str(e)), 400
