/* Fase 2 · Plan (Versión 3): 4 pasos ligeros (Análisis -> Faltantes -> Atípicos -> Escalas y fecha)
 * con evidencia visual real, LightVA graduado por niveles y motor BKT independiente. */
window.SigadPhase2 = class {
  constructor(host, interaction, api, callbacks) {
    this.host = host;
    this.interaction = interaction;
    this.api = api;
    this.callbacks = callbacks;
    this.busy = false;
    this.destroyed = false;
    this.step = 0;
    this.selectedVars = [];
    this.panorama = null;
    this.quality = null;
    this.qualityCache = {};
    this.qualityDetail = null;
    this.outlierVar = null;
    this.selectedBand = null;
    this.routeIndex = 0;
    this.note = '';
    this.error = '';
    this.llmLoading = false;
    this.llmError = '';
    this.manualModeN3 = false;
    this.pending = null;
    this.finishedEmitted = false;
    this._neighborReq = 0;
    this.activeAnalisisPreview = '';
    this.varsDrawerOpen = false;
    this.focusStep = 1;
    this.interactedStep = 0;
    this.choices = { analisis: [], faltantes: '', atipicos: '', escalas: '' };
  }

  shortLabel(op) {
    const map = {
      ciclicidad: 'Ciclos (Mes × Hora)',
      estacional: 'Por temporada',
      evolucion: 'Evolución temporal',
      dispersion: 'Dispersión + correlación',
      comparacion: 'Comparar categorías',
      distribucion: 'Distribución e IQR',
      descriptivo: 'Resumen descriptivo',
      causal: 'Demostrar causalidad',
      revisar_faltantes: 'Revisar patrón e imputar',
      excluir_faltantes: 'Usar solo completos',
      imputar: 'Imputar en Datos',
      trampa_cero: 'Rellenar con 0',
      trampa_eliminar_col: 'Borrar columna entera',
      trampa_ignorar_falt: 'Ignorar sin revisar',
      trampa_borrar_filas_temp: 'Borrar filas vacías',
      sin_faltantes: 'Conservar registros',
      verificar_huecos: 'Revisar huecos',
      verificar_codigos: 'Revisar códigos ocultos',
      no_aplica_iqr: 'Revisar categorías raras',
      trampa_iqr_cat: 'Aplicar IQR a categorías',
      trampa_borrar_cat: 'Borrar categorías raras',
      trampa_ignorar_cat: 'Ignorar etiquetas',
      revisar_atipicos: 'Revisar vecinos antes de decidir',
      conservar_atipicos: 'Conservar picos',
      evaluar_recorte: 'Evaluar recorte IQR',
      trampa_borrar: 'Borrar todo extremo IQR',
      trampa_media_atip: 'Reemplazar por la media',
      trampa_ignorar_atip: 'Ignorar extremos',
      sin_atipicos: 'Conservar valores',
      verificar_rango: 'Verificar rango',
      revisar_categorias: 'Conservar categorías',
      trampa_codificar: 'Codificar 0–1',
      conservar_unidades: this.hasSeparateDateCols() ? 'Conservar unidades + fecha' : 'Conservar unidades',
      evaluar_escalado: this.hasSeparateDateCols() ? 'Evaluar escala 0–1 + fecha' : 'Evaluar escala 0–1',
      trampa_escalar: 'Normalizar todo 0–1',
      trampa_solo_anio: 'Usar solo el año',
      trampa_sin_fecha: 'Dejar fechas sin unir',
      construir_datetime: 'Unir fecha (datetime)',
    };
    return map[op.id] || op.titulo;
  }

  orientacionReflexivaN2(st) {
    const cob = this.panorama?.cobertura_conjunta;
    const q = this.quality;
    const varsTxt = this.selectedVars.join(' y ');
    if (st.id === 'analisis') {
      return `Mira tu pregunta abajo y el gráfico a la izquierda (${varsTxt}). Recuerda que son datos observacionales (no prueban causas): ¿qué gráfico muestra directamente el patrón que pregunta tu objetivo?`;
    }
    if (st.id === 'faltantes') {
      const totalF = cob ? Object.values(cob.faltantes_por_variable || {}).reduce((a, b) => a + b, 0) : 0;
      const pct = cob ? (100 - cob.porcentaje_validos).toFixed(1) : '0';
      return `Mira el gráfico de cobertura (${totalF.toLocaleString('es-PE')} vacíos · ${pct}%). Pregúntate: ¿qué pasaría con tus resultados si metes ceros falsos, borras toda la columna o los ignoras sin revisar?`;
    }
    if (st.id === 'atipicos') {
      const n = q?.numerica ? (q.atipicos || 0) : 0;
      return `Pulsa un punto naranja en el gráfico de la izquierda (${n.toLocaleString('es-PE')} extremos IQR) y observa sus vecinos: si los valores suben de forma gradual, ¿son errores o episodios reales?`;
    }
    if (this.hasSeparateDateCols() && this.numericSelected().length < 2) {
      return 'Observa la tabla temporal a la izquierda: la fecha viene partida en columnas numéricas. ¿Qué pasaría con tus gráficos si normalizas esas columnas entre 0 y 1 o descartas mes y hora?';
    }
    return 'Compara las magnitudes en el gráfico a la izquierda: pregúntate si tu análisis necesita conservar las unidades originales o comparar escalas sin alterar fechas.';
  }

  consecuenciaN2(opId) {
    const mapa = {
      causal: 'Piensa en la consecuencia: este CSV es observacional, no un experimento controlado. ¿Puedes probar causa y efecto solo con estos registros?',
      trampa_cero: 'Piensa en la consecuencia: rellenar vacíos con 0 crea mediciones falsas y baja artificialmente el promedio.',
      trampa_eliminar_col: 'Piensa en la consecuencia: si eliminas la columna entera por unos pocos vacíos, pierdes la variable clave de tu pregunta.',
      trampa_ignorar_falt: 'Piensa en la consecuencia: ignorar los vacíos te impide saber si algún periodo clave quedó sin cobertura.',
      trampa_borrar: 'Piensa en la consecuencia: borrar todo extremo IQR sin mirar sus vecinos puede eliminar episodios reales importantes.',
      trampa_media_atip: 'Piensa en la consecuencia: reemplazar picos por la media borra los episodios reales y distorsiona la dispersión.',
      trampa_ignorar_atip: 'Piensa en la consecuencia: si ignoras los extremos sin verificar, podrías dejar errores de sensor sin detectar.',
      trampa_iqr_cat: 'Piensa en la consecuencia: el rango intercuartílico (IQR) solo funciona con números, no con etiquetas de texto.',
      trampa_borrar_cat: 'Piensa en la consecuencia: borrar categorías pequeñas sin revisarlas puede ocultar subgrupos reales.',
      trampa_ignorar_cat: 'Piensa en la consecuencia: sin revisar etiquetas podrías tener categorías duplicadas por errores de escritura.',
      trampa_escalar: 'Piensa en la consecuencia: normalizar fechas o todas las columnas entre 0 y 1 destruye el calendario y las unidades reales.',
      trampa_solo_anio: 'Piensa en la consecuencia: si dejas solo el año y descartas mes y hora, pierdes el detalle que pide tu pregunta.',
      trampa_sin_fecha: 'Piensa en la consecuencia: sin unir año, mes, día y hora, el eje temporal no se ordena correctamente.',
      trampa_codificar: 'Piensa en la consecuencia: convertir categorías en números 0–1 inventa un orden matemático que no existe.',
    };
    return mapa[opId] || '';
  }

  stepMetricBadge(st) {
    const cob = this.panorama?.cobertura_conjunta;
    const q = this.quality;
    if (st.id === 'analisis') {
      const n = Array.isArray(this.choices.analisis) ? this.choices.analisis.length : 0;
      return n ? `${n} elegido${n > 1 ? 's' : ''}` : 'Elige 1 o más';
    }
    if (st.id === 'faltantes' && cob) {
      const total = Object.values(cob.faltantes_por_variable || {}).reduce((a, b) => a + b, 0);
      return `${total.toLocaleString('es-PE')} vacíos · ${cob.porcentaje_validos}% válidos`;
    }
    if (st.id === 'atipicos' && q?.numerica) {
      return `${(q.atipicos || 0).toLocaleString('es-PE')} extremos IQR`;
    }
    if (st.id === 'escalas') {
      return this.hasSeparateDateCols() ? 'Fecha separada' : `${this.numericSelected().length} medidas`;
    }
    return '';
  }

  async request(path, body) {
    return this.api(`/api/fase2/${path}`, {
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers: {
        'Content-Type': 'application/json',
        'X-SiGAD-Session': sessionStorage.getItem('sigad_fase1_sesion') || '',
        ...(this.session ? { 'X-SiGAD-Phase2': this.session.sesion } : {}),
      },
    });
  }

  el(tag, text, className) {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (className) n.className = className;
    return n;
  }

  svgEl(tag, attrs = {}, text) {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, String(v)));
    if (text != null) n.textContent = text;
    return n;
  }

  btn(text, handler, className = 'f2v3-btn') {
    const b = this.el('button', text, className);
    b.type = 'button';
    b.disabled = this.busy;
    b.addEventListener('click', handler);
    return b;
  }

  stopClock() { clearTimeout(this.clock); this.clock = null; }
  startClock() { this.stopClock(); }
  destroy() {
    this.destroyed = true;
    this.stopClock();
    this.host?.classList.remove('phase1-host', 'phase2-host', 'f2v3-host');
    this.host = null;
  }

  async mount() {
    this.session = await this.request('sesion', {});
    if (this.destroyed) return;
    this.sample = await this.request('muestra');
    if (this.destroyed) return;

    const allCols = this.session.contexto.variables.map(v => v.columna);
    const saved = (this.session.borrador?.variables || []).filter(v => allCols.includes(v));
    const fromObj = (this.session.contexto.objetivo?.variables || []).filter(v => allCols.includes(v));
    const measures = this.session.contexto.variables.filter(v => v.rol === 'medida').map(v => v.columna);
    this.selectedVars = saved.length ? saved : (fromObj.length ? fromObj : measures.slice(0, 2));
    if (!this.selectedVars.length) this.selectedVars = allCols.slice(0, 1);

    this.host.classList.add('phase1-host', 'phase2-host', 'f2v3-host');
    await this.loadVisualData();
    if (this.destroyed) return;
    if (!this.session.completada) {
      if (this.session.motor.nivel === 4) {
        await this.adoptPrescribedPlan();
      } else if (this.session.motor.nivel >= 2 && !this.session.apoyo) {
        await this.fetchLightVASupport();
      }
    }
    if (!this.destroyed) this.render();
  }

  numericSelected() {
    const measures = new Set(this.session.contexto.variables.filter(v => v.rol === 'medida').map(v => v.columna));
    const picked = this.selectedVars.filter(v => measures.has(v));
    return picked.length ? picked : [...measures].slice(0, 2);
  }

  temporalColumns() {
    return this.session.contexto.variables.filter(v => v.rol === 'tiempo').map(v => v.columna);
  }

  hasSeparateDateCols() {
    const t = new Set(this.temporalColumns().map(c => c.toLowerCase()));
    return ['year', 'month', 'day'].every(k => t.has(k));
  }

  async loadVisualData() {
    const query = this.selectedVars.map(v => `variables=${encodeURIComponent(v)}`).join('&');
    try {
      this.panorama = await this.request(`panorama?${query}`);
    } catch (err) {
      this.error = err.message;
      this.panorama = null;
    }
    if (this.destroyed) return;
    const nums = this.numericSelected();
    if (!nums.includes(this.outlierVar)) this.outlierVar = nums[0] || this.selectedVars[0] || null;
    this.selectedBand = null;
    this.qualityDetail = null;
    await this.loadOutlierQuality();
  }

  async loadOutlierQuality() {
    if (!this.outlierVar) { this.quality = null; return; }
    const col = this.outlierVar;
    try {
      const data = this.qualityCache[col] || await this.request(`calidad?variable=${encodeURIComponent(col)}`);
      this.qualityCache[col] = data;
      if (this.outlierVar === col && !this.destroyed) {
        this.quality = data;
        this.qualityDetail = null;
        if (this.session.motor.nivel >= 3 && data.numerica) {
          const cand = data.puntos.find(p => p.atipico);
          if (cand) await this.fetchNeighbors(col, cand.fila, true);
        }
      }
    } catch (err) {
      if (!this.destroyed) this.error = err.message;
    }
  }

  async fetchNeighbors(variable, fila, silent = false) {
    const reqId = ++this._neighborReq || (this._neighborReq = 1);
    try {
      const detail = await this.request(`calidad?variable=${encodeURIComponent(variable)}&fila=${fila}`);
      if (!this.destroyed && reqId === this._neighborReq) {
        this.qualityDetail = detail;
        if (!silent) this.render();
      }
    } catch (err) {
      if (!silent && !this.destroyed) { this.error = err.message; this.render(); }
    }
  }

  stepConfigs() {
    const c = this.session.contexto;
    const va = this.panorama?.vista_analisis || {};
    const cob = this.panorama?.cobertura_conjunta;
    const q = this.quality;
    const varsLabel = this.selectedVars.join(' y ');
    const totalFalt = cob ? Object.values(cob.faltantes_por_variable || {}).reduce((a, b) => a + b, 0) : 0;
    const criticalBand = cob && cob.periodo_critico != null ? cob.bandas[cob.periodo_critico] : null;
    const outlierCount = q?.numerica ? (q.atipicos || 0) : 0;
    const hasSplitDate = this.hasSeparateDateCols();

    // Paso 1: Enfoque de Análisis generado dinámicamente según los datos reales y el Goal confirmado
    const analisisOpciones = [];
    const goalTexto = (c.objetivo?.pregunta || '').toLowerCase();
    const goalVista = c.objetivo?.contexto?.vista || '';
    const sugiereCiclo = goalVista === 'ciclicidad' || /c[ií]clic|estacion|temporad|mes|hora/.test(goalTexto);
    const sugiereEvol = goalVista === 'evolucion' || /evoluc|tendenc|cambia.*tiempo|periodo|20\d{2}/.test(goalTexto);

    if (va.ciclicidad && (sugiereCiclo || va.ciclicidad.variables.length >= 2)) {
      const esHeat = va.ciclicidad.tipo === 'heatmap';
      analisisOpciones.push({
        id: 'ciclicidad',
        titulo: esHeat
          ? `Mapa de calor cíclico (Mes × Hora) de ${va.ciclicidad.variables.join(' y ')}`
          : `Comparar ciclos mensuales por año de ${va.ciclicidad.variables.join(' y ')}`,
        desc: esHeat
          ? 'Muestra en qué horas del día y meses del año se repiten picos o mínimos.'
          : 'Superpone cada año de enero a diciembre para comprobar si el patrón se repite.',
        impacto: 'Requiere fecha/hora organizada (datetime) y revisar huecos por periodo',
      });
    }
    if (va.estacional) {
      analisisOpciones.push({
        id: 'estacional',
        titulo: `Comparar ${va.estacional.variables.join(' y ')} por temporada (estacionalidad)`,
        desc: 'Contrasta Invierno, Primavera, Verano y Otoño para ver si suben o bajan juntas.',
        impacto: 'Requiere construir datetime y revisar faltantes por temporada',
      });
    }
    if (va.evolucion && (sugiereEvol || analisisOpciones.length < 2)) {
      analisisOpciones.push({
        id: 'evolucion',
        titulo: `Explorar la evolución temporal de ${va.evolucion.variable}`,
        desc: 'Observa tendencias, picos y cambios a lo largo de los periodos registrados.',
        impacto: `${va.evolucion.puntos.length} periodos con mediciones`,
      });
    }
    if (va.dispersion) {
      const { x_var, y_var, total_pares, correlacion } = va.dispersion;
      analisisOpciones.push({
        id: 'dispersion',
        titulo: `Gráfico de dispersión (${x_var} vs ${y_var}) + Pearson y Spearman`,
        desc: 'Evalúa la forma, fuerza y dirección de la asociación entre ambas medidas.',
        impacto: correlacion != null ? `${total_pares.toLocaleString('es-PE')} pares válidos · r ≈ ${correlacion}` : `${total_pares.toLocaleString('es-PE')} pares válidos`,
      });
    }
    if (va.comparacion) {
      analisisOpciones.push({
        id: 'comparacion',
        titulo: `Comparar ${va.comparacion.medida} entre categorías de ${va.comparacion.categoria}`,
        desc: 'Contrasta promedios, medianas y balance de conteos entre grupos disponibles.',
        impacto: `${va.comparacion.grupos.length} grupos observables`,
      });
    }
    if (va.distribucion) {
      analisisOpciones.push({
        id: 'distribucion',
        titulo: `Analizar distribución, mediana e IQR de ${va.distribucion.variable}`,
        desc: 'Inspecciona forma, asimetría y efecto de valores extremos antes de resumir.',
        impacto: `Media ${va.distribucion.media} · Mediana ${va.distribucion.mediana}`,
      });
    }
    if (!analisisOpciones.length) {
      analisisOpciones.push({
        id: 'descriptivo',
        titulo: `Describir la distribución y frecuencias de ${varsLabel}`,
        desc: 'Caracteriza los valores disponibles con resúmenes y gráficos descriptivos.',
        impacto: `${c.filas.toLocaleString('es-PE')} registros en el archivo`,
      });
    }

    analisisOpciones.push({
      id: 'causal',
      titulo: `Demostrar causalidad directa entre ${varsLabel}`,
      desc: 'Busca probar causa y efecto únicamente a partir de este archivo.',
      impacto: 'No viable: son datos observacionales, solo permiten asociación',
      trampa: true,
    });

    // Perfil dinámico de las variables seleccionadas (adaptable a cualquier CSV)
    const rolesMap = Object.fromEntries((c.variables || []).map(v => [v.columna, v.rol]));
    const numSel = this.selectedVars.filter(v => rolesMap[v] === 'medida');
    const catSel = this.selectedVars.filter(v => rolesMap[v] === 'categoria');
    const hasTime = Boolean(c.temporal?.disponible || this.temporalColumns().length > 0);
    const hasTextDate = hasTime && !hasSplitDate;
    const hasMultiMeasures = numSel.length >= 2;
    const hasNullsNum = numSel.some(v => (c.faltantes?.[v] || 0) > 0);
    const hasNullsCat = catSel.some(v => (c.faltantes?.[v] || 0) > 0);

    // Relación real de rangos entre medidas seleccionadas (si hay 2+)
    let ratioRangos = null;
    if (hasMultiMeasures) {
      const rangos = numSel.map(v => c.escalas?.[v]?.rango).filter(r => typeof r === 'number' && r > 0);
      if (rangos.length >= 2) {
        ratioRangos = Number((Math.max(...rangos) / Math.min(...rangos)).toFixed(1));
      }
    }

    // Paso 2: Faltantes adaptado dinámicamente al tipo de variables y cobertura del CSV
    const metodoImputTxt = hasNullsNum && hasNullsCat
      ? 'mediana/media (numéricas) o moda (categóricas)'
      : hasNullsCat
        ? 'la moda o una categoría «Desconocido»'
        : 'mediana o media verificando que no distorsione la distribución';

    // Paso 2: Faltantes (1 decisión óptima según el CSV + 3 errores típicos de novatos, en orden balanceado)
    const pctFalt = cob ? (100 - cob.porcentaje_validos) : 0;
    const optFaltId = (!hasTime && pctFalt < 3) ? 'excluir_faltantes' : 'revisar_faltantes';
    const faltantesOpciones = totalFalt > 0 ? [
      hasNullsNum ? {
        id: 'trampa_cero',
        titulo: 'Rellenar automáticamente todos los vacíos con 0',
        desc: 'Reemplaza cada celda vacía por cero sin revisar el significado físico de la variable.',
        impacto: 'Riesgo: distorsiona promedios y crea mediciones falsas',
        trampa: true,
      } : {
        id: 'trampa_eliminar_col',
        titulo: 'Eliminar por completo cualquier columna que tenga algún vacío',
        desc: 'Descarta la variable entera aunque falte solo una pequeña fracción de registros.',
        impacto: 'Riesgo: elimina variables clave para responder el Goal',
        trampa: true,
      },
      optFaltId === 'excluir_faltantes' ? {
        id: 'excluir_faltantes',
        titulo: `Usar solo registros completos (${varsLabel} presentes)`,
        desc: 'Con menos de 3% de vacíos sin dependencia temporal, evita introducir valores artificiales.',
        impacto: cob ? `${cob.pares_validos.toLocaleString('es-PE')} registros completos` : 'Sin valores artificiales',
        accion: 'excluir_faltantes',
      } : {
        id: 'revisar_faltantes',
        titulo: criticalBand
          ? `Revisar patrón (${criticalBand.etiqueta}) y decidir imputación controlada en Datos`
          : 'Revisar el patrón de faltantes y definir imputación controlada en Datos',
        desc: `Inspecciona si los huecos se concentran y evalúa completar con ${metodoImputTxt} sin romper la serie.`,
        impacto: cob ? `Preserva continuidad temporal (${cob.porcentaje_validos}% válidos)` : 'Preserva continuidad',
        accion: 'revisar_faltantes',
      },
      hasNullsNum ? {
        id: 'trampa_eliminar_col',
        titulo: 'Eliminar por completo cualquier columna que tenga algún vacío',
        desc: 'Descarta la columna entera aunque falte solo una fracción pequeña de registros.',
        impacto: 'Riesgo: elimina variables clave para responder el Goal',
        trampa: true,
      } : {
        id: 'trampa_cero',
        titulo: 'Rellenar automáticamente todos los vacíos con el valor 0',
        desc: 'Mezcla un número cero dentro de etiquetas de texto sin sentido.',
        impacto: 'Riesgo: crea una categoría falsa',
        trampa: true,
      },
      {
        id: 'trampa_ignorar_falt',
        titulo: 'Ignorar los valores faltantes sin revisarlos',
        desc: 'Pasa directo al análisis sin comprobar si los vacíos sesgan algún periodo o grupo.',
        impacto: 'Riesgo: resultados incompletos o sesgados sin advertirlo',
        trampa: true,
      },
    ] : [
      {
        id: 'sin_faltantes',
        titulo: 'Conservar los registros disponibles (sin celdas vacías)',
        desc: 'No se detectaron valores faltantes en las variables seleccionadas.',
        impacto: '100% de celdas con dato',
      },
    ];

    // Paso 3: Atípicos (1 decisión óptima + 3 errores típicos, en orden balanceado)
    const atipicosOpciones = numSel.length === 0 ? [
      {
        id: 'trampa_iqr_cat',
        titulo: 'Aplicar filtro numérico 1,5 × IQR sobre las categorías',
        desc: 'Intenta calcular cuartiles sobre texto o etiquetas nominales.',
        impacto: 'Incompatible: las categorías no tienen escala numérica',
        trampa: true,
      },
      {
        id: 'no_aplica_iqr',
        titulo: 'Revisar frecuencias y categorías raras o mal escritas',
        desc: 'En variables nominales se verifican conteos y posibles errores tipográficos, no IQR.',
        impacto: 'Óptimo para variables categóricas',
      },
      {
        id: 'trampa_borrar_cat',
        titulo: 'Borrar automáticamente las categorías con menos registros',
        desc: 'Elimina grupos pequeños sin analizar si son relevantes para la pregunta.',
        impacto: 'Riesgo: oculta subgrupos reales',
        trampa: true,
      },
      {
        id: 'trampa_ignorar_cat',
        titulo: 'Ignorar las etiquetas sin verificar errores de escritura',
        desc: 'Asume que todas las categorías están limpias sin revisar frecuencias.',
        impacto: 'Riesgo: categorías duplicadas por mayúsculas o espacios',
        trampa: true,
      },
    ] : outlierCount > 0 ? [
      {
        id: 'trampa_borrar',
        titulo: 'Eliminar automáticamente todo valor fuera del límite IQR',
        desc: 'Descarta sin inspección cualquier registro extremo y borra sus demás columnas.',
        impacto: 'Riesgo: elimina episodios reales clave',
        trampa: true,
      },
      {
        id: 'trampa_media_atip',
        titulo: 'Reemplazar todos los valores extremos por la media general',
        desc: 'Aplasta automáticamente los picos reales y distorsiona la variabilidad.',
        impacto: 'Riesgo: destruye episodios extremos reales',
        trampa: true,
      },
      {
        id: 'revisar_atipicos',
        titulo: `Revisar candidatos de ${this.outlierVar} con sus vecinos antes de decidir`,
        desc: 'Comprueba si los extremos son episodios reales (conservar/acotar) o errores de medición.',
        impacto: `${outlierCount.toLocaleString('es-PE')} candidatos IQR por verificar`,
        accion: 'revisar_atipicos',
      },
      {
        id: 'trampa_ignorar_atip',
        titulo: 'Ignorar los valores extremos sin verificarlos',
        desc: 'No inspecciona si hay lecturas imposibles o fallos de sensor.',
        impacto: 'Riesgo: posibles errores de captura sin detectar',
        trampa: true,
      },
    ] : [
      {
        id: 'sin_atipicos',
        titulo: 'Conservar observaciones (sin candidatos IQR detectados)',
        desc: 'No se identificaron valores extremos con el criterio 1,5 × IQR en las medidas elegidas.',
        impacto: 'No requiere recorte ni exclusión',
      },
    ];

    // Paso 4: Escalas y estructura (1 decisión óptima según rangos/fecha + distractores claros)
    const sufijoFecha = hasSplitDate
      ? ' y construir datetime'
      : hasTextDate
        ? ' y verificar formato de fecha'
        : '';
    const escalasOpciones = numSel.length === 0 ? [
      {
        id: 'trampa_codificar',
        titulo: 'Convertir las categorías a números (1, 2, 3…) y normalizarlas entre 0 y 1',
        desc: 'Asigna orden y distancias matemáticas artificiales a etiquetas nominales.',
        impacto: 'Error metodológico: inventa magnitudes inexistentes',
        trampa: true,
      },
      {
        id: 'revisar_categorias',
        titulo: `Conservar categorías nominales${sufijoFecha}`,
        desc: 'Mantiene las etiquetas originales para comparar frecuencias sin orden artificial.',
        impacto: 'Adecuado para datos categóricos',
        fecha: hasSplitDate,
      },
    ] : hasMultiMeasures ? [
      {
        id: 'trampa_escalar',
        titulo: hasSplitDate ? 'Normalizar todas las columnas (incluyendo fechas) entre 0 y 1' : 'Normalizar obligatoriamente todas las columnas entre 0 y 1',
        desc: 'Elimina las unidades reales y trata columnas de contexto como medidas.',
        impacto: 'Destruye fechas e identificadores',
        trampa: true,
      },
      (ratioRangos && ratioRangos >= 10) ? {
        id: 'evaluar_escalado',
        titulo: `Conservar unidades y evaluar escala 0–1 al comparar curvas${sufijoFecha}`,
        desc: `Rangos muy distintos (${ratioRangos}:1): escala solo si superpones curvas o distancias.`,
        impacto: `Razón de rangos ${ratioRangos}:1`,
        accion: 'evaluar_escalado',
        fecha: hasSplitDate,
      } : {
        id: 'conservar_unidades',
        titulo: `Conservar unidades originales${sufijoFecha}`,
        desc: 'Mantiene magnitudes directamente interpretables en promedios, medianas y correlaciones.',
        impacto: ratioRangos ? `Razón de rangos ${ratioRangos}:1 · unidades legibles` : 'Lectura directa',
        accion: 'conservar_unidades',
        fecha: hasSplitDate,
      },
      hasSplitDate ? {
        id: 'trampa_sin_fecha',
        titulo: 'Dejar las columnas de fecha separadas sin construir eje temporal',
        desc: 'Analiza los datos sin ordenar ni unificar año, mes, día y hora.',
        impacto: 'Riesgo: rompe gráficos temporales y ciclos',
        trampa: true,
      } : {
        id: 'trampa_codificar',
        titulo: 'Convertir todas las columnas de contexto a escala 0–1',
        desc: 'Aplica normalización numérica incluso a etiquetas o identificadores.',
        impacto: 'Error metodológico',
        trampa: true,
      },
    ] : [
      {
        id: 'trampa_escalar',
        titulo: 'Tratar las columnas de fecha (year, month, day) como medidas y normalizarlas',
        desc: 'Convierte componentes del calendario en valores entre 0 y 1 en lugar de construir una fecha real.',
        impacto: 'Error metodológico: destruye el calendario real',
        trampa: true,
      },
      {
        id: 'construir_datetime',
        titulo: 'Unir las columnas temporales (year, month, day, hour) en datetime',
        desc: 'Crea un eje temporal continuo para analizar evolución o ciclos manteniendo tus unidades.',
        impacto: 'Necesario para ordenar y agrupar correctamente el tiempo',
        fecha: true,
      },
      {
        id: 'trampa_solo_anio',
        titulo: 'Usar solo la columna year y descartar mes, día y hora',
        desc: 'Agrupa todo por año y pierde la variación mensual u horaria.',
        impacto: 'Riesgo: oculta los meses y ciclos pedidos en tu pregunta',
        trampa: true,
      },
    ];

    const steps = [
      {
        id: 'analisis', area: 'Análisis', titulo: 'Análisis',
        pregunta: '¿Cómo analizarás los datos para responder tu pregunta?',
        orientar: `Tu pregunta involucra ${varsLabel} con datos observacionales. Elige un enfoque de análisis que responda la pregunta sin afirmar causalidad.`,
        dirigir: 'Compara los enfoques viables (los primeros responden la pregunta con los datos reales; revisa su impacto abajo).',
        opciones: analisisOpciones,
      },
    ];

    if (totalFalt > 0) {
      steps.push({
        id: 'faltantes', area: 'Datos', titulo: 'Faltantes',
        pregunta: `Para tu análisis, ¿cómo abordarás los faltantes de ${varsLabel}?`,
        orientar: 'Observa en el gráfico si los faltantes se reparten de forma uniforme o se concentran en un periodo específico.',
        dirigir: criticalBand
          ? `Fíjate en ${criticalBand.etiqueta} (resaltado en ámbar): baja a ${criticalBand.porcentaje_validos}% de registros completos. Compara las opciones antes de decidir.`
          : 'Revisa el porcentaje de registros completos y elige una estrategia que no introduzca distorsiones.',
        opciones: faltantesOpciones,
      });
    }

    if ((numSel.length > 0 && outlierCount > 0) || (numSel.length === 0 && catSel.length > 0)) {
      steps.push({
        id: 'atipicos', area: 'Datos', titulo: numSel.length === 0 ? 'Categorías' : 'Atípicos',
        pregunta: numSel.length === 0
          ? `¿Cómo revisarás las categorías de ${varsLabel}?`
          : `¿Qué harás con los valores extremos de ${this.outlierVar || varsLabel}?`,
        orientar: numSel.length === 0
          ? 'El criterio IQR no aplica a categorías; observa las frecuencias para detectar etiquetas raras o mal escritas.'
          : 'Pulsa un punto naranja en el gráfico y observa sus registros vecinos antes de asumir que es un error de medición.',
        dirigir: numSel.length === 0
          ? 'Conserva las etiquetas nominales y revisa en Fase 3 si existen categorías con muy pocos casos.'
          : `Destacamos un candidato atípico en ${this.outlierVar} y sus registros vecinos abajo: comprueba la continuidad antes de decidir.`,
        opciones: atipicosOpciones,
      });
    }

    // Escalas solo si hay 2+ medidas numéricas; Fecha solo si hay columnas temporales separadas.
    if (hasMultiMeasures || hasSplitDate) {
      const soloFecha = !hasMultiMeasures && hasSplitDate;
      steps.push({
        id: 'escalas', area: 'Datos',
        titulo: soloFecha ? 'Fecha' : (hasSplitDate ? 'Escalas y fecha' : 'Escalas'),
        pregunta: soloFecha
          ? 'Tus fechas vienen separadas (año, mes, día): ¿cómo prepararás el eje temporal?'
          : hasSplitDate
            ? 'Tienes varias medidas con escalas distintas y fechas separadas: ¿qué conviene planificar?'
            : 'Tienes varias medidas numéricas: ¿necesitas escalar o conservar las unidades?',
        orientar: soloFecha
          ? 'Unir year, month, day y hour en una sola columna datetime evita errores al ordenar periodos.'
          : 'Piensa en el enfoque del Paso 1: conservar unidades facilita leer resultados salvo al comparar varias medidas de rangos muy distintos.',
        dirigir: soloFecha
          ? 'Construye datetime manteniendo intactas las unidades de tu variable.'
          : hasSplitDate
            ? 'Conservar unidades facilita leer los resultados; unir las columnas temporales en datetime ordena el eje de tiempo.'
            : 'Compara las magnitudes en el gráfico y decide según el método de análisis elegido.',
        opciones: escalasOpciones,
      });
    }

    return steps;
  }

  buildDraftPayload(steps) {
    const vars = [...this.selectedVars];
    const tratamientos = {};
    const findOpt = id => {
      const st = steps.find(x => x.id === id);
      return st ? st.opciones.find(o => o.id === this.choices[id]) : null;
    };
    const stAn = steps.find(x => x.id === 'analisis');
    const anSelIds = Array.isArray(this.choices.analisis) ? this.choices.analisis : (this.choices.analisis ? [this.choices.analisis] : []);
    const analisisElegidos = stAn ? stAn.opciones.filter(o => anSelIds.includes(o.id)).map(o => ({ id: o.id, titulo: o.titulo })) : [];
    const stepFalt = findOpt('faltantes');
    const stepAtip = findOpt('atipicos');
    const stepEsc = findOpt('escalas');

    if (stepEsc?.fecha || analisisElegidos.some(a => ['ciclicidad', 'estacional', 'evolucion'].includes(a.id))) {
      this.temporalColumns().forEach(t => { if (!vars.includes(t)) vars.push(t); });
    }

    const disponibles = Object.fromEntries(
      Object.entries(this.sample?.acciones || {}).map(([col, list]) => [col, new Set(list.map(a => a.id))])
    );

    vars.forEach(col => {
      const disp = disponibles[col] || new Set();
      const lista = [];
      if (stepFalt?.accion && disp.has(stepFalt.accion)) lista.push(stepFalt.accion);
      if (stepAtip?.accion && disp.has(stepAtip.accion)) lista.push(stepAtip.accion);
      if (stepEsc?.accion && disp.has(stepEsc.accion)) lista.push(stepEsc.accion);
      if (stepEsc?.fecha && disp.has('construir_fecha')) lista.push('construir_fecha');
      if (disp.has('revisar_categorias') && this.selectedVars.includes(col)) lista.push('revisar_categorias');
      if (disp.has('excluir_identificador')) lista.push('excluir_identificador');
      if (lista.length) tratamientos[col] = lista;
    });

    const decisiones = {
      analisis: anSelIds,
      faltantes: this.choices.faltantes || '',
      atipicos: this.choices.atipicos || '',
      escalas: this.choices.escalas || '',
    };
    return { variables: vars, tratamientos, analisis: analisisElegidos, decisiones };
  }

  composeProposal(steps) {
    const pick = id => {
      const st = steps.find(x => x.id === id);
      return st ? st.opciones.find(o => o.id === this.choices[id]) : null;
    };
    const stAn = steps.find(x => x.id === 'analisis');
    const anSelIds = Array.isArray(this.choices.analisis) ? this.choices.analisis : (this.choices.analisis ? [this.choices.analisis] : []);
    const anElegidos = stAn ? stAn.opciones.filter(o => anSelIds.includes(o.id)) : [];
    const fa = pick('faltantes'), at = pick('atipicos'), es = pick('escalas');
    const lines = [
      `Variables del plan: ${this.selectedVars.join(', ')}.`,
      `Plan de Análisis (Fase 4): ${anElegidos.length ? anElegidos.map(a => a.titulo).join(' + ') : 'No definido'}.`,
      `Faltantes (Fase 3): ${fa ? fa.titulo : 'No aplica (sin celdas vacías en las variables elegidas)'}.`,
      `Atípicos (Fase 3): ${at ? at.titulo : 'No aplica (sin candidatos IQR detectados)'}.`,
      `Escalas y fecha (Fase 3): ${es ? es.titulo : 'No aplica escalado (una sola medida en sus unidades originales)'}.`,
    ];
    if (this.note.trim()) lines.push(`Justificación del estudiante: ${this.note.trim()}`);
    return lines.join('\n');
  }

  async evaluatePlan() {
    if (this.busy) return;
    const steps = this.stepConfigs();
    const draftPayload = this.buildDraftPayload(steps);
    const propuesta = this.composeProposal(steps);

    // 1. Sincronizar borrador válido con el servidor (sin tocar BKT)
    const okDraft = await this.mutate('borrador', draftPayload);
    if (!okDraft || this.destroyed) return;

    // 2. Evaluar con la rúbrica del backend + actualizar BKT
    if (this.pending?.propuesta !== propuesta) {
      this.pending = { propuesta, intento: crypto.randomUUID() };
    }
    const okEval = await this.mutate('evaluar', this.pending);
    if (!okEval || this.destroyed) return;

    this.pending = null;
    this.callbacks.onHistory(`Fase 2: plan ${this.session.completada ? 'aprobado' : 'evaluado'}; dominio BKT actualizado`);

    if (!this.session.completada) {
      // Llevar al paso con criterio pendiente
      const cr = this.session.resultado?.criterios || {};
      const baja = c => c && c.puntuacion !== null && c.puntuacion < 2;
      const idxOf = id => { const i = steps.findIndex(x => x.id === id); return i >= 0 ? i : 0; };
      if (baja(cr.coherencia) || baja(cr.estrategia)) this.step = idxOf('analisis');
      else if (baja(cr.calidad)) this.step = idxOf('faltantes');
      else if (baja(cr.transformaciones)) this.step = idxOf('escalas');

      if (this.session.motor.nivel === 4) {
        await this.adoptPrescribedPlan();
      } else {
        this.manualModeN3 = false;
        await this.fetchLightVASupport();
      }
      if (this.session.motor.nivel >= 3 && this.quality?.numerica) {
        const cand = this.quality.puntos.find(p => p.atipico);
        if (cand && !this.qualityDetail) await this.fetchNeighbors(this.outlierVar, cand.fila, true);
      }
      if (!this.destroyed) this.render();
    }
  }

  async requestHelp(accion = 'ayuda') {
    const ok = await this.mutate('accion', { accion, incluir_apoyo: true });
    if (!ok || this.destroyed) return;
    this.callbacks.onHistory(`Fase 2: ${accion}; ${this.session.motor.nombre_nivel}; BKT sin cambio`);
    if (this.session.motor.nivel === 4) {
      await this.adoptPrescribedPlan();
    } else {
      this.manualModeN3 = false;
      await this.fetchLightVASupport();
    }
    if (this.session.motor.nivel >= 3 && this.quality?.numerica) {
      const cand = this.quality.puntos.find(p => p.atipico);
      if (cand && !this.qualityDetail) await this.fetchNeighbors(this.outlierVar, cand.fila, true);
    }
    if (!this.destroyed) this.render();
  }

  async fetchLightVASupport() {
    if (this.busy || this.llmLoading || this.session.completada || this.session.motor.nivel < 2 || this.session.motor.nivel > 3 || this.session.apoyo) return;
    this.llmLoading = true;
    this.llmError = '';
    this.render();
    try {
      const updated = await this.request('apoyo', { revision: this.session.revision });
      if (!this.destroyed) this.session = updated;
    } catch (err) {
      if (!this.destroyed) {
        this.llmError = err.message || 'No se pudo consultar a LightVA (Groq).';
        if (err.status === 409) {
          try { this.session = await this.request('estado'); } catch (_) {}
        }
      }
    } finally {
      this.llmLoading = false;
      if (!this.destroyed) this.render();
    }
  }

  async adoptPrescribedPlan() {
    const ok = await this.mutate('apoyo', {});
    if (ok && !this.destroyed && this.session.completada) {
      this.callbacks.onHistory('Fase 2: plan prescrito y guardado.');
    }
  }

  async toggleVariable(col) {
    if (this.busy || this.session.completada) return;
    const idx = this.selectedVars.indexOf(col);
    if (idx >= 0) {
      if (this.selectedVars.length <= 1) return;
      this.selectedVars.splice(idx, 1);
    } else {
      this.selectedVars.push(col);
    }
    this.choices = { analisis: '', faltantes: '', atipicos: '', escalas: '' };
    this.busy = true;
    this.render();
    await this.loadVisualData();
    this.busy = false;
    if (!this.destroyed) this.render();
  }

  async handleFailure(error) {
    this.error = error.message || 'No se pudo completar la operación.';
    if (error.status === 409) {
      try { this.session = await this.request('estado'); } catch (_) {}
    }
  }

  async mutate(path, body) {
    if (this.busy || this.destroyed) return false;
    this.busy = true;
    this.error = '';
    this.render();
    let ok = false;
    try {
      this.session = await this.request(path, { ...body, revision: this.session.revision });
      ok = true;
    } catch (err) {
      await this.handleFailure(err);
    } finally {
      this.busy = false;
      if (!this.destroyed) this.render();
    }
    return ok;
  }

  // ---- RENDERIZADO ----
  render() {
    if (this.destroyed || !this.host) return;
    const s = this.session;
    const c = s.contexto;
    const steps = this.stepConfigs();
    if (this.step >= steps.length) this.step = Math.max(0, steps.length - 1);
    this.host.replaceChildren();
    this.interaction.replaceChildren();
    this.host.setAttribute('aria-busy', String(this.busy));

    const esControl = window.SIGAD_CONFIG?.modo === 'control' || s.modo_sesion === 'control';
    this.host.classList.add('f1-spotlight-on');

    // Cabecera limpia en 1 sola línea (igual que Fase 1)
    const header = this.el('div', null, 'f1-header');
    const brand = this.el('span', 'SiGAD', 'f1-brand');
    const nav = document.createElement('nav');
    nav.className = 'f1-phase-strip';
    nav.setAttribute('aria-label', 'Fases del ciclo PPDAC');
    ['Problema', 'Plan', 'Datos', 'Análisis', 'Conclusión'].forEach((label, i) => {
      const sp = document.createElement('span');
      sp.append(this.el('b', String(i + 1)), document.createTextNode(label));
      if (i === 1) sp.setAttribute('aria-current', 'step');
      nav.append(sp);
    });
    const stepGuide = document.createElement('nav');
    stepGuide.className = 'f1-step-guide';
    stepGuide.setAttribute('aria-label', 'Pasos de esta fase');
    stepGuide.hidden = false;
    [
      [1, 'Observa evidencia'],
      [2, 'Arma tu plan'],
      [3, 'Confirma el plan'],
    ].forEach(([n, txt], idx) => {
      if (idx > 0) stepGuide.append(this.el('span', '→', 'f1-step-arrow'));
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.gotoStep = String(n);
      b.append(this.el('b', String(n)), document.createTextNode(' ' + txt));
      b.addEventListener('click', () => { this.focusStep = n; this.syncVisualFocus(steps); });
      stepGuide.append(b);
    });
    header.append(brand, nav, window.sigadTarea(2, s, esControl), stepGuide);
    this.host.append(header);

    // Tablero en 1 pantalla · 2 lados (Gráfico vivo a la izquierda | Bloques de tu plan a la derecha)
    const board = this.el('div', null, 'f2-board');

    // Lado izquierdo: Evidencia visual viva
    const visualBox = this.el('section', null, 'f1-panel f2-visual-box');
    visualBox.dataset.focusPanel = '1';
    visualBox.addEventListener('pointerdown', () => { this.focusStep = 1; this.syncVisualFocus(steps); });
    const visTop = this.el('div', null, 'f1-exp-top');
    const visTitleWrap = this.el('div', null, 'f2-head-title-wrap');
    visTitleWrap.append(
      this.el('span', '1', 'f1-step-dot'),
      this.el('h3', 'Evidencia en tus datos'),
      this.el('span', 'Observa aquí', 'f1-focus-pill'),
    );
    visTop.append(visTitleWrap);
    const viewTabs = this.el('div', null, 'f1-views');
    steps.forEach((item, i) => {
      const b = this.btn(item.titulo, () => {
        this.step = i;
        this.interactedStep = Math.max(this.interactedStep, 1);
        this.focusStep = 1;
        this.render();
      });
      b.setAttribute('aria-pressed', String(i === this.step));
      viewTabs.append(b);
    });
    visTop.append(viewTabs);
    visualBox.append(visTop);

    const visualBody = this.el('div', null, 'f2-visual-col');
    this.renderVisualCard(visualBody, steps);
    visualBox.append(visualBody);

    // Lado derecho: Tu plan en 1 vista (sin pestañas obligatorias)
    const planBox = this.el('section', null, 'f1-panel f2-plan-box');
    planBox.dataset.focusPanel = '2';
    planBox.addEventListener('pointerdown', () => {
      this.focusStep = 2;
      this.interactedStep = Math.max(this.interactedStep, 1);
      this.syncVisualFocus(steps);
    });
    const isStepDone = id => {
      const v = this.choices[id];
      return Array.isArray(v) ? v.length > 0 : Boolean(v);
    };
    const doneCount = steps.filter(item => isStepDone(item.id)).length;
    const planTop = this.el('div', null, 'f1-exp-top');
    const planTitleWrap = this.el('div', null, 'f2-head-title-wrap');
    planTitleWrap.append(
      this.el('span', '2', 'f1-step-dot'),
      this.el('h3', s.completada ? 'Plan confirmado' : 'Arma tu plan'),
      this.el('span', 'Decide aquí', 'f1-focus-pill'),
    );
    planTop.append(
      planTitleWrap,
      this.el('span',
        s.completada ? '✓ Listo' : `${doneCount} / ${steps.length} listos`,
        'f3-pill-count' + (doneCount === steps.length || s.completada ? ' ready' : '')),
    );
    planBox.append(planTop);

    const decisionBody = this.el('div', null, 'f2-plan-scroll');
    this.renderDecisionCard(decisionBody, steps);
    planBox.append(decisionBody);

    board.append(visualBox, planBox);
    this.host.append(board);

    // Barra inferior fija: Pregunta + chips de variables activas (con desplegable opcional) + Confirmar plan
    const bottomWrap = this.el('div', null, 'f2-bottom-wrap');
    if (this.varsDrawerOpen && !s.completada) {
      const varStrip = this.el('div', null, 'f1-panel f2-vars-strip');
      varStrip.append(this.el('span', 'Variables:', 'f1-q-label'));
      const list = this.el('div', null, 'f1-var-list');
      c.variables.forEach(v => {
        const active = this.selectedVars.includes(v.columna);
        const chip = this.btn(v.columna, () => this.toggleVariable(v.columna));
        chip.setAttribute('aria-pressed', String(active));
        chip.disabled = this.busy;
        chip.title = `${v.nombre} (${v.rol})`;
        list.append(chip);
      });
      varStrip.append(list);
      bottomWrap.append(varStrip);
    }

    const bottomBar = this.el('section', null, 'f1-panel f2-bottom-bar');
    bottomBar.dataset.focusPanel = '3';
    bottomBar.addEventListener('pointerdown', () => { this.focusStep = 3; this.syncVisualFocus(steps); });
    const qSide = this.el('div', null, 'f2-bottom-q');
    const qMeta = this.el('div', null, 'f2-q-meta');
    qMeta.append(
      this.el('span', '3', 'f1-step-dot'),
      this.el('span', 'Tu pregunta', 'f1-q-label'),
      this.el('span', s.completada ? 'Continúa aquí' : 'Confirma aquí', 'f1-focus-pill'),
    );
    this.selectedVars.forEach(v => qMeta.append(this.el('span', v, 'f2-var-pill')));
    if (!s.completada) {
      const toggleVars = this.btn(this.varsDrawerOpen ? 'Cerrar variables' : '+ Variables', () => {
        this.varsDrawerOpen = !this.varsDrawerOpen;
        this.render();
      }, 'f3-btn-ghost f3-btn-sm');
      qMeta.append(toggleVars);
    }
    qSide.append(qMeta, this.el('p', c.objetivo.pregunta, 'f2-bottom-q-text'));

    const barActions = this.el('div', null, 'f1-bar-actions');
    barActions.append(this.btn('← Problema', () => this.callbacks.onBack(), 'f2v3-btn ghost'));

    if (!s.completada) {
      if (s.motor.nivel < 4 && window.SIGAD_CONFIG?.modo !== 'control') {
        const helpBtn = this.btn(s.motor.nivel > 1 ? 'Más ayuda' : 'Ayuda', () => this.requestHelp('ayuda'), 'f2v3-btn');
        helpBtn.dataset.helpButton = '1';
        barActions.append(helpBtn);
      }
      if (s.motor.nivel === 4) {
        const adopt = this.btn(this.busy ? 'Guardando…' : 'Reintentar prescripción', () => this.adoptPrescribedPlan(), 'f2v3-btn primary');
        adopt.disabled = this.busy || this.llmLoading;
        barActions.append(adopt);
      } else {
        const allChosen = doneCount === steps.length;
        const label = this.busy
          ? 'Evaluando…'
          : (allChosen ? 'Confirmar plan →' : `Confirmar plan (${doneCount}/${steps.length})`);
        const submit = this.btn(label, () => this.evaluatePlan(), 'f2v3-btn primary');
        submit.disabled = this.busy || !allChosen;
        barActions.append(submit);
      }
    } else {
      barActions.append(this.btn('Continuar a Datos →', () => this.callbacks.onData(s.sesion), 'f2v3-btn primary'));
    }

    bottomBar.append(qSide, barActions);
    bottomWrap.append(bottomBar);
    this.host.append(bottomWrap);
    this.syncVisualFocus(steps);
  }

  syncVisualFocus(steps = this.stepConfigs()) {
    if (!this.host) return;
    const s = this.session;
    const panels = this.host.querySelectorAll('[data-focus-panel]');
    this.host.classList.add('f1-spotlight-on');
    const isStepDone = id => {
      const v = this.choices[id];
      return Array.isArray(v) ? v.length > 0 : Boolean(v);
    };
    const doneCount = steps.filter(item => isStepDone(item.id)).length;
    const allChosen = doneCount === steps.length && steps.length > 0;
    let active = s?.completada ? 3 : this.focusStep;
    const activeKey = String(active);
    let preKey = null, postKey = null, pulsePost = false;
    if (active === 1) {
      postKey = '2';
      pulsePost = this.interactedStep >= 1 || doneCount > 0;
    } else if (active === 2) {
      preKey = '1';
      postKey = '3';
      pulsePost = allChosen || s?.motor?.nivel === 4;
    } else if (active === 3) {
      preKey = '2';
      postKey = null;
    }
    panels.forEach(p => {
      const k = p.dataset.focusPanel;
      const isT = k === activeKey, isPre = k === preKey, isPost = k === postKey;
      p.classList.toggle('is-focal-target', isT);
      p.classList.toggle('is-focal-pre', isPre);
      p.classList.toggle('is-focal-post', isPost);
      p.classList.toggle('is-next-nudge', isPost && pulsePost);
      p.classList.toggle('is-focal-dimmed', !isT && !isPre && !isPost);
    });
    this.host.querySelectorAll('[data-goto-step]').forEach(btn => {
      const k = String(btn.dataset.gotoStep);
      btn.classList.toggle('is-active', activeKey === k);
      btn.classList.toggle('is-pre', preKey === k);
      btn.classList.toggle('is-post', postKey === k);
      btn.classList.toggle('is-next-nudge', postKey === k && pulsePost);
    });

    if (s.completada && s.plan && !this.finishedEmitted) {
      this.finishedEmitted = true;
      this.callbacks.onFinish(s.plan);
    }
    this.callbacks.onState({
      ...s,
      seleccion_en_vivo: {
        variables: [...this.selectedVars],
        analisis: Array.isArray(this.choices.analisis) ? [...this.choices.analisis] : [],
        faltantes: this.choices.faltantes || '',
        atipicos: this.choices.atipicos || '',
        escalas: this.choices.escalas || '',
      },
    });
  }

  renderVisualCard(card, steps) {
    const st = steps[this.step];
    const esControl = window.SIGAD_CONFIG?.modo === 'control' || this.session?.modo_sesion === 'control';
    const nivel = this.session?.motor?.nivel ?? 1;
    if (!esControl && nivel >= 3) {
      const cue = this.buildVisualCueN34(st);
      if (cue) card.append(cue);
    }
    if (st.id === 'analisis') this.renderAnalisisVisual(card);
    else if (st.id === 'faltantes') this.renderCoberturaVisual(card);
    else if (st.id === 'atipicos') this.renderAtipicosVisual(card);
    else this.renderEscalasVisual(card);
  }

  buildVisualCueN34(st) {
    const cob = this.panorama?.cobertura_conjunta;
    const q = this.quality;
    const chips = [];
    let msg = '';
    if (st.id === 'faltantes' && cob) {
      const totalF = Object.values(cob.faltantes_por_variable || {}).reduce((a, b) => a + b, 0);
      const topCol = Object.entries(cob.faltantes_por_variable || {}).sort((a, b) => b[1] - a[1])[0];
      chips.push(`Vacíos: ${totalF.toLocaleString('es-PE')}`, `Válidos: ${cob.porcentaje_validos}%`);
      if (topCol && topCol[1] > 0) chips.push(`Mayor hueco: ${topCol[0]} (${topCol[1]})`);
      msg = 'Zonas clave en el gráfico: observa dónde se concentran los huecos antes de elegir tratamiento.';
    } else if (st.id === 'atipicos' && q?.numerica) {
      chips.push(`Candidatos IQR: ${(q.atipicos || 0).toLocaleString('es-PE')}`);
      if (q.limite_superior != null) chips.push(`Límite sup.: ${Number(q.limite_superior).toFixed(1)}`);
      if (q.maximo != null) chips.push(`Máx.: ${Number(q.maximo).toFixed(1)}`);
      msg = 'Puntos clave: los puntos naranjas superan 1.5×IQR; haz clic en uno para revisar sus vecinos.';
    } else if (st.id === 'escalas') {
      if (this.hasSeparateDateCols()) chips.push('Fecha separada: year/month/day/hour');
      chips.push(`Variables numéricas: ${this.numericSelected().length}`);
      msg = 'Zona clave: revisa si las magnitudes tienen escalas distintas y protege las columnas de fecha.';
    } else if (st.id === 'analisis') {
      chips.push(`Variables: ${this.selectedVars.join(', ')}`);
      msg = 'Zona clave: observa qué patrón del gráfico responde directamente a tu pregunta (sin asumir causalidad).';
    }
    if (!chips.length && !msg) return null;
    const box = this.el('div', null, 'sigad-chart-cue');
    const row = this.el('div', null, 'sigad-chart-cue-chips');
    row.append(this.el('span', `Guía visual N${this.session.motor.nivel}`, 'sigad-cue-badge'));
    chips.forEach(c => row.append(this.el('span', c, 'sigad-cue-chip')));
    box.append(row, this.el('p', msg));
    return box;
  }

  renderAnalisisVisual(card) {
    const va = this.panorama?.vista_analisis || {};
    const selList = Array.isArray(this.choices.analisis) ? this.choices.analisis : (this.choices.analisis ? [this.choices.analisis] : []);
    const modo = this.activeAnalisisPreview || selList.at(-1) || (va.ciclicidad ? 'ciclicidad' : va.dispersion ? 'dispersion' : va.comparacion ? 'comparacion' : va.evolucion ? 'evolucion' : 'descriptivo');

    if (modo === 'causal') {
      card.append(this.el('h3', 'Alerta metodológica: datos observacionales'));
      const warn = this.el('div', null, 'f2v3-feedback is-err');
      warn.append(
        this.el('strong', 'Asociación no demuestra causalidad'),
        this.el('p', 'Este CSV contiene registros observacionales sin asignación experimental. Puedes describir patrones, tendencias y asociaciones, pero no afirmar causalidad directa.'),
      );
      card.append(warn);
      return;
    }

    if (modo === 'estacional' && va.estacional) {
      const vars = va.estacional.variables;
      card.append(this.el('h3', `Vista previa: promedio por temporada (${vars.join(' y ')})`));
      const grupos = va.estacional.grupos;
      const W = 500, H = 190, padL = 44, padT = 18, padB = 34, innerW = W - 60, innerH = H - padT - padB;
      const svg = this.svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'f2v3-svg' });
      const primary = vars[0];
      const vals = grupos.map(g => g.valores[primary]).filter(v => v != null);
      const hi = Math.max(...vals, 1), lo = Math.min(...vals, 0);
      const y = v => padT + innerH - ((v - lo) / (hi - lo || 1)) * innerH;
      [lo, (lo + hi) / 2, hi].forEach(t => {
        svg.append(this.svgEl('line', { x1: padL, x2: W - 16, y1: y(t), y2: y(t), stroke: '#dde6f2' }));
        svg.append(this.svgEl('text', { x: padL - 6, y: y(t) + 4, 'text-anchor': 'end', fill: '#5a6d85', 'font-size': 11 }, Number(t.toFixed(1))));
      });
      const slot = innerW / Math.max(1, grupos.length);
      const esGuiadoN34 = window.SIGAD_CONFIG?.modo !== 'control' && (this.session?.motor?.nivel ?? 1) >= 3;
      grupos.forEach((g, i) => {
        const v = g.valores[primary];
        if (v == null) return;
        const x0 = padL + i * slot + 14;
        const bw = Math.max(16, slot - 28);
        const top = y(v);
        const esMax = esGuiadoN34 && v === hi;
        svg.append(this.svgEl('rect', { x: x0, y: top, width: bw, height: Math.max(2, padT + innerH - top), rx: 6, fill: esMax ? '#ea580c' : '#0f766e', opacity: esMax ? 0.94 : 0.82 }));
        svg.append(this.svgEl('text', { x: x0 + bw / 2, y: top - 5, 'text-anchor': 'middle', fill: esMax ? '#9a3412' : '#132238', 'font-size': 11, 'font-weight': esMax ? 800 : 600 }, esMax ? `★ ${v}` : String(v)));
        svg.append(this.svgEl('text', { x: x0 + bw / 2, y: H - 10, 'text-anchor': 'middle', fill: '#5a6d85', 'font-size': 11 }, g.etiqueta));
      });
      card.append(svg);
      card.append(this.el('p', 'Qué exige este análisis en Datos: construir datetime para agrupar temporadas y revisar si los faltantes afectan un periodo concreto.', 'f2v3-caption'));
      return;
    }

    if (modo === 'ciclicidad' && va.ciclicidad) {
      const cic = va.ciclicidad;
      if (cic.tipo === 'heatmap') {
        card.append(this.el('h3', `Vista previa: mapa de calor Mes × Hora (${cic.variable})`));
        const W = 500, H = 205, padL = 42, padT = 14, padR = 16, padB = 34;
        const innerW = W - padL - padR, innerH = H - padT - padB;
        const cellW = innerW / 24, cellH = innerH / 12;
        const svg = this.svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'f2v3-svg' });
        const lo = cic.min, hi = cic.max, span = (hi - lo) || 1;
        // Escala secuencial limpia (crema claro → turquesa → azul profundo)
        const colorFor = v => {
          const t = Math.max(0, Math.min(1, (v - lo) / span));
          const r = Math.round(232 - t * 212);
          const g = Math.round(244 - t * 172);
          const b = Math.round(248 - t * 98);
          return `rgb(${r},${g},${b})`;
        };
        // Fondo suave para celdas sin datos (huecos)
        svg.append(this.svgEl('rect', { x: padL, y: padT, width: innerW, height: innerH, fill: '#f1f5f9', rx: 4 }));
        (cic.celdas || []).forEach(c => {
          const x = padL + c.hora * cellW;
          const y = padT + (c.mes - 1) * cellH;
          const rect = this.svgEl('rect', {
            x: x + 0.5, y: y + 0.5,
            width: Math.max(2, cellW - 1), height: Math.max(2, cellH - 1),
            rx: 2, fill: colorFor(c.valor),
          });
          rect.append(this.svgEl('title', {}, `${cic.meses[c.mes - 1]} · ${String(c.hora).padStart(2, '0')}:00h → ${c.valor} (n=${c.n})`));
          svg.append(rect);
        });
        // Etiquetas de meses (eje Y)
        [0, 2, 4, 6, 8, 10, 11].forEach(idx => {
          svg.append(this.svgEl('text', {
            x: padL - 6, y: padT + idx * cellH + cellH * 0.72,
            'text-anchor': 'end', fill: '#5a6d85', 'font-size': 10,
          }, cic.meses[idx]));
        });
        // Etiquetas de horas (eje X)
        [0, 4, 8, 12, 16, 20, 23].forEach(h => {
          svg.append(this.svgEl('text', {
            x: padL + (h + 0.5) * cellW, y: H - 12,
            'text-anchor': 'middle', fill: '#5a6d85', 'font-size': 10,
          }, `${String(h).padStart(2, '0')}h`));
        });
        card.append(svg);
        card.append(this.el('p', `Escala ${cic.variable}: claro (${lo}) → oscuro (${hi}) · gris = sin registros. Qué exige en Datos: construir datetime (mes + hora) y verificar huecos.`, 'f2v3-caption'));
        return;
      }

      // Curvas superpuestas por año (cuando no hay variación horaria)
      card.append(this.el('h3', `Vista previa: ciclos mensuales por año (${cic.variable})`));
      const W = 500, H = 195, padL = 46, padT = 16, padB = 34, innerW = W - 62, innerH = H - padT - padB;
      const svg = this.svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'f2v3-svg' });
      const lo = cic.min, hi = cic.max, span = (hi - lo) || 1;
      const sx = i => padL + (i / 11) * innerW;
      const sy = v => padT + innerH - ((v - lo) / span) * innerH;
      [lo, (lo + hi) / 2, hi].forEach(v => {
        svg.append(
          this.svgEl('line', { x1: padL, x2: W - 16, y1: sy(v), y2: sy(v), stroke: '#dde6f2' }),
          this.svgEl('text', { x: padL - 6, y: sy(v) + 4, 'text-anchor': 'end', fill: '#5a6d85', 'font-size': 10 }, Number(v.toFixed(1)))
        );
      });
      const pal = ['#2259c9', '#137c87', '#d97706', '#8b5cf6', '#db2777', '#16a34a'];
      (cic.series || []).forEach((ser, sIdx) => {
        let path = '', conn = false;
        ser.puntos.forEach((p, i) => {
          if (p.valor == null) { conn = false; return; }
          path += `${conn ? 'L' : 'M'}${sx(i)},${sy(p.valor)} `;
          conn = true;
        });
        const ln = this.svgEl('path', { d: path, fill: 'none', stroke: pal[sIdx % pal.length], 'stroke-width': 2 });
        ln.append(this.svgEl('title', {}, `Año ${ser.anio}`));
        svg.append(ln);
      });
      [0, 2, 4, 6, 8, 10, 11].forEach(i => {
        svg.append(this.svgEl('text', { x: sx(i), y: H - 10, 'text-anchor': 'middle', fill: '#5a6d85', 'font-size': 10 }, cic.meses[i]));
      });
      card.append(svg);
      card.append(this.el('p', `Años superpuestos: ${(cic.series || []).map(s => s.anio).join(', ')}. Qué exige en Datos: construir datetime y revisar meses con faltantes.`, 'f2v3-caption'));
      return;
    }

    if (modo === 'distribucion' && va.distribucion) {
      const dist = va.distribucion;
      card.append(this.el('h3', `Vista previa: distribución de ${dist.variable}`));
      const W = 500, H = 190, padL = 44, padT = 18, padB = 34, innerW = W - 60, innerH = H - padT - padB;
      const svg = this.svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'f2v3-svg' });
      const maxN = Math.max(1, ...dist.barras.map(b => b.n));
      const bw = innerW / Math.max(1, dist.barras.length);
      dist.barras.forEach((b, i) => {
        const h = (b.n / maxN) * innerH;
        const r = this.svgEl('rect', { x: padL + i * bw + 1.5, y: padT + innerH - h, width: Math.max(3, bw - 3), height: Math.max(2, h), rx: 4, fill: '#137c87', opacity: 0.85 });
        r.append(this.svgEl('title', {}, `[${b.desde}–${b.hasta}]: ${b.n} registros`));
        svg.append(r);
      });
      svg.append(
        this.svgEl('text', { x: padL, y: H - 10, fill: '#5a6d85', 'font-size': 11 }, String(dist.barras[0]?.desde ?? '')),
        this.svgEl('text', { x: W - 18, y: H - 10, 'text-anchor': 'end', fill: '#5a6d85', 'font-size': 11 }, String(dist.barras.at(-1)?.hasta ?? ''))
      );
      card.append(svg);
      card.append(this.el('p', `Media: ${dist.media} · Mediana: ${dist.mediana}. Qué exige en Datos: revisar atípicos y decidir si imputar puede sesgar la forma.`, 'f2v3-caption'));
      return;
    }

    if (modo === 'evolucion' && va.evolucion) {
      const ev = va.evolucion;
      card.append(this.el('h3', `Vista previa: evolución de ${ev.variable}`));
      const W = 500, H = 185, padL = 46, padT = 16, padB = 32, innerW = W - 62, innerH = H - padT - padB;
      const svg = this.svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'f2v3-svg' });
      const vals = ev.puntos.map(p => p.valor);
      const lo = Math.min(...vals), hi = Math.max(...vals);
      const sx = i => padL + (i / Math.max(1, ev.puntos.length - 1)) * innerW;
      const sy = v => padT + innerH - ((v - lo) / (hi - lo || 1)) * innerH;
      const dPath = ev.puntos.map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(i)},${sy(p.valor)}`).join(' ');
      svg.append(this.svgEl('path', { d: dPath, fill: 'none', stroke: '#2259c9', 'stroke-width': 2.5 }));
      ev.puntos.forEach((p, i) => {
        svg.append(this.svgEl('circle', { cx: sx(i), cy: sy(p.valor), r: 3.5, fill: '#2259c9' }));
        if (i === 0 || i === ev.puntos.length - 1 || i === Math.floor(ev.puntos.length / 2)) {
          svg.append(this.svgEl('text', { x: sx(i), y: H - 10, 'text-anchor': 'middle', fill: '#5a6d85', 'font-size': 11 }, p.etiqueta));
        }
      });
      card.append(svg);
      card.append(this.el('p', 'Qué exige este análisis en Datos: ordenar el eje temporal y comprobar si hay tramos con faltantes o picos inusuales.', 'f2v3-caption'));
      return;
    }

    if (modo === 'dispersion' && va.dispersion) {
      const d = va.dispersion;
      card.append(this.el('h3', `Vista previa: dispersión ${d.x_var} vs ${d.y_var}`));
      const W = 500, H = 190, padL = 46, padT = 16, padB = 34, innerW = W - 62, innerH = H - padT - padB;
      const svg = this.svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'f2v3-svg' });
      const xs = d.puntos.map(p => p.x), ys = d.puntos.map(p => p.y);
      const minX = Math.min(...xs), maxX = Math.max(...xs);
      const minY = Math.min(...ys), maxY = Math.max(...ys);
      const sx = v => padL + ((v - minX) / (maxX - minX || 1)) * innerW;
      const sy = v => padT + innerH - ((v - minY) / (maxY - minY || 1)) * innerH;
      [minY, (minY + maxY) / 2, maxY].forEach(t => {
        svg.append(this.svgEl('line', { x1: padL, x2: W - 16, y1: sy(t), y2: sy(t), stroke: '#dde6f2' }));
        svg.append(this.svgEl('text', { x: padL - 6, y: sy(t) + 4, 'text-anchor': 'end', fill: '#5a6d85', 'font-size': 11 }, Number(t.toFixed(1))));
      });
      d.puntos.forEach(p => {
        svg.append(this.svgEl('circle', { cx: sx(p.x), cy: sy(p.y), r: 4.5, fill: '#2259c9', opacity: 0.78 }));
      });
      svg.append(this.svgEl('text', { x: padL + innerW / 2, y: H - 8, 'text-anchor': 'middle', fill: '#5a6d85', 'font-size': 11 }, `${d.x_var}  →  ${d.y_var} (muestra de ${d.puntos.length} de ${d.total_pares.toLocaleString('es-PE')} pares)`));
      card.append(svg);
      card.append(this.el('p', 'Qué exige este análisis en Datos: revisar pares válidos, comprobar si los valores extremos son reales y conservar unidades interpretables.', 'f2v3-caption'));
      return;
    }

    if (va.comparacion) {
      const cmp = va.comparacion;
      card.append(this.el('h3', `Vista previa: media de ${cmp.medida} por ${cmp.categoria}`));
      const W = 500, H = 190, padL = 44, padT = 18, padB = 34, innerW = W - 60, innerH = H - padT - padB;
      const svg = this.svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'f2v3-svg' });
      const hi = Math.max(...cmp.grupos.map(g => g.valor), 1);
      const slot = innerW / Math.max(1, cmp.grupos.length);
      cmp.grupos.forEach((g, i) => {
        const hBar = (g.valor / hi) * innerH;
        const x0 = padL + i * slot + 8, bw = Math.max(12, slot - 16);
        svg.append(this.svgEl('rect', { x: x0, y: padT + innerH - hBar, width: bw, height: Math.max(2, hBar), rx: 5, fill: '#18868f', opacity: 0.85 }));
        svg.append(this.svgEl('text', { x: x0 + bw / 2, y: H - 10, 'text-anchor': 'middle', fill: '#5a6d85', 'font-size': 11 }, g.etiqueta.slice(0, 8)));
      });
      card.append(svg);
      card.append(this.el('p', 'Qué exige este análisis en Datos: verificar faltantes y frecuencias por categoría antes de comparar promedios.', 'f2v3-caption'));
      return;
    }

    if (va.evolucion) {
      const ev = va.evolucion;
      card.append(this.el('h3', `Vista previa: evolución de ${ev.variable}`));
      const W = 500, H = 185, padL = 46, padT = 16, padB = 32, innerW = W - 62, innerH = H - padT - padB;
      const svg = this.svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'f2v3-svg' });
      const vals = ev.puntos.map(p => p.valor);
      const lo = Math.min(...vals), hi = Math.max(...vals);
      const sx = i => padL + (i / Math.max(1, ev.puntos.length - 1)) * innerW;
      const sy = v => padT + innerH - ((v - lo) / (hi - lo || 1)) * innerH;
      const dPath = ev.puntos.map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(i)},${sy(p.valor)}`).join(' ');
      svg.append(this.svgEl('path', { d: dPath, fill: 'none', stroke: '#2259c9', 'stroke-width': 2.5 }));
      ev.puntos.forEach((p, i) => {
        svg.append(this.svgEl('circle', { cx: sx(i), cy: sy(p.valor), r: 3.5, fill: '#2259c9' }));
        if (i === 0 || i === ev.puntos.length - 1 || i === Math.floor(ev.puntos.length / 2)) {
          svg.append(this.svgEl('text', { x: sx(i), y: H - 10, 'text-anchor': 'middle', fill: '#5a6d85', 'font-size': 11 }, p.etiqueta));
        }
      });
      card.append(svg);
      card.append(this.el('p', 'Qué exige este análisis en Datos: ordenar el eje temporal y comprobar si hay tramos con faltantes o picos inusuales.', 'f2v3-caption'));
      return;
    }

    card.append(this.el('h3', `Variables seleccionadas: ${this.selectedVars.join(', ')}`));
    card.append(this.el('p', 'Revisa la disponibilidad y estructura de tus columnas en los siguientes pasos antes de pasar a Datos.', 'f2v3-caption'));
  }

  renderCoberturaVisual(card) {
    const cob = this.panorama?.cobertura_conjunta;
    card.append(this.el('h3', `Cobertura conjunta (${this.selectedVars.join(' + ')})`));
    if (!cob || !cob.bandas.length) {
      card.append(this.el('p', 'No hay registros suficientes para calcular cobertura.', 'f2v3-caption'));
      return;
    }

    const W = 500, H = 195, padL = 40, padT = 18, padB = 34, innerW = W - 54, innerH = H - padT - padB;
    const svg = this.svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'f2v3-svg' });
    const y = v => padT + innerH - (v / 100) * innerH;
    [0, 50, 100].forEach(t => {
      svg.append(this.svgEl('line', { x1: padL, x2: W - 14, y1: y(t), y2: y(t), stroke: '#dde6f2' }));
      svg.append(this.svgEl('text', { x: padL - 6, y: y(t) + 4, 'text-anchor': 'end', fill: '#5a6d85', 'font-size': 11 }, `${t}%`));
    });

    const bandas = cob.bandas;
    const slot = innerW / bandas.length;
    const critIdx = cob.periodo_critico;
    const stepLabel = Math.max(1, Math.ceil(bandas.length / 6));

    let lastLabelX = -Infinity;
    bandas.forEach((b, i) => {
      const bw = Math.max(6, slot - 8);
      const x0 = padL + i * slot + (slot - bw) / 2;
      const cx = x0 + bw / 2;
      const foco = this.session.motor.nivel >= 3 && i === critIdx;
      const sel = this.selectedBand?.etiqueta === b.etiqueta;
      const hBar = (b.porcentaje_validos / 100) * innerH;
      const rect = this.svgEl('rect', {
        x: x0, y: padT + innerH - hBar, width: bw, height: Math.max(2, hBar), rx: 4,
        fill: foco ? '#ea580c' : '#2563eb', opacity: sel || foco ? 1 : 0.84,
        stroke: sel ? '#0f172a' : 'none', 'stroke-width': 2,
        class: 'f2v3-click', tabindex: 0, role: 'button',
        'aria-label': `${b.etiqueta}: ${b.porcentaje_validos}% registros completos`,
      });
      const pick = () => { this.selectedBand = b; this.render(); };
      rect.addEventListener('click', pick);
      rect.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
      svg.append(rect);

      const quiereEtiqueta = (i % stepLabel === 0 || i === bandas.length - 1 || foco || sel);
      const muyCercaDelFinal = i !== bandas.length - 1 && (padL + (bandas.length - 1) * slot + slot / 2 - cx) < 52;
      if (quiereEtiqueta && !muyCercaDelFinal && (cx - lastLabelX >= 52 || foco || sel)) {
        lastLabelX = cx;
        svg.append(this.svgEl('text', {
          x: cx, y: H - 10, 'text-anchor': 'middle',
          fill: foco ? '#ea580c' : '#475569', 'font-size': 11, 'font-weight': foco ? 700 : 500,
        }, b.etiqueta));
      }
    });
    card.append(svg);

    const active = this.selectedBand || (this.session.motor.nivel >= 3 && critIdx != null ? bandas[critIdx] : null);
    const cap = this.el('p', null, 'f2v3-caption');
    if (active) {
      const detalleFalt = Object.entries(active.faltantes).map(([k, v]) => `${k}: ${v}`).join(' · ');
      cap.textContent = `${active.etiqueta}: ${active.porcentaje_validos}% completos (${active.pares_validos.toLocaleString('es-PE')} de ${active.total.toLocaleString('es-PE')}). Faltantes → ${detalleFalt}.`;
    } else {
      cap.textContent = `Global: ${cob.porcentaje_validos}% completos (${cob.pares_validos.toLocaleString('es-PE')} de ${cob.total.toLocaleString('es-PE')}). Pulsa cualquier barra para ver el detalle por periodo.`;
    }
    card.append(cap);
  }

  renderAtipicosVisual(card) {
    const nums = this.numericSelected();
    const head = this.el('div', null, 'f2v3-subhead');
    head.append(this.el('h3', `Valores extremos en ${this.outlierVar || 'variable'}`));
    if (nums.length > 1) {
      const switcher = this.el('div', null, 'f2v3-mini-tabs');
      nums.forEach(col => {
        const b = this.btn(col, async () => {
          this.outlierVar = col;
          this.qualityDetail = null;
          await this.loadOutlierQuality();
          if (!this.destroyed) this.render();
        }, 'f2v3-chip');
        b.setAttribute('aria-pressed', String(col === this.outlierVar));
        switcher.append(b);
      });
      head.append(switcher);
    }
    card.append(head);

    const q = this.quality;
    if (!q || !q.numerica) {
      card.append(this.el('p', 'Selecciona una variable numérica para inspeccionar valores extremos y sus vecinos.', 'f2v3-caption'));
      return;
    }

    const W = 500, H = 190, padL = 46, padT = 18, padB = 30, innerW = W - 62, innerH = H - padT - padB;
    const svg = this.svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'f2v3-svg' });
    const ref = q.referencias_registros;
    const vals = [...q.puntos.map(p => p.valor), ...(ref ? [ref.media, ref.q1, ref.q3, ref.superior] : [])];
    const lo = Math.min(...vals, 0), hi = Math.max(...vals, 1);
    const sy = v => padT + innerH - ((v - lo) / (hi - lo || 1)) * innerH;
    const sx = fila => padL + (fila / Math.max(1, q.total - 1)) * innerW;

    if (ref) {
      svg.append(this.svgEl('line', { x1: padL, x2: W - 16, y1: sy(ref.media), y2: sy(ref.media), stroke: '#2259c9', 'stroke-width': 1.2, opacity: 0.7 }));
      if (ref.superior <= hi) {
        svg.append(this.svgEl('line', { x1: padL, x2: W - 16, y1: sy(ref.superior), y2: sy(ref.superior), stroke: '#c26d15', 'stroke-dasharray': '5,4', 'stroke-width': 1.5 }));
        svg.append(this.svgEl('text', { x: W - 16, y: sy(ref.superior) - 5, 'text-anchor': 'end', fill: '#c26d15', 'font-size': 11 }, `Límite IQR: ${ref.superior.toFixed(1)}`));
      }
    }
    [lo, hi].forEach(t => svg.append(this.svgEl('text', { x: padL - 6, y: sy(t) + 4, 'text-anchor': 'end', fill: '#5a6d85', 'font-size': 11 }, String(Number(t.toPrecision(4))))));

    const firstOutlier = q.puntos.find(p => p.atipico);
    q.puntos.forEach(p => {
      const sel = this.qualityDetail?.fila === p.fila;
      const foco = this.session.motor.nivel >= 3 && p === firstOutlier;
      const c = this.svgEl('circle', {
        cx: sx(p.fila), cy: sy(p.valor), r: sel || foco ? 7.5 : 4.5,
        fill: p.atipico ? '#c26d15' : '#18868f',
        stroke: sel || foco ? '#132238' : '#ffffff', 'stroke-width': sel || foco ? 2 : 1,
        opacity: sel || foco ? 1 : 0.82, class: 'f2v3-click',
      });
      c.append(this.svgEl('title', {}, `Fila ${p.fila + 1} · ${p.valor}`));
      c.addEventListener('click', () => this.fetchNeighbors(q.variable, p.fila));
      svg.append(c);
    });
    svg.append(this.svgEl('text', { x: W / 2, y: H - 8, 'text-anchor': 'middle', fill: '#5a6d85', 'font-size': 11 }, `${q.atipicos.toLocaleString('es-PE')} candidatos IQR · Pulsa un punto para ver vecinos`));
    card.append(svg);

    const cap = this.el('div', null, 'f2v3-caption');
    if (this.qualityDetail && this.qualityDetail.variable === q.variable) {
      cap.append(this.el('strong', `Vecinos alrededor de la fila ${this.qualityDetail.fila + 1}`));
      const table = document.createElement('table');
      table.className = 'f2v3-mini-table';
      const thead = document.createElement('thead');
      const trH = document.createElement('tr');
      ['Fila', 'Fecha', q.variable, 'Estación'].forEach(col => trH.append(this.el('th', col)));
      thead.append(trH);
      table.append(thead);
      const tbody = document.createElement('tbody');
      this.qualityDetail.registros.forEach(r => {
        const tr = document.createElement('tr');
        if (r.fila === this.qualityDetail.fila) tr.className = 'is-me';
        tr.append(
          this.el('td', String(r.fila + 1)),
          this.el('td', r.fecha ? r.fecha.replace('T', ' ').slice(0, 16) : 'Sin fecha'),
          this.el('td', r.valor == null ? 'Vacío' : String(Number(r.valor.toFixed(2)))),
          this.el('td', r.estacion || '—'),
        );
        tbody.append(tr);
      });
      table.append(tbody);
      cap.append(table);
    } else {
      cap.textContent = 'Pulsa cualquier círculo naranja para ver sus registros vecinos en el archivo y comprobar si es un episodio real o un error.';
    }
    card.append(cap);
  }

  renderEscalasVisual(card) {
    const c = this.session.contexto;
    const nums = this.numericSelected().filter(v => c.escalas[v]);
    const hasSplitDate = this.hasSeparateDateCols();
    const soloFecha = nums.length < 2 && hasSplitDate;

    // 1. Comparación de escalas SOLO cuando hay 2 o más medidas numéricas
    if (!soloFecha && nums.length >= 2) {
      card.append(this.el('h3', 'Comparación de escalas entre tus medidas'));
      const maxRango = Math.max(...nums.map(v => c.escalas[v].rango), 1);
      const list = this.el('div', null, 'f2v3-scale-list');
      nums.forEach((col, i) => {
        const sc = c.escalas[col];
        const w = Math.max(8, Math.round((sc.rango / maxRango) * 100));
        const item = this.el('div', null, 'f2v3-scale-item');
        const row = this.el('div', null, 'f2v3-scale-row');
        row.append(this.el('strong', col), this.el('span', `${sc.min} a ${sc.max} (rango ${Number(sc.rango.toFixed(2))})`));
        const track = this.el('div', null, 'f2v3-bar-track');
        const fill = this.el('div', null, 'f2v3-bar-fill');
        fill.style.width = `${w}%`;
        fill.style.background = i % 2 === 0 ? '#18181b' : '#52525b';
        track.append(fill);
        item.append(row, track);
        list.append(item);
      });
      card.append(list);
    }

    // 2. Evidencia visual de estructura temporal (cuando hay columnas de fecha separadas)
    if (hasSplitDate) {
      card.append(this.el('h3', soloFecha ? 'Estructura temporal del archivo (columnas separadas)' : 'Columnas de fecha separadas'));
      const metaRow = this.el('div', null, 'f2-q-meta');
      if (c.temporal?.inicio && c.temporal?.fin) {
        metaRow.append(this.el('span', `Cobertura: ${c.temporal.inicio.slice(0, 10)} → ${c.temporal.fin.slice(0, 10)}`, 'f2-var-pill'));
      }
      if (c.temporal?.intervalo_segundos) {
        const hrs = c.temporal.intervalo_segundos / 3600;
        metaRow.append(this.el('span', hrs >= 1 ? `Intervalo: cada ${hrs} h` : `Intervalo: ${c.temporal.intervalo_segundos} s`, 'f2-var-pill'));
      }
      metaRow.append(this.el('span', `Fechas inválidas: ${c.temporal?.fechas_invalidas ?? 0}`, 'f2-var-pill'));
      card.append(metaRow);

      const colsSample = this.sample?.columnas || [];
      const filasSample = this.sample?.filas || [];
      const timeCols = ['year', 'month', 'day', 'hour'].filter(k => colsSample.includes(k));
      if (timeCols.length >= 3 && filasSample.length) {
        const table = document.createElement('table');
        table.className = 'f2v3-mini-table';
        const thead = document.createElement('thead');
        const trH = document.createElement('tr');
        timeCols.forEach(col => trH.append(this.el('th', col)));
        trH.append(this.el('th', '→ datetime unido'));
        thead.append(trH);
        table.append(thead);

        const tbody = document.createElement('tbody');
        const idxMap = Object.fromEntries(timeCols.map(k => [k, colsSample.indexOf(k)]));
        const pad2 = v => String(v ?? 0).padStart(2, '0');
        filasSample.slice(0, 5).forEach(row => {
          const tr = document.createElement('tr');
          timeCols.forEach(k => tr.append(this.el('td', String(row[idxMap[k]] ?? '—'))));
          const y = row[idxMap.year], m = pad2(row[idxMap.month]), d = pad2(row[idxMap.day]);
          const h = idxMap.hour != null ? ` ${pad2(row[idxMap.hour])}:00` : '';
          const tdRes = this.el('td', `${y}-${m}-${d}${h}`);
          tdRes.style.fontWeight = '700';
          tr.append(tdRes);
          tbody.append(tr);
        });
        table.append(tbody);
        card.append(table);
      }

      card.append(this.el('p',
        'En tu CSV la fecha viene partida en columnas numéricas separadas. Unirlas en datetime permite ordenar y agrupar correctamente sin alterar las unidades de tu variable.',
        'f2v3-caption'));
      return;
    }

    if (nums.length < 2) {
      card.append(this.el('p', 'Solo hay una medida numérica seleccionada: no necesitas escalar ni normalizar.', 'f2v3-caption'));
    }
  }

  renderDecisionCard(card, steps) {
    const s = this.session;

    // 1. Plan ya confirmado
    if (s.completada && s.plan) {
      const ok = this.el('div', null, 'f2v3-feedback is-ok');
      const labels = { usuario: 'formulado por ti', sugerido: 'elegido con apoyo', prescrito: 'prescrito', lightva: 'planificado con LightVA', local: 'plantilla local SiGAD' };
      ok.append(
        this.el('strong', `Plan confirmado (${labels[s.plan.origen] || s.plan.origen})`),
        this.el('p', 'El plan quedó guardado sin modificar aún el archivo. Ya puedes continuar a la Fase 3 (Datos).'),
      );
      card.append(ok);

      const summary = this.el('div', null, 'f2v3-summary-box');
      const fases = s.plan.contenido?.fases;
      if (fases) {
        fases.forEach(f => {
          summary.append(this.el('h4', `${f.numero} · ${f.nombre}`));
          const ul = document.createElement('ul');
          f.tareas.forEach(t => ul.append(this.el('li', `${t.accion} (${t.variables.join(', ')})`)));
          summary.append(ul);
        });
      } else {
        const selAnIds = Array.isArray(this.choices.analisis) ? this.choices.analisis : (this.choices.analisis ? [this.choices.analisis] : []);
        const ans = s.plan.contenido?.analisis?.length ? s.plan.contenido.analisis : steps[0].opciones.filter(o => selAnIds.includes(o.id));
        if (ans.length) {
          summary.append(this.el('h4', 'Plan de Análisis · Fase 4'));
          const ulA = document.createElement('ul');
          ans.forEach(a => ulA.append(this.el('li', a.titulo)));
          summary.append(ulA);
        }
        summary.append(this.el('h4', 'Plan de Datos · Fase 3'));
        const ulD = document.createElement('ul');
        (s.plan.contenido?.pasos || []).forEach(p => ulD.append(this.el('li', `${p.accion} (${p.variables.join(', ')})`)));
        summary.append(ulD);
      }
      card.append(summary);
      return;
    }

    if (s.motor.nivel === 4) {
      card.append(this.el('p', this.busy ? 'Preparando el plan prescrito…' : 'El plan aparecerá aquí en cuanto quede guardado.', 'f2v3-muted'));
      if (this.error) {
        const err = this.el('p', this.error, 'f2v3-feedback is-err');
        err.setAttribute('role', 'alert');
        card.append(err);
      }
      return;
    }

    // 3. Tablero en 1 pantalla (N1 Autónomo, N2 Orientar, N3 Dirigir con alertas de consecuencias en vivo)
    if (s.motor.nivel === 2 || s.motor.nivel === 3) {
      const curStep = steps[this.step] || steps[0];
      const orient = this.el('div', null, 'f2-orient-card');
      const oHead = this.el('div', null, 'f2-orient-head');
      oHead.append(this.el('strong', s.motor.nivel === 3
        ? `Dirección activa · Paso ${this.step + 1}: ${curStep.titulo}`
        : `Orientación · Paso ${this.step + 1}: ${curStep.titulo}`));
      if (steps.length > 1) {
        const nextIdx = (this.step + 1) % steps.length;
        oHead.append(this.btn(`Siguiente: ${steps[nextIdx].titulo} →`, () => {
          this.step = nextIdx;
          this.render();
        }, 'f3-btn-ghost f3-btn-sm'));
      }
      orient.append(oHead, this.el('p', s.motor.nivel === 3
        ? `${curStep.dirigir} Si eliges una opción riesgosa verás una alerta ámbar explicando su efecto.`
        : this.orientacionReflexivaN2(curStep)));
      card.append(orient);
    }

    if (s.resultado && !s.resultado.completa) {
      const fb = this.el('div', null, 'f2v3-feedback is-err');
      fb.append(this.el('strong', 'Ajusta tu plan para lograr tu pregunta'), this.el('p', s.resultado.feedback));
      const chips = this.el('div', null, 'f2v3-rubric-chips');
      Object.entries(s.resultado.criterios).forEach(([k, v]) => {
        const na = v.puntuacion === null;
        const label = na ? `${k}: N/A` : `${k}: ${v.puntuacion}/2`;
        chips.append(this.el('span', label, 'f2v3-r-chip ' + (na || v.puntuacion === 2 ? 'ok' : 'no')));
      });
      fb.append(chips);
      card.append(fb);
    }

    if (this.error) {
      const err = this.el('p', this.error, 'f2v3-feedback is-err');
      err.setAttribute('role', 'alert');
      card.append(err);
    }

    const blocks = this.el('div', null, 'f2-blocks');
    steps.forEach((st, idx) => {
      const esMulti = st.id === 'analisis';
      const val = this.choices[st.id];
      const done = Array.isArray(val) ? val.length > 0 : Boolean(val);
      const isCur = idx === this.step;

      const block = this.el('section', null,
        'f2-block' + (isCur ? ' is-active' : '') + (done ? ' is-done' : ''));

      const head = this.btn('', () => { this.step = idx; this.render(); }, 'f2-block-head');
      const titleRow = this.el('div', null, 'f2-block-title');
      titleRow.append(
        this.el('strong', `${idx + 1}. ${st.titulo}`),
        this.el('span', this.stepMetricBadge(st), 'f2-block-badge'),
      );
      head.append(titleRow, done ? this.el('span', '✓', 'f3-check-tag') : this.el('span', isCur ? 'Viendo' : 'Ver', 'f3-go-tag'));
      block.append(head);

      const chipRow = this.el('div', null, 'f2-chip-grid');
      let selectedDesc = '';
      let selectedImpacto = '';
      let alertaN3 = '';
      st.opciones.forEach(op => {
        const isSelected = esMulti
          ? (Array.isArray(val) && val.includes(op.id))
          : (val === op.id);
        if (isSelected) {
          selectedDesc = op.desc;
          selectedImpacto = op.impacto || '';
          if (s.motor.nivel === 3) {
            const cons = this.consecuenciaN2(op.id);
            if (cons) alertaN3 = cons;
          }
        }
        const b = this.btn(this.shortLabel(op), () => {
          this.step = idx;
          if (esMulti) {
            const cur = Array.isArray(this.choices.analisis) ? [...this.choices.analisis] : [];
            if (cur.includes(op.id)) {
              this.choices.analisis = cur.filter(x => x !== op.id);
              this.activeAnalisisPreview = this.choices.analisis.at(-1) || '';
            } else {
              this.choices.analisis = [...cur, op.id];
              this.activeAnalisisPreview = op.id;
            }
          } else {
            this.choices[st.id] = op.id;
          }
          this.error = '';
          this.render();
        }, 'f2-opt-chip');
        b.setAttribute('aria-pressed', String(isSelected));
        b.title = op.desc;
        chipRow.append(b);
      });
      block.append(chipRow);

      if (alertaN3) {
        block.append(this.el('p', alertaN3, 'f2-n2-reflect'));
      } else if (selectedDesc) {
        const txt = (s.motor.nivel === 3 && selectedImpacto)
          ? `${selectedDesc} · ${selectedImpacto}`
          : selectedDesc;
        block.append(this.el('p', txt, 'f2-block-hint'));
      }
      blocks.append(block);
    });
    card.append(blocks);

    if (s.motor.nivel === 3 && this.manualModeN3 && s.apoyo?.opciones) {
      const actions = this.el('div', null, 'f2v3-actions');
      actions.append(this.btn('Ver alternativas sugeridas', () => { this.manualModeN3 = false; this.render(); }, 'f2v3-btn ghost'));
      card.append(actions);
    }
  }
};
