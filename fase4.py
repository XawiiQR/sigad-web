"""Fase 4 · Análisis: visualizaciones y cálculos locales deterministas, supuestos, evidencia y BKT."""
import copy
import hashlib
import json
import re
import secrets
import threading
import uuid
from datetime import date
from collections import OrderedDict

import numpy as np
import pandas as pd
from flask import jsonify, request

from fase1 import fechas_del_dataset
from fase2 import (
    codigo_respuesta_proveedor,
    error_evaluacion,
    estado_http_proveedor,
    objeto,
    texto,
)
from motor_fase4 import HABILIDADES, IDS_HABILIDADES, RUBRICA, MotorFase4

LIMITE_HALLAZGO = 4000

TIPOS_ANALISIS = ("distribucion", "comparacion", "relacion", "temporal")


def _registro_trazas(app):
    return app.extensions.get("trazas")


def clasificar_columnas(df, variables_plan):
    """Clasifica las columnas disponibles del dataset preparado por rol analítico."""
    cols = [c for c in variables_plan if c in df.columns]
    no_medida = {"year", "month", "day", "hour", "no", "id", "index", "datetime", "date", "fecha", "timestamp",
                 "lat", "latitude", "latitud", "lon", "lng", "longitude", "longitud"}
    numericas, categoricas = [], []
    for c in cols:
        low = str(c).lower()
        if low in no_medida:
            continue
        if pd.api.types.is_numeric_dtype(df[c]) and low not in ("station", "wd"):
            numericas.append(c)
        else:
            categoricas.append(c)
    # También incluir categóricas del dataset original si el plan no incluyó ninguna pero existen (ej. station/wd)
    for c in df.columns:
        low = str(c).lower()
        if c not in categoricas and c not in numericas and low not in no_medida:
            if not pd.api.types.is_numeric_dtype(df[c]) or low in ("station", "wd"):
                categoricas.append(c)
    fechas = fechas_del_dataset(df)
    tiene_tiempo = bool(fechas.notna().any())
    return {
        "todas": list(dict.fromkeys(cols + [c for c in categoricas if c in df.columns])),
        "numericas": numericas,
        "categoricas": categoricas,
        "tiene_tiempo": tiene_tiempo,
        "limites_fechas": {"desde": fechas.min().date().isoformat(), "hasta": fechas.max().date().isoformat()}
        if tiene_tiempo else None,
    }


def matriz_compatibilidad(meta):
    """Devuelve disponibilidad determinista de cada tipo de análisis (Tabla 4.3 Cap. 4)."""
    nums = meta["numericas"]
    cats = meta["categoricas"]
    return {
        "distribucion": {
            "disponible": len(nums) >= 1,
            "variables": nums,
            "motivo": None if nums else "Requiere al menos 1 variable numérica.",
        },
        "comparacion": {
            "disponible": len(cats) >= 1 and len(nums) >= 1,
            "categoricas": cats,
            "numericas": nums,
            "motivo": None if (cats and nums) else "Requiere 1 variable categórica y 1 variable numérica.",
        },
        "relacion": {
            "disponible": len(nums) >= 2,
            "variables": nums,
            "motivo": None if len(nums) >= 2 else "Requiere al menos 2 variables numéricas distintas.",
        },
        "temporal": {
            "disponible": bool(meta["tiene_tiempo"] and len(nums) >= 1),
            "variables": nums if meta["tiene_tiempo"] else [],
            "motivo": None if (meta["tiene_tiempo"] and nums) else "Requiere columna temporal válida y 1 variable numérica.",
        },
    }


def calcular_distribucion(df, variable):
    if variable not in df.columns or not pd.api.types.is_numeric_dtype(df[variable]):
        raise ValueError("La distribución requiere una variable numérica existente.")
    serie = pd.to_numeric(df[variable], errors="coerce")
    n_total = int(len(serie))
    faltantes = int(serie.isna().sum())
    validos = serie.dropna()
    if len(validos) < 2:
        raise ValueError("Se necesitan al menos 2 valores válidos para analizar la distribución.")
    vals = validos.to_numpy(dtype=float)
    q1, mediana, q3 = [float(x) for x in np.percentile(vals, [25, 50, 75])]
    iqr = float(q3 - q1)
    lim_inf, lim_sup = q1 - 1.5 * iqr, q3 + 1.5 * iqr
    extremos_mask = (vals < lim_inf) | (vals > lim_sup)
    candidatos = int(extremos_mask.sum())
    centrales = vals[~extremos_mask]
    big_inf = float(centrales.min()) if len(centrales) else float(vals.min())
    big_sup = float(centrales.max()) if len(centrales) else float(vals.max())
    media = float(np.mean(vals))
    de = float(np.std(vals, ddof=1)) if len(vals) > 1 else 0.0
    asimetria = float(validos.skew()) if len(vals) > 2 and de > 0 else 0.0
    if np.ptp(vals) == 0:
        hist_bins = [{"desde": float(vals[0]), "hasta": float(vals[0]), "n": int(len(vals))}]
    else:
        counts, edges = np.histogram(vals, bins=min(20, max(5, int(np.sqrt(len(vals))))))
        hist_bins = [
            {"desde": round(float(edges[i]), 4), "hasta": round(float(edges[i + 1]), 4), "n": int(counts[i])}
            for i in range(len(counts))
        ]
    extremos_muestra = [
        round(float(v), 4) for v in vals[extremos_mask][:60]
    ]
    cifras = {
        "n_validos": int(len(vals)),
        "faltantes": faltantes,
        "media": round(media, 4),
        "mediana": round(mediana, 4),
        "desviacion": round(de, 4),
        "q1": round(q1, 4),
        "q3": round(q3, 4),
        "iqr": round(iqr, 4),
        "minimo": round(float(vals.min()), 4),
        "maximo": round(float(vals.max()), 4),
        "asimetria": round(asimetria, 4),
        "candidatos_iqr": candidatos,
        "pct_extremos": round(100.0 * candidatos / len(vals), 2),
    }
    diagnosticos = [
        {
            "id": "forma",
            "titulo": "Forma y asimetría de la distribución",
            "estado": "alerta" if abs(asimetria) >= 1.0 else "ok",
            "detalle": (
                f"Asimetría = {cifras['asimetria']} (sesgo {'positivo' if asimetria > 0 else 'negativo'} marcado). "
                f"La media ({cifras['media']}) se desplaza respecto a la mediana ({cifras['mediana']})."
                if abs(asimetria) >= 1.0
                else f"Asimetría moderada ({cifras['asimetria']}); media ({cifras['media']}) y mediana ({cifras['mediana']}) son cercanas."
            ),
        },
        {
            "id": "extremos",
            "titulo": "Influencia de valores extremos (1,5 × IQR)",
            "estado": "alerta" if candidatos > 0 else "ok",
            "detalle": (
                f"Se detectan {candidatos} valores candidatos ({cifras['pct_extremos']} %) fuera de [{round(lim_inf, 2)}, {round(lim_sup, 2)}]. "
                "Reporta también mediana e IQR junto a la media."
                if candidatos > 0
                else "No hay valores extremos fuera de los límites 1,5 × IQR."
            ),
        },
        {
            "id": "cobertura",
            "titulo": "Faltantes residuales en la variable",
            "estado": "alerta" if faltantes > 0 else "ok",
            "detalle": (
                f"Quedan {faltantes} registros nulos ({round(100 * faltantes / n_total, 2)} % de {n_total}); excluidos del histograma y boxplot."
                if faltantes > 0
                else f"Cobertura completa: {len(vals)} registros válidos sin nulos."
            ),
        },
    ]
    return {
        "tipo": "distribucion",
        "variable": variable,
        "secundaria": None,
        "titulo": f"Distribución de {variable}",
        "cifras": cifras,
        "stats": dict(cifras),
        "histograma": hist_bins,
        "grafico": {
            "histograma": hist_bins,
            "boxplot": {
                "minimo": cifras["minimo"],
                "bigote_inferior": round(big_inf, 4),
                "q1": cifras["q1"],
                "mediana": cifras["mediana"],
                "media": cifras["media"],
                "q3": cifras["q3"],
                "bigote_superior": round(big_sup, 4),
                "maximo": cifras["maximo"],
                "extremos": extremos_muestra,
            },
        },
        "diagnosticos": diagnosticos,
    }


def calcular_comparacion(df, categorica, numerica):
    if categorica not in df.columns:
        raise ValueError("Selecciona una variable categórica existente.")
    if numerica not in df.columns or not pd.api.types.is_numeric_dtype(df[numerica]):
        raise ValueError("Selecciona una variable numérica existente para comparar.")
    sub = pd.DataFrame({
        "cat": df[categorica].astype("object"),
        "val": pd.to_numeric(df[numerica], errors="coerce"),
    })
    total = int(len(sub))
    validos = sub.dropna(subset=["cat", "val"])
    excluidos = total - int(len(validos))
    if validos.empty:
        raise ValueError("No existen registros válidos al cruzar ambas variables.")
    grupos = []
    orden = validos["cat"].value_counts().head(15).index.tolist()
    omitidos = max(0, int(validos["cat"].nunique()) - len(orden))
    for cat in orden:
        g = validos.loc[validos["cat"] == cat, "val"].to_numpy(dtype=float)
        q1, med, q3 = [float(x) for x in np.percentile(g, [25, 50, 75])]
        iqr = q3 - q1
        lim_inf, lim_sup = q1 - 1.5 * iqr, q3 + 1.5 * iqr
        cent = g[(g >= lim_inf) & (g <= lim_sup)]
        grupos.append({
            "categoria": str(cat),
            "n": int(len(g)),
            "porcentaje": round(100.0 * len(g) / len(validos), 2),
            "media": round(float(np.mean(g)), 4),
            "mediana": round(med, 4),
            "desviacion": round(float(np.std(g, ddof=1)), 4) if len(g) > 1 else 0.0,
            "q1": round(q1, 4),
            "q3": round(q3, 4),
            "iqr": round(iqr, 4),
            "bigote_inferior": round(float(cent.min()) if len(cent) else float(g.min()), 4),
            "bigote_superior": round(float(cent.max()) if len(cent) else float(g.max()), 4),
            "minimo": round(float(g.min()), 4),
            "maximo": round(float(g.max()), 4),
        })
    orden_media = sorted(grupos, key=lambda x: x["media"], reverse=True)
    mayor, menor = orden_media[0], orden_media[-1]
    tamanos = [g["n"] for g in grupos]
    ratio = round(max(tamanos) / max(1, min(tamanos)), 2) if tamanos else 1.0
    cifras = {
        "n_validos": int(len(validos)),
        "excluidos_nulos": excluidos,
        "cantidad_grupos": len(grupos),
        "grupos_omitidos": omitidos,
        "mayor_media_grupo": mayor["categoria"],
        "mayor_media_valor": mayor["media"],
        "menor_media_grupo": menor["categoria"],
        "menor_media_valor": menor["media"],
        "diferencia_medias": round(mayor["media"] - menor["media"], 4),
        "ratio_desbalance": ratio,
    }
    diagnosticos = [
        {
            "id": "balance",
            "titulo": "Tamaño y balance de grupos",
            "estado": "alerta" if (len(grupos) == 1 or min(tamanos) < 5 or ratio > 5) else "ok",
            "detalle": (
                "Solo hay una categoría presente: no es posible contrastar diferencias entre grupos."
                if len(grupos) == 1
                else f"Tamaño de grupos entre {min(tamanos)} y {max(tamanos)} registros (razón {ratio}:1)."
                + (" Grupos muy desbalanceados o pequeños pueden hacer inestable la media." if (min(tamanos) < 5 or ratio > 5) else " Balance razonable para comparación descriptiva.")
            ),
        },
        {
            "id": "cobertura_cruce",
            "titulo": "Registros excluidos por faltantes",
            "estado": "alerta" if excluidos > 0 else "ok",
            "detalle": (
                f"Se excluyeron {excluidos} filas con faltantes en {categorica} o {numerica} (quedan {len(validos)} pares válidos)."
                if excluidos > 0
                else f"Todos los {len(validos)} registros están completos en ambas columnas."
            ),
        },
        {
            "id": "alcance_descriptivo",
            "titulo": "Alcance descriptivo (sin inferencia causal)",
            "estado": "info",
            "detalle": "Las diferencias observadas entre categorías son descriptivas sobre los datos secundarios; no confirman que la categoría cause el cambio.",
        },
    ]
    return {
        "tipo": "comparacion",
        "variable": categorica,
        "secundaria": numerica,
        "titulo": f"{numerica} por categoría de {categorica}",
        "cifras": cifras,
        "stats": {**cifras, "grupos": len(grupos)},
        "grafico": {"grupos": grupos},
        "diagnosticos": diagnosticos,
    }


def calcular_relacion(df, var_x, var_y):
    if var_x == var_y:
        raise ValueError("Selecciona dos variables numéricas distintas para analizar su relación.")
    for col in (var_x, var_y):
        if col not in df.columns or not pd.api.types.is_numeric_dtype(df[col]):
            raise ValueError(f"La variable '{col}' debe ser numérica.")
    pares = pd.DataFrame({
        "x": pd.to_numeric(df[var_x], errors="coerce"),
        "y": pd.to_numeric(df[var_y], errors="coerce"),
    })
    total = int(len(pares))
    validos = pares.dropna()
    n = int(len(validos))
    if n < 3:
        raise ValueError("Se requieren al menos 3 pares válidos para calcular correlación.")
    if validos["x"].nunique() < 2 or validos["y"].nunique() < 2:
        raise ValueError("Ambas variables deben tener variación (no constantes) para calcular relación.")

    pearson = float(validos["x"].corr(validos["y"], method="pearson"))
    spearman = float(validos["x"].rank(method="average").corr(validos["y"].rank(method="average"), method="pearson"))
    diff_corr = abs(pearson - spearman)

    xv = validos["x"].to_numpy(dtype=float)
    yv = validos["y"].to_numpy(dtype=float)
    pendiente, intercepto = [float(c) for c in np.polyfit(xv, yv, 1)]
    x_min, x_max = float(xv.min()), float(xv.max())

    # Detección de extremos IQR en X o Y para marcar puntos influyentes
    qx1, qx3 = np.percentile(xv, [25, 75])
    qy1, qy3 = np.percentile(yv, [25, 75])
    ix_lo, ix_hi = qx1 - 1.5 * (qx3 - qx1), qx3 + 1.5 * (qx3 - qx1)
    iy_lo, iy_hi = qy1 - 1.5 * (qy3 - qy1), qy3 + 1.5 * (qy3 - qy1)
    ext_mask = (xv < ix_lo) | (xv > ix_hi) | (yv < iy_lo) | (yv > iy_hi)
    n_extremos = int(ext_mask.sum())

    posiciones = np.linspace(0, n - 1, min(600, n), dtype=int)
    muestra = validos.iloc[posiciones]
    puntos = []
    for idx, row in muestra.iterrows():
        vx, vy = float(row["x"]), float(row["y"])
        puntos.append({
            "fila": int(idx) + 1 if isinstance(idx, (int, np.integer)) else str(idx),
            "x": round(vx, 4),
            "y": round(vy, 4),
            "extremo": bool(vx < ix_lo or vx > ix_hi or vy < iy_lo or vy > iy_hi),
        })

    # Agrupar X por cuantiles conserva juntos los valores iguales de X.
    valores_x = validos["x"]
    rangos = valores_x if valores_x.nunique() <= 5 else pd.qcut(valores_x, q=5, duplicates="drop")
    perfil = (
        validos.groupby(rangos, observed=True)
        .agg(desde=("x", "min"), hasta=("x", "max"), mediana=("y", "median"), n=("y", "size"))
    )
    perfil_por_rango = [
        {"desde": round(float(row.desde), 4), "hasta": round(float(row.hasta), 4),
         "mediana": round(float(row.mediana), 4), "n": int(row.n)}
        for row in perfil.itertuples(index=False)
    ]

    def fuerza(r):
        a = abs(r)
        if a >= 0.7:
            return "fuerte"
        if a >= 0.4:
            return "moderada"
        if a >= 0.2:
            return "débil"
        return "muy débil o casi nula"

    sentido = "positiva" if pearson >= 0 else "negativa"
    cifras = {
        "pares_validos": n,
        "pares_excluidos": total - n,
        "pearson_r": round(pearson, 4),
        "spearman_rho": round(spearman, 4),
        "diferencia_r_rho": round(diff_corr, 4),
        "fuerza_lineal": fuerza(pearson),
        "sentido": sentido,
        "pendiente": round(pendiente, 4),
        "intercepto": round(intercepto, 4),
        "pares_extremos": n_extremos,
    }
    diagnosticos = [
        {
            "id": "linealidad_extremos",
            "titulo": "Contraste Pearson (lineal) vs. Spearman (monótona)",
            "estado": "alerta" if diff_corr >= 0.15 or n_extremos > 0 else "ok",
            "detalle": (
                f"Pearson r = {cifras['pearson_r']} y Spearman ρ = {cifras['spearman_rho']} (diferencia {cifras['diferencia_r_rho']}). "
                + ("La divergencia sugiere relación no lineal o influencia de valores extremos; reporta ambos coeficientes."
                   if diff_corr >= 0.15
                   else f"Ambos indicadores coinciden en dirección ({sentido}); hay {n_extremos} pares con valores extremos.")
            ),
        },
        {
            "id": "pares_validos",
            "titulo": "Cobertura de pares completos",
            "estado": "alerta" if (total - n) > 0 or n < 30 else "ok",
            "detalle": f"Calculado sobre {n} pares completos de {total} filas ({total - n} excluidos por faltantes).",
        },
        {
            "id": "no_causalidad",
            "titulo": "Correlación ≠ Causalidad",
            "estado": "info",
            "detalle": f"Una asociación {cifras['fuerza_lineal']} {sentido} entre {var_x} y {var_y} describe co-variación, no relación causa–efecto.",
        },
    ]
    return {
        "tipo": "relacion",
        "variable": var_x,
        "secundaria": var_y,
        "titulo": f"Relación entre {var_x} y {var_y}",
        "cifras": cifras,
        "stats": {**cifras, "pearson": cifras["pearson_r"], "spearman": cifras["spearman_rho"]},
        "grafico": {
            "puntos": puntos,
            "perfil_por_rango": perfil_por_rango,
            "tendencia": {
                "x1": round(x_min, 4),
                "y1": round(pendiente * x_min + intercepto, 4),
                "x2": round(x_max, 4),
                "y2": round(pendiente * x_max + intercepto, 4),
            },
        },
        "diagnosticos": diagnosticos,
    }


def calcular_temporal(df, variable, frecuencia_solicitada=None, anio=None, mes=None):
    if variable not in df.columns or not pd.api.types.is_numeric_dtype(df[variable]):
        raise ValueError("La evolución temporal requiere una variable numérica existente.")
    fechas = fechas_del_dataset(df)
    if not fechas.notna().any():
        raise ValueError("El conjunto de datos no contiene fechas válidas para análisis temporal.")
    serie = pd.to_numeric(df[variable], errors="coerce")
    sin_fecha = int(fechas.isna().sum())
    valido = pd.DataFrame({"fecha": fechas, "valor": serie}).dropna(subset=["fecha"])
    if valido["valor"].dropna().empty:
        raise ValueError("No hay mediciones válidas con fecha para construir la serie temporal.")

    anios_disponibles = sorted(int(valor) for valor in valido["fecha"].dt.year.unique())
    if anio is not None:
        if type(anio) is not int or anio not in anios_disponibles:
            raise ValueError("Selecciona un año con fechas disponibles.")
        valido = valido.loc[valido["fecha"].dt.year.eq(anio)]
        if valido["valor"].dropna().empty:
            raise ValueError("No hay mediciones válidas de esta variable en el año seleccionado.")
        sin_fecha = 0

    meses_disponibles = sorted(int(m) for m in valido.loc[valido["valor"].notna(), "fecha"].dt.month.unique())
    if mes is not None:
        if type(mes) is not int or mes not in meses_disponibles or frecuencia_solicitada not in ("mensual", "diaria"):
            raise ValueError("Selecciona un mes con datos en la escala mensual o diaria.")
        valido = valido.loc[valido["fecha"].dt.month.eq(mes)]
        sin_fecha = 0

    frecuencias = {"anual": "Y", "mensual": "M", "diaria": "D"}
    if frecuencia_solicitada is None or frecuencia_solicitada == "auto":
        meses = valido["fecha"].dt.to_period("M")
        rango = meses.max().ordinal - meses.min().ordinal + 1
        frecuencia = "anual" if rango > 240 else "diaria" if rango <= 2 else "mensual"
    elif not isinstance(frecuencia_solicitada, str) or frecuencia_solicitada not in frecuencias:
        raise ValueError("Selecciona una escala temporal válida: año, mes o día.")
    else:
        frecuencia = frecuencia_solicitada
    codigo = frecuencias[frecuencia]
    grupos = valido["fecha"].dt.to_period(codigo)
    if grupos.max().ordinal - grupos.min().ordinal + 1 > 10000:
        raise ValueError("Esta escala supera 10 000 periodos. Elige una escala más amplia.")
    if anio is not None:
        calendario = pd.period_range(f"{anio}-01-01", f"{anio}-12-31", freq=codigo)
    else:
        calendario = pd.period_range(grupos.min(), grupos.max(), freq=codigo)

    if mes is not None:
        calendario = calendario[calendario.month == mes]

    agg = (
        pd.DataFrame({"grupo": grupos, "valor": valido["valor"]})
        .groupby("grupo")["valor"]
        .agg(["mean", "median", "count"])
        .reindex(calendario)
    )
    puntos = []
    for periodo, row in agg.iterrows():
        hay = pd.notna(row["mean"]) and int(row["count"]) > 0
        puntos.append({
            "periodo": str(periodo),
            "media": round(float(row["mean"]), 4) if hay else None,
            "mediana": round(float(row["median"]), 4) if hay else None,
            "n": int(row["count"]) if pd.notna(row["count"]) else 0,
        })
    con_datos = [p for p in puntos if p["media"] is not None]
    vacios = len(puntos) - len(con_datos)
    mayor = max(con_datos, key=lambda p: p["media"])
    menor = min(con_datos, key=lambda p: p["media"])
    cambio = round(con_datos[-1]["media"] - con_datos[0]["media"], 4)
    cifras = {
        "frecuencia": frecuencia,
        "anio_filtrado": anio,
        "mes_filtrado": mes,
        "inicio": con_datos[0]["periodo"],
        "fin": con_datos[-1]["periodo"],
        "periodos_con_datos": len(con_datos),
        "periodos_vacios": vacios,
        "valor_inicial": con_datos[0]["media"],
        "valor_final": con_datos[-1]["media"],
        "cambio_neto": cambio,
        "pico_periodo": mayor["periodo"],
        "pico_valor": mayor["media"],
        "min_periodo": menor["periodo"],
        "min_valor": menor["media"],
        "sin_fecha": sin_fecha,
    }
    diagnosticos = [
        {
            "id": "cobertura_temporal",
            "titulo": "Cobertura y huecos temporales",
            "estado": "alerta" if (vacios > 0 or sin_fecha > 0) else "ok",
            "detalle": (
                f"Serie {frecuencia} de {cifras['inicio']} a {cifras['fin']} ({len(con_datos)} periodos con datos, {vacios} huecos sin registros"
                + (f", {sin_fecha} filas sin fecha válida" if sin_fecha else "")
                + "). Las líneas no se unen sobre huecos."
            ),
        },
        {
            "id": "agregacion",
            "titulo": "Efecto de la agregación temporal",
            "estado": "info",
            "detalle": f"Cada punto resume la media y mediana {frecuencia}; compara ambas curvas si sospechas picos extremos.",
        },
    ]
    # Cada fila se desglosa en la unidad de calendario inmediatamente inferior.
    heatmap = None
    unidad, detalle = {
        "anual": ("mes", valido["fecha"].dt.month),
        "mensual": ("día", valido["fecha"].dt.day),
        "diaria": ("hora", valido["fecha"].dt.hour),
    }[frecuencia]
    if unidad != "hora" or detalle.nunique() >= 2:
        resumen = (
            pd.DataFrame({"periodo": grupos, "detalle": detalle, "valor": valido["valor"]})
            .dropna(subset=["valor"])
            .groupby(["periodo", "detalle"])["valor"]
            .agg(["mean", "count"])
        )
        celdas = [
            {"periodo": str(periodo), "detalle": int(indice),
             "valor": round(float(fila["mean"]), 2), "n": int(fila["count"])}
            for (periodo, indice), fila in resumen.iterrows()
        ]
        valores = [c["valor"] for c in celdas]
        heatmap = {"unidad": unidad, "min": min(valores), "max": max(valores), "celdas": celdas}

    return {
        "tipo": "temporal",
        "variable": variable,
        "secundaria": None,
        "titulo": f"Evolución {frecuencia} de {variable}" + (f" · {anio}" if anio is not None else "")
                  + (f" · mes {mes:02d}" if mes is not None else ""),
        "cifras": cifras,
        "stats": {**cifras, "periodos": len(con_datos)},
        "grafico": {"frecuencia": frecuencia, "puntos": puntos, "heatmap": heatmap,
                    "anios_disponibles": anios_disponibles, "anio": anio,
                    "meses_disponibles": meses_disponibles, "mes": mes},
        "diagnosticos": diagnosticos,
    }


# Aliases compatibles con la suite de pruebas y llamadas externas
analizar_distribucion = calcular_distribucion
analizar_comparacion = calcular_comparacion
analizar_relacion = calcular_relacion
analizar_temporal = calcular_temporal


def filtrar_por_fechas(datos, rango):
    if not isinstance(rango, dict) or set(rango) != {"desde", "hasta"}:
        raise ValueError("Indica las fechas de inicio y fin.")
    try:
        desde, hasta = (date.fromisoformat(rango[k]) for k in ("desde", "hasta"))
    except (TypeError, ValueError) as error:
        raise ValueError("Indica fechas válidas de inicio y fin.") from error
    if desde > hasta:
        raise ValueError("La fecha de inicio debe ser anterior o igual al fin.")
    fechas = fechas_del_dataset(datos).dt.date
    seleccion = datos.loc[fechas.notna() & fechas.between(desde, hasta)]
    if seleccion.empty:
        raise ValueError("No hay registros en el intervalo seleccionado.")
    return seleccion, {"desde": desde.isoformat(), "hasta": hasta.isoformat()}


def ejecutar_analisis(df, tipo, variable, secundaria=None, frecuencia=None, anio=None, mes=None):
    if tipo not in TIPOS_ANALISIS:
        raise ValueError("Tipo de análisis no compatible.")
    if tipo == "distribucion":
        return calcular_distribucion(df, variable)
    if tipo == "comparacion":
        return calcular_comparacion(df, variable, secundaria)
    if tipo == "relacion":
        return calcular_relacion(df, variable, secundaria)
    principal = calcular_temporal(df, variable, frecuencia, anio, mes)
    if secundaria:
        if secundaria == variable:
            raise ValueError("Selecciona dos variables distintas para comparar su evolución.")
        principal["serie_secundaria"] = calcular_temporal(df, secundaria, frecuencia, anio, mes)
        principal["secundaria"] = secundaria
        principal["titulo"] += f" y {secundaria}"
    return principal


def validar_evaluacion_fase4(resultado):
    r = objeto(resultado)
    criterios = r.get("criterios")
    if not isinstance(criterios, dict) or set(criterios) != set(HABILIDADES):
        raise ValueError("Rúbrica de fase 4 incompleta.")
    limpios = {}
    aplicables = []
    for hab, crit in criterios.items():
        if not isinstance(crit, dict):
            raise ValueError("Puntuación inválida.")
        punt = crit.get("puntuacion")
        if punt is not None and (type(punt) is not int or punt not in (0, 1, 2)):
            raise ValueError("Puntuación inválida.")
        limpios[hab] = {
            "puntuacion": punt,
            "explicacion": texto(crit.get("explicacion"), 1500),
        }
        if punt is not None:
            aplicables.append(limpios[hab])
    if not aplicables:
        raise ValueError("La evaluación debe incluir al menos una habilidad aplicable.")
    completa = all(c["puntuacion"] == 2 for c in aplicables)
    return {
        "criterios": limpios,
        "feedback": texto(r.get("feedback"), 2000),
        "admisible": True,
        "completa": completa,
    }


def validar_apoyo_fase4(resultado, nivel, columnas):
    r = objeto(resultado)
    mensaje = texto(r.get("mensaje"), 2000)
    if nivel == 2:
        if set(r) != {"mensaje"}:
            raise ValueError("Orientar solo admite una pista.")
        return {"grado": 2, "mensaje": mensaje}
    if nivel == 3:
        opciones = r.get("opciones")
        if not isinstance(opciones, list) or len(opciones) != 3:
            raise ValueError("Dirigir requiere exactamente tres alternativas de análisis.")
        limpias = []
        for op in opciones:
            if not isinstance(op, dict):
                raise ValueError("Alternativa inválida.")
            tipo = op.get("tipo")
            var = op.get("variable")
            sec = op.get("secundaria")
            if tipo not in TIPOS_ANALISIS or var not in columnas:
                raise ValueError("Alternativa incompatible con las variables.")
            if sec is not None and sec not in columnas:
                raise ValueError("Variable secundaria inexistente.")
            limpias.append({
                "titulo": texto(op.get("titulo"), 200),
                "tipo": tipo,
                "variable": var,
                "secundaria": sec,
                "motivo": texto(op.get("motivo"), 600),
            })
        if len({(o["tipo"], o["variable"], o["secundaria"]) for o in limpias}) != 3:
            raise ValueError("Las tres alternativas deben ser diferentes.")
        return {"grado": 3, "mensaje": mensaje, "opciones": limpias}
    if nivel == 4:
        rec = r.get("recomendacion")
        if not isinstance(rec, dict):
            raise ValueError("Prescribir requiere una recomendación de análisis.")
        tipo = rec.get("tipo")
        var = rec.get("variable")
        sec = rec.get("secundaria")
        if tipo not in TIPOS_ANALISIS or var not in columnas:
            raise ValueError("Recomendación incompatible.")
        if sec is not None and sec not in columnas:
            raise ValueError("Variable secundaria inválida.")
        return {
            "grado": 4,
            "mensaje": mensaje,
            "recomendacion": {
                "tipo": tipo,
                "variable": var,
                "secundaria": sec,
                "lectura_guiada": texto(rec.get("lectura_guiada"), 1500),
            },
        }
    raise ValueError("No corresponde generar apoyo en este nivel.")


def subtareas_lightva_f4(s, nivel):
    if nivel < 2:
        return []
    tiene_analisis = s.get("analisis_actual") is not None
    hay_hallazgo = any(ev.get("nota") for ev in s.get("evidencias", []))
    fijo_ev = len(s.get("evidencias", [])) > 0
    return [
        {
            "id": "F4_ST01",
            "parent_task_id": s["tarea"],
            "opportunity_id": s["tarea"],
            "fase": "F4",
            "habilidad": "K13",
            "nivel": nivel,
            "proposito": "Seleccionar un gráfico y cálculo compatible con el tipo de variables del Goal.",
            "dependencias": [],
            "estado": "completada" if tiene_analisis else "pendiente",
        },
        {
            "id": "F4_ST02",
            "parent_task_id": s["tarea"],
            "opportunity_id": s["tarea"],
            "fase": "F4",
            "habilidad": "K14",
            "nivel": nivel,
            "proposito": "Identificar y registrar un patrón o contraste en los datos.",
            "dependencias": ["F4_ST01"],
            "estado": "completada" if hay_hallazgo else "pendiente",
        },
        {
            "id": "F4_ST03",
            "parent_task_id": s["tarea"],
            "opportunity_id": s["tarea"],
            "fase": "F4",
            "habilidad": "K15, K16",
            "nivel": nivel,
            "proposito": "Fijar al menos una evidencia y redactar una lectura numérica vinculada al Goal.",
            "dependencias": ["F4_ST02"],
            "estado": "completada" if (fijo_ev and s.get("completada")) else ("en_progreso" if fijo_ev else "pendiente"),
        },
    ]


def rutas_del_objetivo(objetivo, plan, meta):
    """Traduce el Goal y el plan confirmado a métodos y columnas ejecutables."""
    mapa = {
        "evolucion": "temporal", "ciclicidad": "temporal", "estacional": "temporal",
        "dispersion": "relacion", "relaciones": "relacion",
        "comparacion": "comparacion", "distribucion": "distribucion",
        "descriptivo": "distribucion", "variabilidad": "distribucion",
    }
    columnas = objetivo.get("variables") or []
    nums = [v for v in columnas if v in meta["numericas"]]
    cats = [v for v in columnas if v in meta["categoricas"]]
    complementos = [v for v in meta["numericas"] if v not in nums]
    objetivo_id = (objetivo.get("contexto") or {}).get("vista", "")
    items = [item for item in plan.get("analisis") or [] if isinstance(item, dict)]
    pregunta = objetivo.get("pregunta") or ""
    pide_asociacion = bool(re.search(r"\b(?:asoci|correl|relaci|vincul|covar)[\wáéíóú]*", pregunta, re.I))
    vista_relacional = objetivo_id == "relaciones"
    if len(nums) >= 2 and (pide_asociacion or vista_relacional):
        items = [{"id": "dispersion"}] + [
            item for item in items if mapa.get(item.get("id")) != "relacion"
        ]
    elif not items:
        items = [{"id": objetivo_id}]
    rutas = []
    for item in items:
        id_metodo = item.get("id", "")
        tipo = mapa.get(id_metodo)
        if not tipo or not nums:
            continue
        variable, secundaria = nums[0], None
        if tipo == "relacion":
            # El gráfico bivariado debe incluir la medida del Goal.
            pareja = nums[1:] or complementos
            if not pareja:
                continue
            secundaria = pareja[0]
        elif tipo == "comparacion":
            if not cats:
                continue
            variable, secundaria = cats[0], nums[0]
        elif tipo == "temporal":
            if not meta["tiene_tiempo"]:
                continue
            secundaria = nums[1] if len(nums) > 1 else None
        rutas.append({
            "id": id_metodo,
            "titulo": item.get("titulo") or {
                "temporal": f"Evolución temporal de {variable}",
                "distribucion": f"Distribución de {variable}",
                "relacion": f"Relación entre {variable} y {secundaria}",
                "comparacion": f"Comparar {secundaria} por {variable}",
            }[tipo],
            "tipo": tipo, "variable": variable, "secundaria": secundaria,
        })
    return rutas


def lectura_prescrita(ev):
    """Interpreta únicamente valores calculados en el gráfico guardado."""
    c, x, y = ev["cifras"], ev["variable"], ev.get("secundaria")
    if ev["tipo"] == "relacion":
        r = c["pearson_r"]
        patron = (f"Cuando aumenta {x}, {y} tiende a {'aumentar' if r > 0 else 'disminuir'}."
                  if r else f"No se aprecia una relación lineal entre {x} y {y}.")
        return [f"{patron} En {c['pares_validos']} pares, la correlación lineal es {c['fuerza_lineal']} "
                f"(Pearson r = {r}) y la de Spearman es {c['spearman_rho']}.",
                "La asociación resume el conjunto de observaciones y no demuestra una relación de causa y efecto."]
    if ev["tipo"] == "comparacion":
        grupos = sorted(ev["grafico"]["grupos"], key=lambda g: g["mediana"])
        a, b = grupos[0], grupos[-1]
        if len(grupos) == 1:
            return [f"Solo hay un grupo con datos, {a['categoria']}. Su mediana de {y} es {a['mediana']}. No es posible comparar grupos."]
        return [f"La mediana de {y} en {a['categoria']} es {a['mediana']} y en {b['categoria']} es {b['mediana']}. "
                f"La diferencia entre ambas es {round(b['mediana'] - a['mediana'], 4)}.",
                f"Esta comparación describe los grupos de {x} observados. No demuestra que pertenecer a un grupo cause la diferencia."]
    if ev["tipo"] == "distribucion":
        return [f"La media de {x} es {c['media']} y la mediana es {c['mediana']}. "
                f"La mitad central de los valores se concentra entre {c['q1']} y {c['q3']}.",
                "La mediana describe el valor central y es menos sensible a las mediciones extremas que la media."]
    mapa = ev["grafico"].get("heatmap")
    if ev.get("subvista") == "heat" and mapa:
        menor = min(mapa["celdas"], key=lambda p: p["valor"])
        mayor = max(mapa["celdas"], key=lambda p: p["valor"])
        def celda(p):
            return f"{p['valor']} en {p['periodo']} ({mapa['unidad']} {p['detalle']}, {p['n']} registros)"
        return [f"En el mapa de {x}, la media más baja fue {celda(menor)} y la más alta fue {celda(mayor)}.",
                "Estas celdas resumen los registros de cada intervalo. Dos extremos no demuestran que el ciclo se repita."]
    puntos = [p for p in ev["grafico"]["puntos"] if p["media"] is not None]
    if len(puntos) == 1:
        return [f"En {c['inicio']} la media de {x} fue {c['valor_inicial']}. Un solo periodo no permite medir cambios en el tiempo."]
    def fecha(periodo):
        if re.fullmatch(r"\d{4}-\d{2}", periodo):
            meses = "enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre".split()
            return f"{meses[int(periodo[-2:])-1]} de {periodo[:4]}"
        return periodo
    def cambio(a, b):
        dif = round(b - a, 4)
        return "se mantuvo estable" if not dif else f"{'subió' if dif > 0 else 'bajó'} {abs(dif)}"
    frases = [f"La media de {x} alcanzó su mínimo de {c['min_valor']} en {fecha(c['min_periodo'])} "
              f"y su máximo de {c['pico_valor']} en {fecha(c['pico_periodo'])}."]
    medias = {p["periodo"]: p["media"] for p in puntos}
    otra = ev.get("serie_secundaria")
    segunda = {p["periodo"]: p["media"] for p in otra["grafico"]["puntos"] if p["media"] is not None} if otra else {}
    elegidos = [p for p in (ev.get("comparacion_periodos") or {}).get("periodos", []) if p in medias]
    comunes = [p for p in medias if not otra or p in segunda]
    if otra and len(comunes) < 2:
        return frases + [f"No hay dos periodos con datos simultáneos de {x} y {y} para comparar sus cambios."]
    par = [p for p in elegidos if p in comunes]
    if len(par) < 2:
        par = comunes
    a, b = sorted((par[0], par[-1]))
    texto = f"De {fecha(a)} a {fecha(b)}, {x} pasó de {medias[a]} a {medias[b]} y {cambio(medias[a], medias[b])}."
    if otra:
        texto += f" En el mismo tramo, {y} pasó de {segunda[a]} a {segunda[b]} y {cambio(segunda[a], segunda[b])}."
        texto += " Los cambios entre dos fechas no determinan la relación de toda la serie."
    frases.append(texto)
    if c["frecuencia"] == "mensual" and not otra and re.search(
            r"diciembre|enero|fin(?:al(?:es)?)? de (?:cada )?año|inicio de año|cada año|estacional", ev.get("nota") or "", re.I):
        pares = [(p, f"{int(p[:4])+1}-01") for p in medias if p.endswith("-12") and f"{int(p[:4])+1}-01" in medias]
        if pares:
            caidas = sum(medias[a] > medias[b] for a, b in pares)
            a, b = pares[-1]
            frases.append(f"Al pasar de diciembre a enero, la media disminuyó en {caidas} de {len(pares)} cambios de año con datos. "
                          f"De {fecha(a)} a {fecha(b)} pasó de {medias[a]} a {medias[b]}.")
        else:
            frases.append("Los valores extremos por sí solos no demuestran que el patrón se repita cada año.")
    return frases


def preparar_analisis_plan(s):
    rutas = rutas_del_objetivo(s.get("objetivo") or {}, s.get("plan") or {}, s["meta"])
    fuentes = list(s["evidencias"])
    if s.get("analisis_actual"):
        fuentes.append(s["analisis_actual"])
    if not rutas:
        rutas = fuentes
    nuevas, vistas, avisos = [], set(), []
    for ruta in rutas:
        tipo, variable, secundaria = ruta["tipo"], ruta["variable"], ruta.get("secundaria")
        calor = ruta.get("id") == "ciclicidad" or ruta.get("subvista") == "heat"
        clave = (tipo, variable, secundaria, calor)
        if clave in vistas:
            continue
        vistas.add(clave)
        previo = next((e for e in fuentes if (e["tipo"], e["variable"], e.get("secundaria")) == clave[:3]
                       and (e.get("subvista") == "heat") == calor), None)
        try:
            ev = copy.deepcopy(previo) if previo else ejecutar_analisis(s["datos"], tipo, variable, secundaria, frecuencia="auto")
        except ValueError as error:
            avisos.append(f"{variable} · {error}")
            continue
        vista = "ciclicidad" if calor else {"temporal": "evolucion", "relacion": "dispersion"}.get(tipo, tipo)
        ev.update(id=f"EV{len(nuevas)+1}", subvista="heat" if calor else "principal", vista=vista,
                  origen="prescrito", consultas=ev.get("consultas", []), supuestos_revisados=False)
        ev["nota"] = "\n".join(lectura_prescrita(ev))
        nuevas.append(ev)
    if not nuevas:
        raise ValueError(" ".join(avisos) or "No hay un gráfico con datos para el análisis.")
    return nuevas, avisos


def guardar_analisis_asistido(s, nuevas, origen):
    s["evidencias_previas"] = s["evidencias"]
    s["analisis_actual"] = nuevas[0]
    s["evidencias"] = nuevas
    s["analysis_version"] += 1
    s["revision"] += 1
    s["evidencia_analitica"] = {
        "origen": origen, "analysis_version": s["analysis_version"], "dataset_version": s["dataset_version"],
        "evidencias": copy.deepcopy(nuevas), "objetivo": copy.deepcopy(s.get("objetivo")),
        "interpretacion": "\n".join(e["nota"] for e in nuevas),
    }
    s["completada"] = True


def prescribir_analisis(s):
    nuevas, avisos = preparar_analisis_plan(s)
    guardar_analisis_asistido(s, nuevas, "prescrito")
    return {"grado": 4, "origen": "local", "mensaje": "Análisis resuelto con los datos del gráfico.", "avisos": avisos}


def ejercicio_dirigido(ev):
    """Una lectura verificable y tres errores distintos, sin enviar la clave al navegador."""
    x, y, c = ev["variable"], ev.get("secundaria"), ev["cifras"]
    mapa = ev["grafico"].get("heatmap") if ev["subvista"] == "heat" else None
    referencias = []
    if ev["tipo"] == "temporal" and not mapa:
        puntos = {p["periodo"]: p["media"] for p in ev["grafico"]["puntos"] if p["media"] is not None}
        otra = ev.get("serie_secundaria")
        seg = {p["periodo"]: p["media"] for p in otra["grafico"]["puntos"] if p["media"] is not None} if otra else {}
        comunes = [p for p in puntos if not otra or p in seg]
        seleccion = sorted(p for p in (ev.get("comparacion_periodos") or {}).get("periodos", []) if p in comunes)
        if len(seleccion) < 2:
            seleccion = comunes if otra else sorted({c["min_periodo"], c["pico_periodo"]})
        if len(seleccion) < 2:
            seleccion = comunes
        if len(seleccion) >= 2:
            a, b = seleccion[0], seleccion[-1]
            u, v = puntos[a], puntos[b]
            referencias = [a, b]
            instruccion = f"Busca {a} y {b} en la serie. Compara las medias de izquierda a derecha y revisa si la interpretación respeta esas fechas."
            def lectura(nombre, inicial, final):
                verbo = "subió" if final > inicial else "bajó" if final < inicial else "se mantuvo"
                return f"{nombre} {verbo} de {inicial} a {final}" if inicial != final else f"{nombre} se mantuvo en {inicial}"
            texto = f"De {a} a {b}, {lectura(x, u, v)}"
            if otra:
                texto += f" y {lectura(y, seg[a], seg[b])}"
            elif u != v:
                texto += f", una diferencia de {round(abs(v-u), 4)}"
            correcto = texto + "."
            incorrectos = [
                (f"De {a} a {b}, {lectura(x, v, u)}." if u != v else f"En {b} la media de {x} fue superior a la de {a}.",
                 "Revisa cuál es el primer periodo y qué valor corresponde a cada fecha."),
                (f"En {a} y {b} la media de {x} fue la misma, {u}." if u != v else f"En {a} la media de {x} fue superior a la de {b}.",
                 "Compara la altura de los puntos de la misma serie. ¿Coinciden?"),
                (f"Los valores de {x} en {a} y {b} demuestran que este comportamiento se repetirá en el futuro.",
                 "Dos fechas permiten describir un cambio observado. ¿Alcanzan para predecir lo que ocurrirá después?"),
            ]
            return instruccion, referencias, correcto, incorrectos
    correcto = ev["nota"].splitlines()[0]
    if mapa:
        instruccion = "Compara la celda de menor media con la de mayor media. Lee el periodo y el valor de cada una."
        incorrectos = [
            (f"El color más oscuro indica el mayor número de mediciones de {x}.", "Comprueba qué medida representa el color."),
            ("Cada celda sin registros representa una medición igual a cero.", "La falta de registros no equivale a medir cero."),
            ("La celda con el valor más alto demuestra que el máximo se repite en todos los periodos.", "Compara esa posición con las demás filas antes de generalizar."),
        ]
    elif ev["tipo"] == "relacion":
        r = c["pearson_r"]
        instruccion = f"Observa la nube de puntos y el signo de Pearson (r = {r}). Revisa qué ocurre con {y} cuando aumenta {x}."
        incorrectos = [
            (f"Con r = {r}, {y} tiende a {'disminuir' if r >= 0 else 'aumentar'} cuando aumenta {x}.", "Revisa el signo del coeficiente y la inclinación de la recta."),
            (f"Con {c['pares_validos']} pares y r = {r} se demuestra que {x} causa los cambios de {y}.", "Una asociación por sí sola no demuestra una causa."),
            (f"Pearson r = {r} indica que cada unidad adicional de {x} cambia {y} en {r} unidades.", "Pearson describe la asociación. El cambio por unidad se interpreta con la pendiente."),
        ]
    elif ev["tipo"] == "comparacion":
        instruccion = f"Compara las medianas de {y} en los grupos de {x}. Busca la línea central de cada caja."
        incorrectos = [
            (f"La mediana de {y} es el número de registros que tiene cada grupo de {x}.", "Distingue el tamaño del grupo de su valor central."),
            (f"Las medianas de {y} prueban que {x} causa las diferencias observadas.", "Una comparación de grupos no identifica la causa."),
            (f"La mediana de cada grupo muestra el máximo registrado de {y}.", "Busca la línea central de la caja y compárala con el extremo superior."),
        ]
    elif ev["tipo"] == "distribucion":
        instruccion = f"Localiza la media y la mediana de {x}. Revisa qué intervalo contiene la mitad central de los datos."
        incorrectos = [
            (f"La media de {x} es {c['media']}, por lo que todas las observaciones tienen ese valor.", "El promedio por sí solo no describe la dispersión."),
            (f"La mediana de {x}, {c['mediana']}, es por definición el valor más frecuente.", "El valor más frecuente es la moda. ¿Qué indica la mediana?"),
            (f"Los cuartiles {c['q1']} y {c['q3']} representan por definición el mínimo y el máximo de {x}.", "Los cuartiles delimitan la mitad central, no los extremos."),
        ]
    else:
        instruccion = "Revisa cuántos periodos tienen datos comparables antes de interpretar la tendencia."
        incorrectos = [(f"Se observa una subida continua de {x}.", "Busca dos periodos comparables."),
                       (f"Los datos demuestran una caída sostenida de {x}.", "Una caída requiere comparar periodos."),
                       (f"La falta de registros confirma que {x} fue cero.", "Sin registros no hay una medición de cero.")]
    return instruccion, referencias, correcto, incorrectos


def siguiente_ejercicio(s):
    dirigido = s["dirigido"]
    indice = dirigido["indice"]
    ev = dirigido["plan"][indice]
    instruccion, referencias, correcta, distractores = ejercicio_dirigido(ev)
    opciones = [(correcta, None), *distractores]
    secrets.SystemRandom().shuffle(opciones)
    dirigido["opciones"] = opciones
    grafico = {k: v for k, v in ev.items() if k not in ("nota", "origen")}
    s["analisis_actual"] = grafico
    s["apoyo"] = {"grado": 3, "origen": "local", "mensaje": instruccion,
                  "id": uuid.uuid4().hex, "paso": indice + 1, "total": len(dirigido["plan"]),
                  "periodos": referencias, "opciones": [t for t, _ in opciones], "intentos": [],
                  "avisos": dirigido["avisos"]}
    s["apoyo_clave"] = (3, s["analysis_version"], s["revision"])


def apoyo_local_fase4(s, nivel):
    """Ofrece apoyo usando las mismas rutas del Goal que ve el estudiante."""
    rutas = rutas_del_objetivo(s.get("objetivo") or {}, s.get("plan") or {}, s["meta"])
    if nivel == 2:
        return {"grado": 2, "origen": "local", "mensaje":
                "Identifica qué patrón pide tu pregunta y qué cifra del gráfico te permite describirlo."}
    if nivel == 3:
        return {"grado": 3, "origen": "local", "opciones": [
            {**ruta, "motivo": "Usa las variables de la pregunta y el enfoque del plan."}
            for ruta in rutas[:3]
        ], "mensaje": "Elige la ruta del plan que aporta evidencia para tu pregunta."}
    if nivel == 4:
        apoyo = {"grado": 4, "origen": "local",
                 "mensaje": "Revisa el resultado y explica qué aporta a tu pregunta."}
        if rutas:
            apoyo["recomendacion"] = {**rutas[0], "lectura_guiada": apoyo["mensaje"]}
        return apoyo
    raise ValueError("No corresponde generar apoyo en este nivel.")


def evaluar_local_fase4(justificacion, s):
    """Verificador determinista de respaldo si no hay evaluador LLM configurado."""
    evidencias = s.get("evidencias", [])
    low = justificacion.lower()
    patron = bool(re.search(
        r"\b(aument|dismin|subi|baj|descend|ascend|vari|difer|mayor|menor|compar|"
        r"estable|super|concentr|asimetr|dispers|extrem|relaci|correl|asoci|tendenc|patr[oó]n)\w*", low
    ))
    if evidencias and all(ev.get("nota") for ev in evidencias):
        from hallazgos_f4 import comprobar_nota
        controles = [comprobar_nota(ev)[1] for ev in evidencias]
        tiene_numeros = any(c["tiene_respaldo_numerico"] for c in controles) and not any(
            c["cifras_no_respaldadas"] for c in controles)
    else:
        # Formato anterior con una interpretación global.
        limpio = re.sub(r"EV\d+|\b(?:19|20)\d{2}(?:-\d\d){0,2}\b|PM2\.5|PM10|O3|NO2|SO2", "", justificacion, flags=re.I)
        tiene_numeros = any(ch.isdigit() for ch in limpio)
    largo = len(justificacion.strip()) >= 25
    criterios = {
        "seleccion": {
            "puntuacion": 2 if evidencias else (1 if s.get("analisis_actual") else 0),
            "explicacion": "Fijaste evidencia compatible con tus variables." if evidencias else "Ejecuta y fija al menos un análisis compatible antes de cerrar.",
        },
        "supuestos": {
            "puntuacion": 2 if patron else 0,
            "explicacion": "Describiste un patrón." if patron else "Explica qué patrón o contraste observaste.",
        },
        "lectura": {
            "puntuacion": 2 if (evidencias and tiene_numeros and largo) else (1 if largo else 0),
            "explicacion": "Evidencia cuantitativa verificada a partir de los resultados calculados." if (evidencias and tiene_numeros and largo) else "Incluye cifras exactas observadas en el gráfico o resumen.",
        },
        "coherencia": {
            "puntuacion": 2 if (evidencias and largo) else (1 if largo else 0),
            "explicacion": "Los análisis fijados son coherentes con el objetivo confirmado." if (evidencias and largo) else "Relaciona explícitamente los hallazgos con tu pregunta inicial.",
        },
    }
    ok = all(c["puntuacion"] == 2 for c in criterios.values())
    return {
        "criterios": criterios,
        "feedback": "Revisión local completada." if ok else "Describe un patrón y cita una cifra que lo sustente.",
    }


def marcas_consultadas(actual, marcas):
    """Resuelve las referencias de la interfaz usando solo datos de la sesión."""
    if not isinstance(marcas, list) or not marcas:
        return []
    ids = {m for m in marcas[-20:] if isinstance(m, str)}
    consultadas = []

    def agregar(clave, datos):
        if clave in ids:
            consultadas.append({"marca": clave, "datos": datos})

    g = actual["grafico"]
    if actual["tipo"] == "relacion":
        agregar("tendencia", {"pearson_r": actual["cifras"]["pearson_r"]})
        for p in g["puntos"]:
            agregar(f"fila-{p['fila']}", p)
    for campo, prefijo in (("histograma", "intervalo"), ("grupos", "grupo"), ("perfil_por_rango", "rango")):
        for i, valor in enumerate(g.get(campo, [])):
            agregar(f"{prefijo}-{i}", valor)
    if "boxplot" in g:
        caja = g["boxplot"]
        for clave in ("media", "mediana"):
            agregar(clave, caja[clave])
        agregar("caja", {k: caja[k] for k in ("q1", "q3", "mediana")})
        for i, valor in enumerate(caja.get("extremos", [])):
            agregar(f"extremo-{i}", valor)
    if actual["tipo"] == "temporal":
        for serie in (actual, actual.get("serie_secundaria")):
            if not serie:
                continue
            nombre = serie["variable"]
            for i, p in enumerate(serie["grafico"]["puntos"]):
                agregar(f"serie-{nombre}-{p['periodo']}", p)
                if serie is actual:
                    agregar(f"cobertura-{i}", p)
            mapa = serie["grafico"].get("heatmap") or {}
            for c in mapa.get("celdas", []):
                col = c["detalle"] - (0 if mapa["unidad"] == "hora" else 1)
                agregar(f"celda-{nombre}-{c['periodo']}-{col}", {**c, "unidad": mapa["unidad"]})
    return consultadas


def registrar_fase4(app, evaluar=None, generar=None, orientar=None, redactar=None):
    from registro import sesiones_fase
    sesiones, lock = sesiones_fase(4), threading.RLock()
    app.extensions["fase4"] = {"sesiones": sesiones, "lock": lock}

    def recuperar():
        s = sesiones.get(request.headers.get("X-SiGAD-Phase4"))
        if s is None:
            raise KeyError("Sesión de fase 4 no encontrada.")
        return s

    def estado(s):
        apoyo = copy.deepcopy(s.get("apoyo"))
        subs = subtareas_lightva_f4(s, apoyo["grado"] if apoyo else s["motor"].nivel)
        if apoyo is not None:
            apoyo["subtareas"] = subs
        return {
            "sesion": s["token"],
            "origen_fase3": s["origen"],
            "tarea": s["tarea"],
            "revision": s["revision"],
            "dataset_version": s["dataset_version"],
            "analysis_version": s["analysis_version"],
            "completada": s["completada"],
            "nivel": s["motor"].nivel,
            "motor": s["motor"].resumen(),
            "objetivo": copy.deepcopy(s.get("objetivo")),
            "plan": copy.deepcopy(s.get("plan")),
            "comparativa_f3": copy.deepcopy(s.get("comparativa_f3")),
            "meta": copy.deepcopy(s["meta"]),
            "compatibilidad": matriz_compatibilidad(s["meta"]),
            "rutas_objetivo": rutas_del_objetivo(s.get("objetivo") or {}, s.get("plan") or {}, s["meta"]),
            "analisis_actual": copy.deepcopy(s.get("analisis_actual")),
            "supuestos_revisados": bool(s.get("supuestos_revisados")),
            "evidencias": copy.deepcopy(s["evidencias"]),
            "evidencia_analitica": copy.deepcopy(s.get("evidencia_analitica")),
            "resultado": copy.deepcopy(s.get("resultado")),
            "apoyo": apoyo,
            "subtareas_lightva": subs,
            "version_rubrica": "fase4-v3-hallazgos",
            "ayudas": copy.deepcopy(s["ayudas"]),
        }

    def entrada_f4(s):
        return copy.deepcopy({
            "tarea": {
                "id": s["tarea"],
                "fase": "Análisis",
                "consigna": "Describe patrones con cifras del gráfico y explica su relación con tu pregunta.",
            },
            "rubrica": {
                "version": "fase4-v3-hallazgos",
                "criterios": RUBRICA,
                "escala": {"0": "ausente o incorrecto", "1": "parcial", "2": "adecuado", "null": "N/A"},
            },
            "objetivo": s.get("objetivo"),
            "meta_variables": s["meta"],
            "compatibilidad": matriz_compatibilidad(s["meta"]),
            "rutas_objetivo": rutas_del_objetivo(s.get("objetivo") or {}, s.get("plan") or {}, s["meta"]),
            "supuestos_revisados": bool(s.get("supuestos_revisados")),
            "evidencias_fijadas": [
                {
                    "id": ev["id"],
                    "tipo": ev["tipo"],
                    "titulo": ev["titulo"],
                    "variable": ev["variable"],
                    "secundaria": ev["secundaria"],
                    "cifras": ev["cifras"],
                    "grafico": ev["grafico"],
                    "serie_secundaria": ev.get("serie_secundaria"),
                    "comparacion_periodos": ev.get("comparacion_periodos"),
                    "consultas": ev.get("consultas", []),
                    "subvista": ev.get("subvista"),
                    "stats": {
                        f"rango_{i}_{clave}": valor
                        for i, rango in enumerate(ev["grafico"].get("perfil_por_rango", []), 1)
                        for clave, valor in rango.items()
                    },
                    "diagnosticos": ev["diagnosticos"],
                    "supuestos_revisados": ev["supuestos_revisados"],
                    "nota": ev.get("nota", ""),
                }
                for ev in s["evidencias"]
            ],
            "analisis_actual": (
                {k: s["analisis_actual"][k] for k in ("tipo", "titulo", "variable", "secundaria", "cifras", "diagnosticos")}
                if s.get("analisis_actual") else None
            ),
            "grado_seleccionado": s["motor"].nivel,
            "restricciones": [
                "No inventar cifras ni modificar BKT ni el grado de apoyo.",
                "Comprobar que la interpretación cite resultados reales y evite afirmaciones causales.",
            ],
        })

    @app.post("/api/fase4/sesion")
    def iniciar_fase4():
        f3 = app.extensions.get("fase3")
        if not f3:
            return jsonify(error="La fase 3 no está configurada."), 503
        d = request.get_json(silent=True) or {}
        modo_req = (
            request.headers.get("X-SiGAD-Mode")
            or d.get("modo")
            or "entrenamiento"
        )
        participante = request.headers.get("X-SiGAD-Participant") or d.get("participant_id") or "anon"
        with f3["lock"], lock:
            anterior = f3["sesiones"].get(request.headers.get("X-SiGAD-Phase3"))
            if not anterior:
                return jsonify(error="Completa primero la fase 3 (Datos)."), 409
            if not anterior.get("completada") and not anterior.get("dataset_preparado"):
                if modo_req != "control":
                    return jsonify(error="Confirma primero el dataset preparado en la fase 3."), 409
            dver = anterior.get("dataset_version", (anterior.get("dataset_preparado") or {}).get("dataset_version", 0))
            for s in sesiones.values():
                if s["origen"] == anterior["token"] and s["dataset_version"] == dver and s.get("modo_sesion") == modo_req:
                    return jsonify(estado(s))
            fuente_df = anterior.get("datos_limpios") if anterior.get("datos_limpios") is not None else anterior["datos"]
            copia = fuente_df.copy(deep=True)
            meta = clasificar_columnas(copia, anterior["variables"])
            motor = MotorFase4(**app.config.get("FASE4_BKT", {}))
            if modo_req in ("evaluacion_independiente", "control"):
                motor.modo = "evaluacion_independiente"
            token = str(uuid.uuid4())
            s = {
                "token": token,
                "origen": anterior["token"],
                "tarea": str(uuid.uuid4()),
                "modo_sesion": modo_req,
                "participant_id": participante,
                "dataset_version": dver,
                "analysis_version": 0,
                "revision": 0,
                "completada": False,
                "ocupada": False,
                "datos": copia,
                "meta": meta,
                "objetivo": copy.deepcopy(anterior.get("objetivo")),
                "plan": copy.deepcopy(anterior.get("plan")),
                "comparativa_f3": copy.deepcopy(anterior.get("dataset_preparado", {}).get("comparativa") if anterior.get("dataset_preparado") else None),
                "historial_f3": copy.deepcopy(anterior.get("historial", [])),
                "motor": motor,
                "analisis_actual": None,
                "supuestos_revisados": False,
                "evidencias": [],
                "evidencia_analitica": None,
                "resultado": None,
                "apoyo": None,
                "apoyo_clave": None,
                "ayudas": [],
                "respuestas": {},
                "evaluaciones": [],
                "eventos": [],
            }
            rutas = rutas_del_objetivo(s["objetivo"] or {}, s["plan"] or {}, meta)
            if modo_req == "entrenamiento" and rutas:
                ruta = rutas[0]
                try:
                    s["analisis_actual"] = ejecutar_analisis(
                        copia, ruta["tipo"], ruta["variable"], ruta["secundaria"], frecuencia="auto"
                    )
                except ValueError:
                    pass
            sesiones[token] = s
            if len(sesiones) > 40:
                sesiones.popitem(last=False)
            return jsonify(estado(s))

    @app.get("/api/fase4/estado")
    def estado_f4():
        with lock:
            try:
                return jsonify(estado(recuperar()))
            except KeyError as e:
                return jsonify(error=str(e)), 404

    @app.post("/api/fase4/analizar")
    @app.post("/api/fase4/explorar")
    def analizar_f4():
        d = request.get_json(silent=True) or {}
        with lock:
            try:
                s = recuperar()
            except KeyError as e:
                return jsonify(error=str(e)), 404
            if "revision" in d and d.get("revision") != s["revision"]:
                return jsonify(error="La sesión cambió. Actualiza la vista."), 409
            try:
                var = d.get("variable") or d.get("columna")
                fuente = s["datos"]
                rango = None
                if d.get("rango_fechas") is not None:
                    if s["motor"].modo != "entrenamiento" or s["motor"].nivel not in (1, 2):
                        return jsonify(error="El intervalo está disponible en exploración autónoma y orientada."), 409
                    fuente, rango = filtrar_por_fechas(fuente, d["rango_fechas"])
                res = ejecutar_analisis(
                    fuente, d.get("tipo"), var, d.get("secundaria"), d.get("frecuencia"),
                    None if rango else d.get("anio"), None if rango else d.get("mes"),
                )
                if rango:
                    res["rango_fechas"] = rango
                    res["titulo"] += f" · {rango['desde']} a {rango['hasta']}"
            except ValueError as e:
                return jsonify(error=str(e)), 400
            s["analisis_actual"] = res
            s["supuestos_revisados"] = False
            s["eventos"].append({"tipo": "analizar", "analisis": res["titulo"]})
            return jsonify(estado=estado(s), analisis=res)

    @app.post("/api/fase4/verificar-supuestos")
    def verificar_supuestos_f4():
        d = request.get_json(silent=True) or {}
        with lock:
            try:
                s = recuperar()
            except KeyError as e:
                return jsonify(error=str(e)), 404
            if "revision" in d and d.get("revision") != s["revision"]:
                return jsonify(error="La sesión cambió. Actualiza la vista."), 409
            if not s.get("analisis_actual"):
                return jsonify(error="Primero genera un análisis para revisar sus supuestos."), 400
            s["supuestos_revisados"] = True
            s["eventos"].append({"tipo": "supuestos_revisados", "analisis": s["analisis_actual"]["titulo"]})
            return jsonify(estado=estado(s))

    @app.post("/api/fase4/redaccion")
    def redaccion_f4():
        d = request.get_json(silent=True) or {}
        with lock:
            try:
                s = recuperar()
            except KeyError as e:
                return jsonify(error=str(e)), 404
            if not redactar or s["modo_sesion"] == "control" or s["completada"]:
                return jsonify(error="La ayuda de redacción no está disponible en esta sesión."), 409
            nota = d.get("nota")
            if not isinstance(nota, str) or not 1 <= len(nota.strip()) <= LIMITE_HALLAZGO:
                return jsonify(error=f"Escribe una observación de hasta {LIMITE_HALLAZGO} caracteres."), 400
            ev = (next((e for e in s["evidencias"] if e["id"] == d["id"]), None)
                  if d.get("id") else s["analisis_actual"])
            if not ev:
                return jsonify(error="Selecciona el gráfico de tu observación."), 400
            pregunta = (s.get("objetivo") or {}).get("pregunta", "")
        try:
            orientacion = d.get("pregunta")
            extra = [orientacion[:400]] if isinstance(orientacion, str) and orientacion else []
            return jsonify(redactar(nota.strip(), pregunta, ev, *extra))
        except Exception as error:
            codigo, _ = error_evaluacion(error)
            return jsonify(error="No se pudo revisar la redacción. Tu texto sigue intacto.", codigo=codigo), 502

    @app.post("/api/fase4/fijar")
    def fijar_evidencia_f4():
        d = request.get_json(silent=True) or {}
        with lock:
            try:
                s = recuperar()
            except KeyError as e:
                return jsonify(error=str(e)), 404
            if "revision" in d and d.get("revision") != s["revision"]:
                return jsonify(error="La sesión cambió. Actualiza la vista."), 409
            if s["ocupada"] or s["completada"]:
                return jsonify(error="La revisión está en curso o ya se completó."), 409
            nota = d.get("nota", "")
            if not isinstance(nota, str) or len(nota) > LIMITE_HALLAZGO:
                return jsonify(error=f"Escribe un hallazgo de hasta {LIMITE_HALLAZGO} caracteres."), 400
            nota = nota.strip()
            if not nota and (d.get("editar") or (evaluar and s["modo_sesion"] != "control")):
                return jsonify(error="Describe qué descubriste antes de guardar."), 400
            if d.get("editar"):
                guardada = next((e for e in s["evidencias"] if e["id"] == d["editar"]), None)
                if not guardada:
                    return jsonify(error="Hallazgo no encontrado."), 404
                if guardada["nota"] == nota:
                    return jsonify(estado=estado(s))
                guardada["nota"] = nota
                s["apoyo"] = None
                s["analysis_version"] += 1
                s["revision"] += 1
                s["resultado"] = None
                return jsonify(estado=estado(s))
            periodos = d.get("periodos_comparados")
            actual = s.get("analisis_actual")
            if not actual:
                return jsonify(error="Primero ejecuta un análisis para fijarlo como evidencia."), 400
            subvista = str(d.get("subvista") or "principal").strip()
            tipo_act = actual.get("tipo", "")
            vista_norm = (
                "ciclicidad" if (tipo_act == "temporal" and subvista == "heat") else
                "evolucion" if tipo_act == "temporal" else
                "dispersion" if tipo_act == "relacion" else
                tipo_act
            )
            ev_id = f"EV{s['analysis_version'] + 1}"
            evidencia = {
                "id": ev_id,
                **copy.deepcopy(actual),
                "subvista": subvista,
                "vista": vista_norm,
                "supuestos_revisados": bool(s["supuestos_revisados"]),
                "nota": nota,
                "consultas": marcas_consultadas(actual, d.get("marcas")),
            }
            if periodos is not None:
                if (tipo_act != "temporal" or not isinstance(periodos, list) or len(periodos) < 2
                        or any(not isinstance(p, str) for p in periodos) or len(set(periodos)) != len(periodos)):
                    return jsonify(error="Selecciona al menos dos periodos temporales distintos."), 400
                series = [actual]
                if actual.get("serie_secundaria"):
                    series.append(actual["serie_secundaria"])
                vistas = [{p["periodo"]: p for p in serie["grafico"]["puntos"] if p["n"]} for serie in series]
                if any(not any(p in vista for vista in vistas) for p in periodos):
                    return jsonify(error="Cada periodo debe tener registros en alguna de las series."), 400
                evidencia["comparacion_periodos"] = {"primero": periodos[0], "segundo": periodos[1],
                                                     "periodos": periodos}
                for serie, vista in zip(series, vistas):
                    prefijo = f"{serie['variable']}_" if len(series) > 1 else ""
                    if len(periodos) > 2:
                        medias = [vista[p]["media"] for p in periodos if p in vista]
                        if medias:
                            evidencia["cifras"][prefijo + "media_maxima_seleccion"] = max(medias)
                            evidencia["cifras"][prefijo + "media_minima_seleccion"] = min(medias)
                        continue
                    primero, segundo = (vista.get(p, {}) for p in periodos)
                    for clave in ("media", "mediana", "n"):
                        if clave in primero:
                            evidencia["cifras"][f"{prefijo}periodo_A_{clave}"] = primero[clave]
                        if clave in segundo:
                            evidencia["cifras"][f"{prefijo}periodo_B_{clave}"] = segundo[clave]
                        if clave in primero and clave in segundo:
                            evidencia["cifras"][f"{prefijo}diferencia_{clave}"] = round(segundo[clave] - primero[clave], 4)
            s["evidencias"].append(evidencia)
            s["apoyo"] = None
            s["analysis_version"] += 1
            s["completada"] = False
            s["evidencia_analitica"] = None
            s["resultado"] = None
            s["revision"] += 1
            return jsonify(estado=estado(s))

    @app.post("/api/fase4/quitar-evidencia")
    def quitar_evidencia_f4():
        d = request.get_json(silent=True) or {}
        with lock:
            try:
                s = recuperar()
            except KeyError as e:
                return jsonify(error=str(e)), 404
            if "revision" in d and d.get("revision") != s["revision"]:
                return jsonify(error="La sesión cambió. Actualiza la vista."), 409
            ev_id = d.get("id")
            if s["ocupada"] or s["completada"]:
                return jsonify(error="La revisión está en curso o ya se completó."), 409
            antes_len = len(s["evidencias"])
            s["evidencias"] = [e for e in s["evidencias"] if e["id"] != ev_id]
            if len(s["evidencias"]) == antes_len:
                return jsonify(error="Evidencia no encontrada."), 404
            s["apoyo"] = None
            s["analysis_version"] += 1
            s["completada"] = False
            s["evidencia_analitica"] = None
            s["resultado"] = None
            s["revision"] += 1
            return jsonify(estado=estado(s))

    @app.post("/api/fase4/accion")
    def accion_f4():
        d = request.get_json(silent=True) or {}
        with lock:
            try:
                s = recuperar()
            except KeyError as e:
                return jsonify(error=str(e)), 404
            if ("revision" in d and d.get("revision") != s["revision"]) or s["completada"]:
                return jsonify(error="La sesión cambió o la fase ya está confirmada."), 409
            accion = d.get("accion")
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
            s["eventos"].append(ev)
            s["apoyo"] = None
            s["apoyo_clave"] = None
            reg = _registro_trazas(app)
            if reg is not None:
                reg.registrar(
                    participant_id=s.get("participant_id", "anon"),
                    session_id=s["token"],
                    phase="F4",
                    task_id=s["tarea"],
                    opportunity_id=s["tarea"],
                    event_type=accion,
                    assistance_received=anterior,
                    assistance_next=s["motor"].nivel,
                    rule_applied=s["motor"].decision.get("regla", ""),
                    mode=s.get("modo_sesion", "entrenamiento"),
                )
            return jsonify(estado=estado(s))

    @app.post("/api/fase4/apoyo")
    def apoyo_f4():
        d = request.get_json(silent=True) or {}
        with lock:
            try:
                s = recuperar()
            except KeyError as e:
                return jsonify(error=str(e)), 404
            if s["ocupada"] or ("revision" in d and d.get("revision") != s["revision"]):
                return jsonify(error="La sesión cambió. Actualiza y reintenta."), 409
            grado = s["motor"].nivel
            clave = (grado, s["analysis_version"], s["revision"])
            if s["completada"] or grado == 1 or (grado != 4 and s.get("apoyo") and s.get("apoyo_clave") == clave):
                return jsonify(estado=estado(s))
            if grado == 3:
                try:
                    plan, avisos = preparar_analisis_plan(s)
                except ValueError as error:
                    return jsonify(error=str(error)), 422
                s["dirigido"] = {"plan": plan, "avisos": avisos, "indice": 0}
                siguiente_ejercicio(s)
                return jsonify(estado=estado(s))
            if grado == 4:
                try:
                    apoyo = prescribir_analisis(s)
                except ValueError as error:
                    return jsonify(error=str(error)), 422
                s["apoyo"] = apoyo
                s["ayudas"].append(copy.deepcopy(apoyo))
                s["motor"].exposicion_prescripcion = True
                reg = _registro_trazas(app)
                for k in HABILIDADES:
                    s["motor"].prescripcion_por_oportunidad.add((s["tarea"], k))
                    if reg is not None:
                        reg.registrar(participant_id=s.get("participant_id", "anon"), session_id=s["token"],
                                      phase="F4", task_id=s["tarea"], opportunity_id=s["tarea"],
                                      artifact_version=s["analysis_version"], skill_id=IDS_HABILIDADES[k],
                                      event_type="analisis_prescrito", assistance_received=4, assistance_next=4,
                                      prescription_exposure=True, mode=s["modo_sesion"])
                return jsonify(estado=estado(s))
            ctx = entrada_f4(s)
            ctx["criterios_pendientes"] = [
                k for k, v in (s.get("resultado") or {}).get("criterios", {}).items()
                if v.get("puntuacion") in (0, 1)
            ]
            cols = list(s["meta"]["todas"])
            s["ocupada"] = True
        try:
            if grado == 2 and orientar and (ctx["evidencias_fijadas"] or ctx["analisis_actual"]):
                apoyo = apoyo_local_fase4(s, grado)
                guias = orientar(ctx)
                if guias:
                    apoyo.update(origen="lightva_groq", orientaciones=guias)
                    if "actual" in guias:
                        apoyo["grafico"] = ctx["analisis_actual"]["titulo"]
            elif generar is not None:
                apoyo = validar_apoyo_fase4(generar(ctx), grado, cols)
                apoyo["origen"] = "lightva_groq"
            else:
                apoyo = apoyo_local_fase4(s, grado)
        except Exception as error:
            codigo, _ = error_evaluacion(error, "apoyo")
            app.logger.warning("Apoyo fase 4 (respaldo local): grado=%s codigo=%s", grado, codigo)
            with lock:
                apoyo = apoyo_local_fase4(s, grado)
        with lock:
            s["ocupada"] = False
            s["apoyo"] = apoyo
            s["apoyo_clave"] = clave
            s["ayudas"].append(copy.deepcopy(apoyo))
            return jsonify(estado=estado(s))

    @app.post("/api/fase4/seleccionar")
    def seleccionar_f4():
        d = request.get_json(silent=True)
        if not isinstance(d, dict) or type(d.get("indice")) is not int or d["indice"] not in range(4):
            return jsonify(error="Elige un hallazgo."), 400
        with lock:
            try:
                s = recuperar()
            except KeyError as error:
                return jsonify(error=str(error)), 404
            guia = s.get("apoyo") or {}
            dirigido = s.get("dirigido")
            if (not dirigido or s["ocupada"] or s["completada"] or s["motor"].nivel != 3
                    or not guia.get("id") or guia["id"] != d.get("id") or d.get("revision") != s["revision"]):
                return jsonify(error="Esta tarea ya no está activa."), 409
            i = d["indice"]
            if any(r["indice"] == i for r in guia["intentos"]):
                return jsonify(estado=estado(s))
            opcion, pista = dirigido["opciones"][i]
            acierto = pista is None
            intento = {"indice": i, "acierto": acierto, "pista": pista}
            guia["intentos"].append(intento)
            s["ayudas"].append({"tipo": "seleccion_hallazgo", "grado": 3, "paso": guia["paso"], **intento})
            reg = _registro_trazas(app)
            if reg is not None:
                reg.registrar(participant_id=s.get("participant_id", "anon"), session_id=s["token"],
                              phase="F4", task_id=s["tarea"], opportunity_id=s["tarea"],
                              event_type="seleccion_hallazgo", attempt_id=guia["id"] + "-" + str(len(guia["intentos"])),
                              response_text=opcion, validator_result="accepted" if acierto else "rejected",
                              validator_reason=pista or "", assistance_received=3, assistance_next=3,
                              mode=s["modo_sesion"])
            if acierto:
                ev = dirigido["plan"][dirigido["indice"]]
                ev.update(nota=opcion, origen="seleccion_guiada")
                dirigido["indice"] += 1
                if dirigido["indice"] == len(dirigido["plan"]):
                    guardar_analisis_asistido(s, dirigido["plan"], "seleccion_guiada")
                else:
                    s["revision"] += 1
                    siguiente_ejercicio(s)
                    s["apoyo"]["anterior"] = opcion
            return jsonify(estado=estado(s))

    @app.post("/api/fase4/evaluar")
    def evaluar_f4():
        d = request.get_json(silent=True) or {}
        try:
            intento = texto(d.get("intento"), 100)
        except ValueError:
            return jsonify(error="Falta identificar el intento de evaluación."), 400
        nota_raw = d.get("interpretacion")
        interpretacion = nota_raw.strip()[:4000] if isinstance(nota_raw, str) and nota_raw.strip() else None
        es_principal = d.get("es_tarea_principal", True) is not False
        with lock:
            try:
                s = recuperar()
            except KeyError as e:
                return jsonify(error=str(e)), 404
            if not s["evidencias"]:
                return jsonify(error="Fija al menos una evidencia analítica antes de evaluar."), 400
            if all(ev.get("nota") for ev in s["evidencias"]):
                interpretacion = "\n".join(f"{ev['id']} · {ev['nota']}" for ev in s["evidencias"])
            elif evaluar or not interpretacion:
                return jsonify(error="Completa la observación de cada hallazgo."), 400
            huella = hashlib.sha256(
                json.dumps({"i": interpretacion, "v": s["analysis_version"], "sup": s["supuestos_revisados"]}, sort_keys=True).encode()
            ).hexdigest()
            prev = s["respuestas"].get(intento)
            if prev:
                if prev["huella"] != huella:
                    return jsonify(error="Ese intento corresponde a otra respuesta."), 409
                return jsonify(prev["estado"])
            if s["ocupada"] or ("revision" in d and d.get("revision") != s["revision"]) or s["completada"]:
                return jsonify(error="La sesión cambió o la fase 4 ya fue confirmada."), 409
            if s["resultado"] and s["evaluaciones"][-1]["interpretacion"] == interpretacion:
                return jsonify(error="Ya revisaste estos hallazgos. Modifica una observación antes de volver a revisar."), 409
            ctx = entrada_f4(s)
            ctx["interpretacion_usuario"] = interpretacion
            s["ocupada"] = True
        try:
            if evaluar is not None:
                bruto = objeto(evaluar(interpretacion, ctx))
            else:
                bruto = evaluar_local_fase4(interpretacion, s)
            resultado = validar_evaluacion_fase4(bruto)
        except Exception as error:
            codigo, mensaje = error_evaluacion(error)
            app.logger.warning("Evaluación fase 4: codigo=%s tipo=%s http=%s proveedor=%s modelo=%s",
                               codigo, type(error).__name__, estado_http_proveedor(error),
                               codigo_respuesta_proveedor(error), getattr(error, "modelo_solicitado", None))
            if codigo == "proveedor_solicitud":
                mensaje = ("El servicio de IA rechazó la revisión. Tus hallazgos siguen guardados en esta sesión. "
                           "No se ha registrado un intento ni se ha cambiado tu nivel.")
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
                    phase="F4",
                    artifact_version=s["analysis_version"],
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
            s["evaluaciones"].append({"interpretacion": interpretacion, "evaluacion": resultado, "grado": grado})
            if completada:
                s["evidencia_analitica"] = {
                    "origen": "prescrito" if grado == 4 else "usuario",
                    "analysis_version": s["analysis_version"],
                    "dataset_version": s["dataset_version"],
                    "evidencias": copy.deepcopy(s["evidencias"]),
                    "interpretacion": interpretacion,
                    "objetivo": copy.deepcopy(s.get("objetivo")),
                }
            s["revision"] += 1
            resp = estado(s)
            s["respuestas"][intento] = {"huella": huella, "estado": resp}
            return jsonify(resp)
