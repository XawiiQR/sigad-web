"""Resúmenes visuales de calidad calculados localmente, sin modificar datos."""
import numpy as np
import pandas as pd


def referencias(serie):
    validos = pd.Series(serie, dtype='float64').dropna()
    if validos.empty:
        return None
    q1, q3 = validos.quantile([.25, .75])
    return {'media': float(validos.mean()), 'q1': float(q1), 'q3': float(q3),
            'inferior': float(q1 - 1.5 * (q3 - q1)),
            'superior': float(q3 + 1.5 * (q3 - q1)), 'n': len(validos)}


def resumen_calidad(explorador, variable):
    if variable not in explorador.df.columns:
        raise ValueError('Variable inexistente.')
    df = explorador.df
    numerica = variable in explorador.numericas
    valores = explorador.numerica(variable) if numerica else df[variable]
    faltantes = valores.isna()
    limites = None
    atipicos = pd.Series(False, index=df.index)
    if numerica and valores.notna().any():
        q1, q3 = valores.dropna().quantile([.25, .75])
        limites = {'inferior': float(q1 - 1.5 * (q3 - q1)), 'superior': float(q3 + 1.5 * (q3 - q1))}
        atipicos = valores.lt(limites['inferior']) | valores.gt(limites['superior'])
    fechas = explorador.fechas
    datos = pd.DataFrame({'fecha': fechas.to_numpy(), 'falta': faltantes.to_numpy(),
                          'valor': valores.to_numpy() if numerica else np.full(len(df), np.nan)})
    bandas = []
    temporal = fechas.notna().any()
    sin_fecha = int(fechas.isna().sum()) if temporal else 0
    if temporal:
        fechas_validas = datos.dropna(subset=['fecha']).set_index('fecha')
        span = (fechas_validas.index.max().year - fechas_validas.index.min().year) * 12 + 1
        frecuencia = 'MS' if span <= 60 else 'YS'
        for inicio, g in fechas_validas.resample(frecuencia):
            bandas.append({'etiqueta': inicio.strftime('%Y-%m' if frecuencia == 'MS' else '%Y'),
                          'total': len(g), 'faltantes': int(g.falta.sum()),
                          'media': float(g.valor.mean()) if g.valor.notna().any() else None})
    elif len(df):
        for indices in np.array_split(np.arange(len(df)), min(40, len(df))):
            if not len(indices):
                continue
            g = datos.iloc[indices]
            bandas.append({'etiqueta': f'Registros {indices[0]+1}–{indices[-1]+1}', 'total': len(g),
                          'faltantes': int(g.falta.sum()),
                          'media': float(g.valor.mean()) if g.valor.notna().any() else None})
    puntos = []
    if numerica:
        for mascara in (atipicos, valores.notna() & ~atipicos):
            indices = np.flatnonzero(mascara.to_numpy())
            indices = indices[np.linspace(0, len(indices)-1, min(60, len(indices)), dtype=int)] if len(indices) else []
            for i in indices:
                puntos.append({'fila': int(i), 'valor': float(valores.iloc[i]),
                               'atipico': bool(atipicos.iloc[i]),
                               'fecha': fechas.iloc[i].isoformat() if pd.notna(fechas.iloc[i]) else None})
    ref_periodos = referencias([b['media'] for b in bandas]) if numerica else None
    for banda in bandas:
        banda['atipico_media'] = bool(ref_periodos and banda['media'] is not None and
                                     (banda['media'] < ref_periodos['inferior'] or
                                      banda['media'] > ref_periodos['superior']))
    return {'variable': variable, 'numerica': numerica, 'total': len(df),
            'faltantes': int(faltantes.sum()), 'disponibles': int((~faltantes).sum()),
            'atipicos': int(atipicos.sum()), 'limites': limites, 'bandas': bandas,
            'temporal': bool(temporal), 'sin_fecha': sin_fecha, 'puntos': puntos,
            'referencias_registros': referencias(valores) if numerica else None,
            'referencias_periodos': ref_periodos,
            'periodos_atipicos': sum(b['atipico_media'] for b in bandas),
            'nota': 'La línea representa medias por periodo del archivo; no es una interpolación. Los periodos sin registros se distinguen de las celdas vacías.',
            'nota_puntos': 'Hasta 60 candidatos y 60 valores habituales, espaciados por filas. El criterio IQR identifica candidatos, no demuestra errores.'}


def detalle_calidad(explorador, variable, fila):
    if variable not in explorador.numericas or not 0 <= fila < len(explorador.df):
        raise ValueError('Observación no válida.')
    df = explorador.df
    indices = np.arange(len(df))
    if 'station' in df.columns and pd.notna(df['station'].iloc[fila]):
        indices = indices[df['station'].eq(df['station'].iloc[fila]).to_numpy()]
    posicion = int(np.flatnonzero(indices == fila)[0])
    vecinos = indices[max(0, posicion-2):posicion+3]
    valores = explorador.numerica(variable)
    return {'fila': fila, 'variable': variable, 'nota': 'Registros vecinos en el orden del archivo; se conserva la misma estación cuando existe.',
            'registros': [{'fila': int(i), 'valor': float(valores.iloc[i]) if pd.notna(valores.iloc[i]) else None,
                           'fecha': explorador.fechas.iloc[i].isoformat() if pd.notna(explorador.fechas.iloc[i]) else None,
                           'estacion': str(df['station'].iloc[i]) if 'station' in df.columns and pd.notna(df['station'].iloc[i]) else None}
                          for i in vecinos]}


def _serie_valida(explorador, col):
    if col in explorador.numericas:
        return explorador.numerica(col)
    return explorador.df[col]


def resumen_cobertura_conjunta(explorador, variables):
    """Calcula cobertura conjunta (pares/registros completos) por periodo sin modificar datos."""
    df = explorador.df
    cols = [v for v in dict.fromkeys(variables) if v in df.columns]
    if not cols:
        raise ValueError('Se requiere al menos una variable existente.')

    validas = pd.DataFrame({c: _serie_valida(explorador, c).notna().to_numpy() for c in cols})
    conjunta = validas.all(axis=1)
    faltantes_col = {c: int((~validas[c]).sum()) for c in cols}
    total = int(len(df))
    pares_total = int(conjunta.sum())

    fechas = explorador.fechas
    temporal = bool(fechas.notna().any())
    sin_fecha = int(fechas.isna().sum()) if temporal else 0
    bandas = []

    if temporal and total:
        tabla = validas.copy()
        tabla['__ok__'] = conjunta.to_numpy()
        tabla['__fecha__'] = fechas.to_numpy()
        con_fecha = tabla.dropna(subset=['__fecha__']).set_index('__fecha__')
        span_meses = ((con_fecha.index.max().year - con_fecha.index.min().year) * 12
                      + (con_fecha.index.max().month - con_fecha.index.min().month) + 1)
        if span_meses <= 12:
            freq = 'MS'
        elif span_meses <= 60:
            freq = 'QS'
        else:
            freq = 'YS'
        for inicio, g in con_fecha.resample(freq):
            n = int(len(g))
            if freq == 'MS':
                etiqueta = inicio.strftime('%Y-%m')
            elif freq == 'QS':
                trimestre = (inicio.month - 1) // 3 + 1
                etiqueta = f'{inicio.year}-T{trimestre}'
            else:
                etiqueta = inicio.strftime('%Y')
            ok_n = int(g['__ok__'].sum())
            pct = round(ok_n / n * 100, 1) if n else 0.0
            bandas.append({
                'etiqueta': etiqueta, 'total': n, 'pares_validos': ok_n,
                'porcentaje_validos': pct,
                'faltantes': {c: int((~g[c]).sum()) for c in cols},
            })
    elif total:
        n_bloques = min(8, total)
        for indices in np.array_split(np.arange(total), n_bloques):
            if not len(indices):
                continue
            g = validas.iloc[indices]
            ok_n = int(conjunta.iloc[indices].sum())
            n = int(len(indices))
            bandas.append({
                'etiqueta': f'{indices[0]+1}–{indices[-1]+1}', 'total': n,
                'pares_validos': ok_n, 'porcentaje_validos': round(ok_n / n * 100, 1),
                'faltantes': {c: int((~g[c]).sum()) for c in cols},
            })

    periodo_critico = None
    con_datos = [(i, b) for i, b in enumerate(bandas) if b['total'] > 0 and b['porcentaje_validos'] < 100.0]
    if con_datos:
        periodo_critico = min(con_datos, key=lambda par: (par[1]['porcentaje_validos'], -sum(par[1]['faltantes'].values())))[0]

    return {
        'variables': cols, 'total': total, 'pares_validos': pares_total,
        'porcentaje_validos': round(pares_total / total * 100, 1) if total else 0.0,
        'faltantes_por_variable': faltantes_col, 'temporal': temporal,
        'sin_fecha': sin_fecha, 'bandas': bandas, 'periodo_critico': periodo_critico,
    }


def vista_previa_analisis(explorador, variables):
    """Muestra compacta para el paso 1 de Plan (Análisis), calculada sin alterar el CSV."""
    df = explorador.df
    cols = [v for v in dict.fromkeys(variables) if v in df.columns]
    medidas = [v for v in cols if v in explorador.numericas]
    categorias = [v for v in cols if v not in explorador.numericas and explorador.roles.get(v) == 'categoria']

    dispersion = None
    if len(medidas) >= 2:
        x_col, y_col = (medidas[1], medidas[0]) if medidas[1].upper() == 'TEMP' else (medidas[0], medidas[1])
        pares = pd.DataFrame({'x': explorador.numerica(x_col), 'y': explorador.numerica(y_col)}).dropna()
        if len(pares) >= 2:
            idx = np.linspace(0, len(pares) - 1, min(45, len(pares)), dtype=int)
            muestra = pares.iloc[idx]
            corr = None
            if len(pares) >= 3 and pares['x'].std() > 0 and pares['y'].std() > 0:
                val_corr = float(pares['x'].corr(pares['y']))
                if np.isfinite(val_corr):
                    corr = round(val_corr, 3)
            dispersion = {
                'x_var': x_col, 'y_var': y_col, 'total_pares': int(len(pares)),
                'correlacion': corr,
                'puntos': [{'x': round(float(r.x), 3), 'y': round(float(r.y), 3)} for r in muestra.itertuples()],
            }

    fechas = explorador.fechas
    estacional = None
    evolucion = None
    ciclicidad = None
    if fechas.notna().any() and medidas:
        datos_t = pd.DataFrame({'fecha': fechas})
        for m in medidas[:2]:
            datos_t[m] = explorador.numerica(m)
        datos_t = datos_t.dropna(subset=['fecha'])
        if not datos_t.empty:
            meses_unicos = datos_t['fecha'].dt.month.nunique()
            if meses_unicos >= 4:
                mapa_est = {12: 'Invierno', 1: 'Invierno', 2: 'Invierno',
                            3: 'Primavera', 4: 'Primavera', 5: 'Primavera',
                            6: 'Verano', 7: 'Verano', 8: 'Verano',
                            9: 'Otoño', 10: 'Otoño', 11: 'Otoño'}
                datos_t['estacion'] = datos_t['fecha'].dt.month.map(mapa_est)
                grupos = []
                for nombre in ('Invierno', 'Primavera', 'Verano', 'Otoño'):
                    g = datos_t[datos_t['estacion'] == nombre]
                    if g.empty:
                        continue
                    vals = {m: round(float(g[m].mean()), 2) if g[m].notna().any() else None for m in medidas[:2]}
                    grupos.append({'etiqueta': nombre, 'valores': vals})
                if len(grupos) >= 2:
                    estacional = {'variables': medidas[:2], 'grupos': grupos}

                nombres_mes = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic']
                datos_t['mes'] = datos_t['fecha'].dt.month
                datos_t['hora'] = datos_t['fecha'].dt.hour
                datos_t['anio'] = datos_t['fecha'].dt.year
                principal_c = medidas[0]
                if datos_t['hora'].nunique() >= 4:
                    # Mapa de calor Mes × Hora (igual que el visual analytics de ciclicidad en F1)
                    agg_mh = (
                        datos_t.dropna(subset=[principal_c])
                        .groupby(['mes', 'hora'])[principal_c]
                        .agg(['mean', 'count'])
                    )
                    celdas = [
                        {'mes': int(m), 'hora': int(h), 'valor': round(float(r['mean']), 2), 'n': int(r['count'])}
                        for (m, h), r in agg_mh.iterrows()
                    ]
                    if celdas:
                        vals_c = [c['valor'] for c in celdas]
                        ciclicidad = {
                            'tipo': 'heatmap',
                            'variable': principal_c,
                            'variables': medidas[:2],
                            'meses': nombres_mes,
                            'min': min(vals_c),
                            'max': max(vals_c),
                            'celdas': celdas,
                        }
                else:
                    # Sin variación horaria: superponer curvas por año para comprobar repetición cíclica
                    series_anios = []
                    todos_vals = []
                    for anio, g_a in datos_t.groupby('anio'):
                        pts = []
                        for mes_num in range(1, 13):
                            gm = g_a[g_a['mes'] == mes_num][principal_c].dropna()
                            val = round(float(gm.mean()), 2) if not gm.empty else None
                            if val is not None:
                                todos_vals.append(val)
                            pts.append({'etiqueta': nombres_mes[mes_num - 1], 'valor': val})
                        if any(p['valor'] is not None for p in pts):
                            series_anios.append({'anio': int(anio), 'puntos': pts})
                    if series_anios and todos_vals:
                        ciclicidad = {
                            'tipo': 'anios',
                            'variable': principal_c,
                            'variables': medidas[:2],
                            'meses': nombres_mes,
                            'min': min(todos_vals),
                            'max': max(todos_vals),
                            'series': series_anios[:6],
                        }

            serie_t = datos_t.set_index('fecha')
            span = ((serie_t.index.max().year - serie_t.index.min().year) * 12
                    + (serie_t.index.max().month - serie_t.index.min().month) + 1)
            freq = 'MS' if span <= 16 else 'QS' if span <= 60 else 'YS'
            puntos_ev = []
            principal = medidas[0]
            for inicio, g in serie_t[[principal]].resample(freq):
                if g[principal].notna().any():
                    etiq = inicio.strftime('%Y-%m') if freq == 'MS' else (
                        f'{inicio.year}-T{(inicio.month - 1) // 3 + 1}' if freq == 'QS' else inicio.strftime('%Y'))
                    puntos_ev.append({'etiqueta': etiq, 'valor': round(float(g[principal].mean()), 2)})
            if len(puntos_ev) >= 2:
                evolucion = {'variable': principal, 'puntos': puntos_ev[:16]}

    distribucion = None
    if medidas:
        s_dist = explorador.numerica(medidas[0]).dropna()
        if len(s_dist) >= 2 and float(s_dist.max() - s_dist.min()) > 0:
            counts, edges = np.histogram(s_dist.to_numpy(dtype=float), bins=min(12, max(4, int(np.sqrt(len(s_dist))))))
            distribucion = {
                'variable': medidas[0],
                'media': round(float(s_dist.mean()), 2),
                'mediana': round(float(s_dist.median()), 2),
                'barras': [
                    {'desde': round(float(edges[i]), 2), 'hasta': round(float(edges[i + 1]), 2), 'n': int(counts[i])}
                    for i in range(len(counts))
                ],
            }

    comparacion = None
    if categorias and medidas:
        cat, med = categorias[0], medidas[0]
        tabla_c = pd.DataFrame({'cat': df[cat].astype('string'), 'val': explorador.numerica(med)}).dropna()
        if not tabla_c.empty:
            res = tabla_c.groupby('cat')['val'].agg(['mean', 'count']).sort_values('count', ascending=False).head(8)
            comparacion = {
                'categoria': cat, 'medida': med,
                'grupos': [{'etiqueta': str(k), 'valor': round(float(r['mean']), 2), 'n': int(r['count'])}
                           for k, r in res.iterrows()],
            }

    return {
        'medidas': medidas, 'categorias': categorias,
        'dispersion': dispersion, 'estacional': estacional,
        'ciclicidad': ciclicidad, 'evolucion': evolucion,
        'distribucion': distribucion, 'comparacion': comparacion,
    }
