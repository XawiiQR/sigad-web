window.SigadPhase3 = class {
  constructor(host, api, origin, onState, onAnalysis = null, mode = 'entrenamiento') {
    Object.assign(this, {
      host, api, origin, onState, onAnalysis, mode,
      step: 'nulos',
      chartView: 'principal',
      railTab: 'guiado',
      column: null,
      choice: null,
      preview: null,
      missingWindow: null,
      busy: false,
      error: '',
      notice: '',
      justificacion: '',
      activePlanIdx: null,
      assistOpen: true,
      focusStep: 1,
      interactedStep: 0,
      selectedNeighborRow: null,
      pendingEval: null
    });
  }

  node(tag, text, cls) {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  }

  button(text, fn, cls = '') {
    const b = this.node('button', text, cls);
    b.type = 'button';
    b.disabled = this.busy;
    b.onclick = fn;
    return b;
  }

  svg(tag, attrs = {}, text) {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, String(v)));
    if (text != null) n.textContent = text;
    return n;
  }

  async mount() {
    this.session = await this.api('/api/fase3/sesion', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-SiGAD-Phase2': this.origin },
      body: '{}'
    });
    this.scaleColumns = [...(this.session.medidas || [])];
    this.column =
      this.session.variables.find(c => this.session.datos.numericas.includes(c) && this.session.datos.nulos[c] > 0) ||
      this.session.variables[0];
    const avail = this.availableSteps();
    if (avail.length) {
      this.step = avail[0][0];
    }
    if (this.session.modo_sesion === 'entrenamiento' && this.session.nivel > 1 && !this.session.completada && (this.session.nivel === 4 || !this.session.apoyo)) {
      try {
        await this.cargarApoyo();
      } catch (e) {
        this.error = e.message;
      }
    }
    this.render();
  }

  availableSteps() {
    const s = this.session;
    if (!s) return [['atipicos', 'Atípicos'], ['nulos', 'Nulos']];
    const planText = (s.plan?.pasos || []).map(p => `${p.accion || ''} ${p.justificacion || ''}`).join(' ').toLowerCase();
    const histAcc = new Set((s.historial || []).map(h => h.accion));

    const totalNulosIni = Object.values(s.comparativa?.inicial?.nulos || {}).reduce((a, b) => a + b, 0);
    const totalNulosAct = Object.values(s.datos?.nulos || {}).reduce((a, b) => a + b, 0);
    const needNulos = totalNulosIni > 0 || totalNulosAct > 0
      || /nulo|faltant|imput|vac[ií]|complet/.test(planText)
      || ['media', 'mediana', 'moda', 'excluir_nulos'].some(a => histAcc.has(a));

    const numCols = s.datos?.numericas || [];
    const totalOutliers = numCols.reduce((a, c) => a + (s.datos?.diagnostico?.[c]?.candidatos || s.datos?.diagnostico?.[c]?.atipicos || 0), 0);
    const needAtipicos = numCols.length > 0 && (
      totalOutliers > 0
      || /at[ií]pic|extremo|iqr|recort|winsor|log|asimetr/.test(planText)
      || ['limitar_iqr', 'winsorizar', 'log1p', 'excluir_atipicos'].some(a => histAcc.has(a))
    );

    // Escalas SOLO aparece si el plan de F2 contempla escalar/normalizar o ya se aplicó una escala.
    const planPideEscalar = /normaliz|estandariz|z-score|0[–-]1|evaluar.*escal|reescal/.test(planText)
      && !/no\s+escal|sin\s+escal/.test(planText);
    const multiMedidasConEscala = (s.medidas || []).length >= 2 && planPideEscalar;
    const needEscalas = multiMedidasConEscala
      || (planPideEscalar && (s.medidas || []).length >= 1 && /normaliz|estandariz|z-score/.test(planText))
      || ['normalizar', 'estandarizar'].some(a => histAcc.has(a));

    const needFecha = Boolean(s.fecha_info?.tiene_separadas)
      || /fecha|datetime|temporal/.test(planText)
      || histAcc.has('construir_fecha');

    // Orden metodológico estándar: 1. Fecha -> 2. Atípicos -> 3. Nulos -> 4. Escalas
    const tabs = [];
    if (needFecha) tabs.push(['fecha', 'Fecha']);
    if (needAtipicos) tabs.push(['atipicos', 'Atípicos']);
    if (needNulos) tabs.push(['nulos', 'Nulos']);
    if (needEscalas) tabs.push(['escalas', 'Escalas']);
    if (!tabs.length) tabs.push(['nulos', 'Nulos']);
    return tabs;
  }

  needsDatetimeAction() {
    const s = this.session;
    if (!s) return false;
    if (s.fecha_info) return Boolean(s.fecha_info.tiene_separadas && !s.fecha_info.construida);
    const varsLow = new Set((s.variables || []).map(v => v.toLowerCase()));
    const hasSplit = varsLow.has('year') && varsLow.has('month') && varsLow.has('day');
    if (!hasSplit) return false;
    const alreadyBuilt = (s.historial || []).some(h => h.accion === 'construir_fecha')
      || (s.variables || []).includes('datetime');
    return !alreadyBuilt;
  }

  async action(operacion, extra = {}) {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    this.notice = '';
    this.render();
    try {
      const r = await this.api('/api/fase3/operacion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-SiGAD-Phase3': this.session.sesion },
        body: JSON.stringify({
          operacion: operacion === 'previsualizar' && this.step === 'escalas' && extra.accion !== 'construir_fecha' ? 'escalas' : operacion,
          revision: this.session.revision,
          columna: this.column,
          accion: this.choice,
          variables: this.scaleColumns,
          ...extra
        })
      });
      this.session = r.estado;
      if (!['ayuda', 'prescribir', 'comparar', 'ventana'].includes(operacion)) {
        this.preview = r.previa || null;
      }
      if (operacion === 'previsualizar') this.missingWindow = r.previa?.ventana || null;
      if (r.ventana) this.missingWindow = r.ventana;
      if (['aplicar', 'deshacer', 'quitar_paso', 'reiniciar'].includes(operacion)) {
        this.missingWindow = null;
        this.selectedNeighborRow = null;
      }
      if (operacion === 'ventana' && extra.fila) this.selectedNeighborRow = extra.fila;
      if (operacion === 'aplicar') {
        this.notice = 'Paso guardado en borrador v' + this.session.dataset_version + ' (el CSV original sigue intacto; el CSV limpio se crea al confirmar F3).';
        this.pendingEval = null;
      }
      if (operacion === 'deshacer') {
        this.notice = 'Último paso revertido desde el CSV original intacto.';
        this.pendingEval = null;
      }
      if (operacion === 'quitar_paso') {
        this.notice = 'Paso quitado del borrador. Datos recalculados desde el CSV original intacto.';
        this.pendingEval = null;
      }
      if (operacion === 'reiniciar') {
        this.notice = 'Borrador reiniciado: volviste al CSV original intacto.';
        this.pendingEval = null;
      }
      if (['ayuda', 'prescribir'].includes(operacion) && this.session.nivel > 1 && !this.session.completada) {
        this.assistOpen = true;
        await this.cargarApoyo();
      }
    } catch (e) {
      this.error = e.message;
    } finally {
      this.busy = false;
      this.render();
    }
  }

  async cargarApoyo() {
    const prescribir = this.session.nivel === 4;
    const r = await this.api(prescribir ? '/api/fase3/operacion' : '/api/fase3/apoyo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-SiGAD-Phase3': this.session.sesion },
      body: JSON.stringify({
        revision: this.session.revision,
        ...(prescribir ? { operacion: 'resolver_prescripcion' } : {}),
      }),
    });
    this.session = r.estado;
    if (prescribir) {
      this.preview = null;
      this.pendingEval = null;
      this.missingWindow = null;
      this.selectedNeighborRow = null;
      this.notice = 'Preparación prescrita aplicada. El dataset está listo para Análisis.';
    }
  }

  async evaluatePreparation() {
    if (this.busy) return;
    const texto = (this.justificacion || '').trim();
    this.busy = true;
    this.error = '';
    this.notice = '';
    this.render();
    try {
      const clave = texto + '|' + this.session.dataset_version + '|' + this.session.historial.length;
      if (this.pendingEval?.clave !== clave) {
        this.pendingEval = { clave, justificacion: texto, intento: crypto.randomUUID() };
      }
      const estado = await this.api('/api/fase3/evaluar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-SiGAD-Phase3': this.session.sesion },
        body: JSON.stringify({
          revision: this.session.revision,
          justificacion: this.pendingEval.justificacion,
          intento: this.pendingEval.intento
        })
      });
      this.session = estado;
      this.pendingEval = null;
      this.assistOpen = true;
      if (estado.completada) {
        this.notice = 'Dataset preparado confirmado (v' + estado.dataset_version + '). Listo para Fase 4.';
      } else if (estado.nivel > 1) {
        await this.cargarApoyo();
      }
    } catch (e) {
      this.error = e.message;
    } finally {
      this.busy = false;
      this.render();
    }
  }

  previewSuggestedStep(paso) {
    if (!paso) return;
    if (paso.accion === 'construir_fecha') {
      this.step = 'fecha';
      this.chartView = 'principal';
      this.choice = 'construir_fecha';
      this.preview = null;
      this.missingWindow = null;
      this.action('previsualizar', { accion: 'construir_fecha' });
      return;
    }
    if (paso.etapa) {
      this.step = paso.etapa;
      if (paso.etapa === 'escalas') {
        if (this.session.medidas.includes(paso.columna)) this.scaleColumns = [paso.columna];
      } else if (this.session.variables.includes(paso.columna)) {
        this.column = paso.columna;
      }
    } else if (['normalizar', 'estandarizar'].includes(paso.accion)) {
      this.step = 'escalas';
      if (this.session.medidas.includes(paso.columna)) this.scaleColumns = [paso.columna];
    } else if (['limitar_iqr', 'winsorizar', 'log1p', 'excluir_atipicos'].includes(paso.accion)) {
      this.step = 'atipicos';
      this.column = paso.columna;
    } else if (paso.accion === 'conservar') {
      if (this.session.variables.includes(paso.columna)) this.column = paso.columna;
    } else {
      this.step = 'nulos';
      if (this.session.variables.includes(paso.columna)) this.column = paso.columna;
    }
    this.chartView = 'principal';
    this.choice = paso.accion;
    this.preview = null;
    this.missingWindow = null;
    this.action('previsualizar');
  }

  isPlanStepDone(tarea) {
    const s = this.session;
    if (!s) return false;
    const acc = (tarea.accion || '').toLowerCase();
    const vars = tarea.variables || [];
    const hist = s.historial || [];
    const hasHist = (acciones, cols = vars) => hist.some(h =>
      acciones.includes(h.accion) && (!cols.length || cols.includes(h.columna) || (h.variables || []).some(v => cols.includes(v)))
    );

    if (/utilizar las variables|seleccionar.*variable/.test(acc)) return true;
    if (/fecha|datetime|temporal/.test(acc)) {
      return hist.some(h => h.accion === 'construir_fecha') || (s.variables || []).includes('datetime');
    }
    if (/conservar.*unidad|mantener.*unidad/.test(acc)) {
      return !hasHist(['normalizar', 'estandarizar']);
    }
    if (/normaliz|estandariz|reescal|z-score|escala/.test(acc)) {
      return hasHist(['normalizar', 'estandarizar', 'conservar']);
    }
    if (/at[ií]pic|extremo|iqr|recort|winsor|log/.test(acc)) {
      return hasHist(['limitar_iqr', 'winsorizar', 'log1p', 'excluir_atipicos', 'conservar']);
    }
    if (/faltant|nulo|imput|vac[ií]|complet/.test(acc)) {
      const nulosAct = vars.reduce((n, v) => n + (s.datos?.nulos?.[v] || 0), 0);
      return hasHist(['media', 'mediana', 'moda', 'excluir_nulos', 'conservar']) || nulosAct === 0;
    }
    return hist.some(h => vars.includes(h.columna));
  }

  focusPlanStep(tarea, idx = null) {
    this.activePlanIdx = idx;
    this.notice = '';
    this.error = '';
    const col = (tarea.variables || []).find(v => this.session.variables.includes(v));
    const acc = (tarea.accion || '').toLowerCase();
    const avail = new Set(this.availableSteps().map(([id]) => id));
    if (/utilizar las variables|seleccionar.*variable/.test(acc)) {
      this.notice = '✓ Ya estás trabajando con las variables seleccionadas de tu plan.';
      this.render();
      return;
    }
    if (/conservar.*unidad|mantener.*unidad/.test(acc)) {
      this.notice = this.isPlanStepDone(tarea)
        ? '✓ Ya estás conservando las unidades originales (no hace falta escalar).'
        : 'Aplicaste un escalado; usa «Deshacer» si deseas volver a las unidades originales.';
      this.render();
      return;
    }
    if (/fecha|datetime|temporal/.test(acc)) {
      this.step = 'fecha';
      this.chartView = 'principal';
      this.missingWindow = null;
      if (this.needsDatetimeAction()) {
        this.choice = 'construir_fecha';
        this.preview = null;
        this.action('previsualizar', { accion: 'construir_fecha' });
      } else {
        this.choice = null;
        this.preview = null;
        this.notice = '✓ La columna de fecha (datetime) ya fue construida en tu borrador.';
        this.render();
      }
      return;
    }
    if ((acc.includes('escala') || acc.includes('normaliz') || acc.includes('estandariz')) && avail.has('escalas')) {
      this.step = 'escalas';
      if (col && this.session.medidas.includes(col)) this.scaleColumns = [col];
    } else if ((acc.includes('atípico') || acc.includes('atipico') || acc.includes('iqr') || acc.includes('extremo')) && avail.has('atipicos')) {
      this.step = 'atipicos';
      if (col) this.column = col;
    } else if (avail.has('nulos')) {
      this.step = 'nulos';
      if (col) this.column = col;
    } else {
      this.step = [...avail][0] || 'nulos';
      if (col) this.column = col;
    }
    this.chartView = 'principal';
    this.choice = null;
    this.preview = null;
    this.missingWindow = null;
    this.render();
  }

  options() {
    if (this.step === 'nulos') {
      const esNum = this.session?.datos?.numericas?.includes(this.column);
      return esNum ? [
        ['conservar', 'Conservar nulos', 'Mantiene los huecos reales sin inventar valores.'],
        ['media', 'Imputar media', 'Rellena nulos con el promedio; sensible a extremos.'],
        ['mediana', 'Imputar mediana', 'Rellena nulos con el valor central; resiste extremos.'],
        ['excluir_nulos', 'Excluir filas', 'Elimina registros incompletos; reduce cobertura.']
      ] : [
        ['conservar', 'Conservar nulos', 'Mantiene los huecos reales sin inventar categorías.'],
        ['moda', 'Imputar moda', 'Rellena vacíos con la categoría más frecuente.'],
        ['excluir_nulos', 'Excluir filas', 'Elimina registros incompletos; reduce cobertura.']
      ];
    }
    if (this.step === 'atipicos') {
      return [
        ['conservar', 'Conservar extremos', 'Mantiene episodios reales sin modificar mediciones; usar mediana e IQR.'],
        ['limitar_iqr', 'Recorte IQR (Capping)', 'Acota valores fuera de [Q1 − 1,5·IQR, Q3 + 1,5·IQR] sin perder filas.'],
        ['winsorizar', 'Winsorizar (P5–P95)', 'Reemplaza solo el 5% inferior y superior por los percentiles 5 y 95; conserva todas las filas.'],
        ['log1p', 'Transformar log(1+x)', 'Comprime colas largas con asimetría positiva sin borrar picos (valores ≥ 0).'],
        ['excluir_atipicos', 'Excluir extremos', 'Elimina filas fuera de IQR y sus demás columnas.']
      ];
    }
    if (this.step === 'fecha') {
      return [
        ['construir_fecha', 'Unir fecha (datetime)', 'Combina year, month, day y hour en una sola columna datetime continua.'],
      ];
    }
    return [
      ['conservar', 'Conservar unidades', 'Mantiene magnitudes originales para interpretar valores.'],
      ['normalizar', 'Min–Max (0–1)', 'Reescala al rango [0, 1] para comparar formas.'],
      ['estandarizar', 'Z-Score', 'Centra en media 0 y desviación estándar 1; más estable con extremos.']
    ];
  }

  explainChoice() {
    if (!this.choice) return '';
    const s = this.session;
    const showDiag = s?.modo_sesion === 'entrenamiento' && (s?.nivel || 1) >= 2;
    const d = s?.datos?.diagnostico?.[this.column] || null;
    const asim = d?.asimetria ?? 0;
    const esAsim = Math.abs(asim) >= 0.8 || (d?.candidatos || 0) > 0;
    const media = d?.media != null ? d.media.toFixed(1) : '—';
    const med = d?.mediana != null ? d.mediana.toFixed(1) : '—';
    const nulos = s?.datos?.nulos?.[this.column] || 0;
    const cand = d?.candidatos || 0;

    const opt = s?.diagnostico_optimo?.[this.column] || null;
    const pctSec = opt?.pct_en_secuencia;
    const seqMsg = (showDiag && pctSec != null)
      ? (pctSec >= 50
        ? ` En ${this.column}, el ${pctSec}% de los extremos siguen una secuencia continua con sus vecinos (episodios reales).`
        : ` En ${this.column}, solo el ${pctSec}% de los extremos siguen secuencia con sus vecinos (picos aislados).`)
      : '';

    if (this.choice === 'media') {
      if (!showDiag) return `Imputar media: rellena los ${nulos.toLocaleString('es-PE')} vacíos con el promedio aritmético (${media}) sin eliminar filas.`;
      return esAsim
        ? `Imputar media rellena los ${nulos.toLocaleString('es-PE')} vacíos con el promedio (${media}). Ojo: en ${this.column} la asimetría es ${asim >= 0 ? '+' : ''}${asim} (mediana ${med}), así que los picos altos arrastran la media hacia arriba.`
        : `Imputar media rellena los ${nulos.toLocaleString('es-PE')} vacíos con el promedio (${media}). Como la distribución es simétrica (asimetría ${asim >= 0 ? '+' : ''}${asim}), la media representa bien el centro.`;
    }
    if (this.choice === 'mediana') {
      if (!showDiag) return `Imputar mediana: rellena los ${nulos.toLocaleString('es-PE')} vacíos con el valor central (${med}) sin eliminar filas.`;
      return `Imputar mediana rellena los ${nulos.toLocaleString('es-PE')} vacíos con el valor central (${med}). No se deja arrastrar por picos extremos${esAsim ? ` (útil con asimetría ${asim >= 0 ? '+' : ''}${asim})` : ''}.`;
    }
    if (this.choice === 'moda') {
      return `Imputar moda: completa los ${nulos.toLocaleString('es-PE')} vacíos con la categoría más frecuente de ${this.column}, sin borrar filas.`;
    }
    if (this.choice === 'excluir_nulos') {
      return `Excluir filas: elimina ${nulos.toLocaleString('es-PE')} filas completas incompletas (junto con sus demás columnas).`;
    }
    if (this.choice === 'conservar' && this.step === 'nulos') {
      return `Conservar nulos: mantiene los ${nulos.toLocaleString('es-PE')} huecos reales sin crear valores sintéticos.`;
    }
    if (this.choice === 'conservar' && this.step === 'atipicos') {
      return `Conservar extremos: mantiene los ${cand.toLocaleString('es-PE')} valores fuera de IQR sin alterar las unidades reales.${seqMsg}`;
    }
    if (this.choice === 'limitar_iqr') {
      return `Recorte IQR (Capping): acota solo los valores fuera de [Q1−1.5·IQR, Q3+1.5·IQR] al límite del bigote sin borrar filas.${seqMsg}`;
    }
    if (this.choice === 'winsorizar') {
      return `Winsorizar (P5–P95): reemplaza el 5% más bajo y el 5% más alto por los percentiles 5 y 95 (10% total), conservando todas las filas.${seqMsg}`;
    }
    if (this.choice === 'log1p') {
      return `Transformar log(1+x): aplica escala logarítmica para comprimir colas largas positivas sin eliminar filas.${seqMsg}`;
    }
    if (this.choice === 'excluir_atipicos') {
      return `Excluir extremos: elimina ${cand.toLocaleString('es-PE')} filas completas fuera de IQR junto con sus demás columnas.${seqMsg}`;
    }
    if (this.choice === 'construir_fecha') {
      return 'Unir fecha (datetime): combina year, month, day y hour en una sola columna temporal ordenada sin alterar las demás medidas.';
    }
    if (this.choice === 'normalizar') {
      return 'Min–Max (0–1): reescala cada medida al rango [0, 1] para comparar formas de curvas con rangos distintos.';
    }
    if (this.choice === 'estandarizar') {
      return 'Z-Score: centra cada medida en media 0 y desviación estándar 1.';
    }
    return 'Conservar unidades: mantiene las magnitudes físicas originales de cada variable.';
  }

  detectDraftIssues() {
    const s = this.session;
    const hist = s?.historial || [];
    const diagOpt = s?.diagnostico_optimo || {};
    const avail = new Set(this.availableSteps().map(([id]) => id));
    const issues = [];

    hist.forEach((h, indice) => {
      const col = h.columna;
      const opt = diagOpt[col] || {};
      const pctSec = opt.pct_en_secuencia;
      if (h.accion === 'log1p' && opt.atipicos_optimo === 'conservar') {
        issues.push({
          indice, col, accion: h.accion, step: 'atipicos',
          title: `Escala cambiada en ${col} (log1p)`,
          body: `Tu pregunta analiza la evolución en unidades reales, pero log1p cambió el eje Y de ${col}.`,
          cue: `Si el ${pctSec ?? 50}% de los extremos forman episodios reales, ¿qué pierdes al cambiar sus unidades?`,
          btnLabel: 'Ver Atípicos →',
        });
      } else if (['limitar_iqr', 'winsorizar', 'excluir_atipicos'].includes(h.accion)
                 && (pctSec ?? 0) >= 50 && opt.atipicos_optimo !== h.accion) {
        const verbo = h.accion === 'excluir_atipicos' ? 'Eliminaste filas con picos' : 'Recortaste picos reales';
        issues.push({
          indice, col, accion: h.accion, step: 'atipicos',
          title: `${verbo} en ${col} (${h.accion})`,
          body: `En ${col}, el ${pctSec}% de los extremos siguen una secuencia continua con sus vecinos (episodios reales, no fallos aislados).`,
          cue: 'Quita este paso para restaurar los picos originales y pulsa un punto ámbar en Dispersión para ver sus vecinos.',
          btnLabel: 'Ver Dispersión y vecinos →',
        });
      } else if (h.accion === 'media' && opt.nulos_optimo === 'mediana' && Math.abs(opt.asimetria ?? 0) >= 0.8) {
        issues.push({
          indice, col, accion: h.accion, step: 'nulos',
          title: `Relleno sensible a picos en ${col} (media)`,
          body: `En ${col} la asimetría es ${opt.asimetria >= 0 ? '+' : ''}${opt.asimetria} (media ${opt.media} vs. mediana ${opt.mediana}). Los picos altos desplazan el promedio.`,
          cue: 'Quita «media» para comparar en el gráfico KDE qué medida de centro resiste mejor los picos.',
          btnLabel: 'Ver gráfico KDE →',
        });
      } else if (['normalizar', 'estandarizar'].includes(h.accion) && !avail.has('escalas')) {
        issues.push({
          indice, col, accion: h.accion, step: 'escalas',
          title: `Escalado no requerido en ${col} (${h.accion})`,
          body: `Reescalaste ${col}, pero tu plan conserva las unidades reales para interpretar el Goal.`,
          cue: 'Quita este paso para volver a las magnitudes físicas originales.',
        });
      }
    });
    return issues;
  }

  buildIssueCard(iss, jumpTo) {
    const card = this.node('div', null, 'f3-n2-card is-warn');
    card.append(
      this.node('span', '⚠ Revisar paso en borrador', 'f3-n2-badge is-warn'),
      this.node('strong', iss.title),
      this.node('p', iss.body),
    );
    if (iss.cue) card.append(this.node('p', iss.cue, 'f1-note'));
    const row = this.node('div', null, 'f3-n2-actions');
    row.append(
      this.button(`Quitar «${iss.accion}»`, () => this.action('quitar_paso', { indice: iss.indice }), 'f3-btn-sm'),
    );
    if (iss.btnLabel && jumpTo) {
      row.append(this.button(iss.btnLabel, () => jumpTo(iss.step, iss.col, 'principal'), 'f3-btn-ghost f3-btn-sm'));
    }
    card.append(row);
    return card;
  }

  choiceToneN3() {
    const s = this.session;
    if (!this.choice || s?.modo_sesion !== 'entrenamiento' || (s?.nivel || 1) < 3) return '';
    const opt = s?.diagnostico_optimo?.[this.column] || {};
    const pctSec = opt.pct_en_secuencia ?? 0;
    const asim = Math.abs(opt.asimetria ?? 0);
    if (this.choice === 'construir_fecha') return 'ok';
    if (this.step === 'nulos') {
      if (this.choice === 'media' && opt.nulos_optimo === 'mediana' && asim >= 0.8) return 'warn';
      if (this.choice === 'excluir_nulos') return 'warn';
      if (this.choice === opt.nulos_optimo || this.choice === 'conservar') return 'ok';
    }
    if (this.step === 'atipicos') {
      if (this.choice === 'log1p' && opt.atipicos_optimo === 'conservar') return 'warn';
      if (['limitar_iqr', 'winsorizar', 'excluir_atipicos'].includes(this.choice) && pctSec >= 50 && opt.atipicos_optimo !== this.choice) return 'warn';
      if (this.choice === opt.atipicos_optimo) return 'ok';
    }
    if (this.step === 'escalas') {
      return this.choice === 'conservar' ? 'ok' : '';
    }
    return '';
  }

  buildN3Dirigir() {
    const s = this.session;
    const wrap = this.node('div', null, 'f3-n2-stack');
    const col = this.column;
    const d = s?.datos?.diagnostico?.[col] || {};
    const opt = s?.diagnostico_optimo?.[col] || {};
    const nulos = s?.datos?.nulos?.[col] || 0;
    const cand = d.candidatos || opt.candidatos_iqr || 0;
    const pctSec = opt.pct_en_secuencia;
    const esSec = pctSec != null && pctSec >= 50;
    const asim = d.asimetria ?? opt.asimetria ?? 0;
    const esAsim = Math.abs(asim) >= 0.8 || cand > 0;
    const avail = this.availableSteps();

    const jumpTo = (stepId, targetCol = null, chartView = 'principal') => {
      this.step = stepId;
      if (targetCol && s.variables.includes(targetCol)) this.column = targetCol;
      this.chartView = chartView;
      this.choice = null;
      this.preview = null;
      this.missingWindow = null;
      this.render();
    };

    // 1. Alertas ámbar de pasos errados en el borrador (para revertir en 1 clic)
    this.detectDraftIssues().forEach(iss => wrap.append(this.buildIssueCard(iss, jumpTo)));

    // 2. Cabecera de guía para novatos sincronizada con la pestaña activa
    const curIdx = avail.findIndex(([id]) => id === this.step);
    const curLabel = avail[curIdx]?.[1] || 'Preparación';
    const nextTab = curIdx >= 0 && curIdx + 1 < avail.length ? avail[curIdx + 1] : null;
    const intro = this.node('div', null, 'f3-n2-card');
    const introHead = this.node('div', null, 'f3-n3-head');
    introHead.append(this.node('span', `Paso ${curIdx + 1} de ${avail.length} · ${curLabel}`, 'f3-n2-badge'));
    if (nextTab) {
      introHead.append(this.button(`Ir a ${nextTab[1]} →`, () => jumpTo(nextTab[0]), 'f3-btn-ghost f3-btn-sm'));
    }
    intro.append(introHead);

    let opciones = [];
    if (this.step === 'fecha') {
      const pendiente = this.needsDatetimeAction();
      intro.append(
        this.node('strong', pendiente ? '¿Por qué empezar por Fecha?' : '✓ Fecha lista en tu borrador'),
        this.node('p', pendiente
          ? 'Unir year, month, day y hour en datetime ordena la línea de tiempo para revisar vecinos y gráficos en Fase 4 sin modificar tus mediciones.'
          : 'La columna datetime ya está creada. Continúa con el siguiente paso arriba o usando el botón «Ir a Atípicos →».'),
      );
      if (pendiente) {
        opciones = [{
          titulo: 'Unir columnas en datetime',
          pro: 'Crea un eje temporal continuo y conserva todas tus columnas originales intactas.',
          contra: 'Ninguno: no borra filas ni cambia unidades.',
          paso: { columna: 'datetime', accion: 'construir_fecha' },
        }];
      }
    } else if (this.step === 'atipicos') {
      intro.append(
        this.node('strong', `Compara opciones para Atípicos en ${col}`),
        this.node('p', cand > 0
          ? `Hay ${cand.toLocaleString('es-PE')} valores extremos${pctSec != null ? ` (${pctSec}% siguen una secuencia continua con sus vecinos)` : ''}. Prueba las alternativas abajo y mira el cambio en el gráfico antes de guardar.`
          : `No se detectan extremos fuera de IQR en ${col}. Puedes avanzar a Nulos.`),
      );
      if (cand > 0) {
        opciones = [
          {
            titulo: 'Conservar extremos en unidades reales',
            pro: esSec
              ? `Mantiene intactos los ${cand.toLocaleString('es-PE')} picos reales (${pctSec}% en secuencia con vecinos) y las unidades físicas.`
              : `Conserva todas las filas y magnitudes físicas originales de ${col}.`,
            contra: esSec
              ? 'La media subirá por los picos; en Fase 4 conviene apoyarse en mediana e IQR.'
              : 'Si son errores aislados de sensor, pueden distorsionar promedios.',
            paso: { columna: col, accion: 'conservar', etapa: 'atipicos' },
          },
          {
            titulo: 'Recorte IQR (Capping)',
            pro: 'Acota solo los valores fuera de [Q1−1.5·IQR, Q3+1.5·IQR] sin borrar ninguna fila.',
            contra: esSec
              ? 'Aplana picos que en realidad forman episodios continuos en secuencia.'
              : 'Oculta el valor máximo original del extremo.',
            paso: { columna: col, accion: 'limitar_iqr' },
          },
          {
            titulo: 'Transformar log(1+x)',
            pro: `Comprime colas largas positivas (asimetría ${asim >= 0 ? '+' : ''}${asim}) sin borrar filas.`,
            contra: 'Cambia el eje a escala logarítmica; pierdes la lectura directa en unidades originales.',
            paso: { columna: col, accion: 'log1p' },
          },
        ];
      }
    } else if (this.step === 'nulos') {
      intro.append(
        this.node('strong', `Compara opciones para Nulos en ${col}`),
        this.node('p', nulos > 0
          ? `Quedan ${nulos.toLocaleString('es-PE')} vacíos en ${col}${d.media != null ? ` (media ${d.media.toFixed(1)} vs. mediana ${d.mediana.toFixed(1)}, asimetría ${asim >= 0 ? '+' : ''}${asim})` : ''}. Compara sus ventajas y riesgos.`
          : `${col} ya tiene 0 vacíos. Revisa el checklist a la izquierda o pulsa «Confirmar F3 →».`),
      );
      if (nulos > 0) {
        if (s.datos?.numericas?.includes(col)) {
          opciones = [
            {
              titulo: 'Imputar con mediana',
              pro: `Rellena los ${nulos.toLocaleString('es-PE')} vacíos con el valor central (${d.mediana?.toFixed(1) ?? '—'}); resiste picos extremos sin perder filas.`,
              contra: 'Agrupa los valores rellenados en un mismo punto central.',
              paso: { columna: col, accion: 'mediana' },
            },
            {
              titulo: 'Imputar con media',
              pro: `Usa el promedio aritmético (${d.media?.toFixed(1) ?? '—'}) conservando todas las filas.`,
              contra: esAsim
                ? `Con asimetría ${asim >= 0 ? '+' : ''}${asim}, los picos arrastran la media por encima del valor típico.`
                : 'Reduce ligeramente la dispersión de la serie.',
              paso: { columna: col, accion: 'media' },
            },
            {
              titulo: 'Conservar vacíos sin inventar datos',
              pro: 'No crea valores sintéticos; los gráficos usan solo mediciones observadas.',
              contra: 'Los huecos permanecen en la serie temporal.',
              paso: { columna: col, accion: 'conservar', etapa: 'nulos' },
            },
          ];
        } else {
          opciones = [
            {
              titulo: 'Imputar con moda',
              pro: `Completa los ${nulos.toLocaleString('es-PE')} vacíos con la categoría más frecuente sin perder filas.`,
              contra: 'Aumenta ligeramente el peso de la categoría dominante.',
              paso: { columna: col, accion: 'moda' },
            },
            {
              titulo: 'Conservar vacíos',
              pro: 'Mantiene las categorías observadas sin inventar etiquetas.',
              contra: 'Deja registros incompletos en los conteos.',
              paso: { columna: col, accion: 'conservar', etapa: 'nulos' },
            },
          ];
        }
      }
    } else {
      intro.append(
        this.node('strong', 'Compara opciones de Escala'),
        this.node('p', 'Elige según tu pregunta: unidades reales vs. comparar curvas con rangos muy distintos.'),
      );
      opciones = [
        {
          titulo: 'Conservar unidades originales',
          pro: 'Permite leer valores físicos directos (ej. µg/m³ o °C).',
          contra: 'Si graficas dos variables de rangos muy distintos juntas, una se verá más plana.',
          paso: { columna: col, accion: 'conservar', etapa: 'escalas' },
        },
        {
          titulo: 'Normalizar Min–Max (0–1)',
          pro: 'Pone todas las medidas en [0, 1] para comparar formas y ciclos.',
          contra: 'Pierde las unidades originales y es sensible a picos extremos.',
          paso: { columna: col, accion: 'normalizar' },
        },
        {
          titulo: 'Estandarizar (Z-Score)',
          pro: 'Centra en media 0 y desviación estándar 1; más estable con extremos.',
          contra: 'Se interpreta en desviaciones estándar, no en unidades originales.',
          paso: { columna: col, accion: 'estandarizar' },
        },
      ];
    }

    wrap.append(intro);

    opciones.forEach(op => {
      const card = this.node('div', null, 'f3-guide-opt f3-n3-opt');
      card.append(this.node('strong', op.titulo));
      const pro = this.node('p', `✓ ${op.pro}`, 'f3-opt-pro');
      const con = this.node('p', `⚠ ${op.contra}`, 'f3-opt-con');
      const btn = this.button('Probar vista previa', () => this.previewSuggestedStep(op.paso), 'f3-btn-sm');
      if (this.choice === op.paso.accion && (op.paso.accion === 'construir_fecha' || this.column === op.paso.columna)) {
        btn.textContent = 'Viendo previa arriba ↑';
        btn.classList.add('is-active');
      }
      card.append(pro, con, btn);
      wrap.append(card);
    });

    return wrap;
  }

  buildN4Prescribir() {
    const s = this.session;
    const wrap = this.node('div', null, 'f3-n2-stack');
    const pasos = s.apoyo?.pasos || s.dataset_preparado?.historial || [];
    if (!s.completada) {
      wrap.append(this.node('p', this.busy ? 'Preparando el dataset…' : 'La preparación prescrita está pendiente.'));
      return wrap;
    }
    const nombres = {
      conservar: 'Conservar valores', media: 'Completar faltantes con la media',
      mediana: 'Completar faltantes con la mediana', excluir_nulos: 'Usar registros completos',
      construir_fecha: 'Construir fecha y hora',
    };
    pasos.forEach(paso => {
      const card = this.node('div', null, 'f3-guide-opt');
      card.append(
        this.node('strong', `${paso.columna} · ${nombres[paso.accion] || paso.accion}`),
        this.node('p', paso.justificacion),
      );
      if (paso.parametros?.valor != null) {
        card.append(this.node('p', `Valor de imputación: ${paso.parametros.valor.toLocaleString('es-PE', { maximumSignificantDigits: 8 })}`));
      }
      if (paso.parametros?.columnas?.length) {
        card.append(this.node('p', `Columnas de origen: ${paso.parametros.columnas.join(', ')}`));
      }
      if (paso.cambios) card.append(this.node('p', `Registros afectados: ${paso.cambios}`));
      wrap.append(card);
    });
    return wrap;
  }

  buildN2Orientacion() {
    const s = this.session;
    const wrap = this.node('div', null, 'f3-n2-stack');
    const hist = s?.historial || [];
    const diagOpt = s?.diagnostico_optimo || {};
    const tarjetas = [];

    const jumpTo = (stepId, col = null, chartView = 'principal') => {
      this.step = stepId;
      if (col && s.variables.includes(col)) this.column = col;
      this.chartView = chartView;
      this.choice = null;
      this.preview = null;
      this.missingWindow = null;
      this.render();
    };

    const addCard = ({ badge, title, body, cue = '', btnLabel = '', onClick = null }) => {
      const card = this.node('div', null, 'f3-n2-card');
      card.append(
        this.node('span', badge, 'f3-n2-badge'),
        this.node('strong', title),
        this.node('p', body),
      );
      if (cue) card.append(this.node('p', cue, 'f1-note'));
      if (btnLabel && onClick) {
        card.append(this.button(btnLabel, onClick, 'f3-btn-sm'));
      }
      tarjetas.push(card);
    };

    // 1. Detectar TODOS los pasos aplicados en el borrador que chocan con los datos o el Goal
    this.detectDraftIssues().forEach(iss => tarjetas.push(this.buildIssueCard(iss, jumpTo)));

    // 2. Pasos pendientes en orden metodológico: 1. Fecha -> 2. Atípicos -> 3. Nulos
    if (this.needsDatetimeAction()) {
      addCard({
        badge: '1 · Pendiente: Fecha',
        title: 'Unir columnas temporales',
        body: 'Las columnas de fecha siguen separadas (year, month, day, hour). Ordenar el eje temporal es el primer paso antes de revisar vecinos y huecos.',
        btnLabel: 'Ir a Fecha →',
        onClick: () => jumpTo('fecha'),
      });
    }

    const medidasObjetivo = (s.medidas || []).length ? s.medidas : (s.datos?.numericas || []);
    medidasObjetivo.forEach(col => {
      const opt = diagOpt[col] || {};
      const d = s?.datos?.diagnostico?.[col] || {};
      const cand = d.candidatos || opt.candidatos_iqr || 0;
      const tieneDecAtip = hist.some(h => h.columna === col && ['conservar', 'limitar_iqr', 'winsorizar', 'log1p', 'excluir_atipicos'].includes(h.accion));
      if (cand > 0 && !tieneDecAtip) {
        const pct = opt.pct_en_secuencia;
        addCard({
          badge: '2 · Pendiente: Atípicos',
          title: `Revisar extremos en ${col}`,
          body: `Hay ${cand.toLocaleString('es-PE')} valores fuera de IQR${pct != null ? ` (${pct}% en secuencia continua con sus vecinos)` : ''}. Revisa primero los extremos antes de imputar nulos.`,
          cue: 'Haz clic en un punto ámbar del gráfico para inspeccionar sus registros vecinos y decide si son episodios reales o fallos aislados.',
          btnLabel: 'Ir a Dispersión y vecinos →',
          onClick: () => jumpTo('atipicos', col, 'principal'),
        });
      }
    });

    (s.variables || []).forEach(col => {
      const nulosAct = s?.datos?.nulos?.[col] || 0;
      const tieneDecNul = hist.some(h => h.columna === col && ['mediana', 'media', 'moda', 'excluir_nulos', 'conservar'].includes(h.accion));
      if (nulosAct > 0 && !tieneDecNul) {
        const d = s?.datos?.diagnostico?.[col];
        const esNum = s.datos?.numericas?.includes(col) && d;
        const asim = d?.asimetria ?? 0;
        addCard({
          badge: '3 · Pendiente: Nulos',
          title: `Atender ${nulosAct.toLocaleString('es-PE')} vacíos en ${col}`,
          body: esNum
            ? `Asimetría ${asim >= 0 ? '+' : ''}${asim} · Media ${d.media.toFixed(1)} vs. Mediana ${d.mediana.toFixed(1)}.`
            : `${col} es una variable categórica con ${nulosAct.toLocaleString('es-PE')} vacíos.`,
          cue: esNum
            ? (Math.abs(asim) >= 0.8 || (d.candidatos || 0) > 0
              ? 'Observa la separación entre media y mediana en KDE: ¿qué medida de centro resiste mejor los picos sin borrar filas?'
              : 'Compara en el gráfico KDE y en «Huecos y vecinos» cómo afectan las opciones antes de guardar.')
            : 'Previsualiza las opciones disponibles en Nulos y observa el cambio en filas y distribución.',
          btnLabel: 'Ir a gráfico KDE (Nulos) →',
          onClick: () => jumpTo('nulos', col, 'principal'),
        });
      }
    });

    if (!tarjetas.length) {
      addCard({
        badge: '✓ Checklist cubierto',
        title: 'Verifica tu Antes vs. Después',
        body: 'Ya atendiste los puntos principales de tu plan. Revisa los KPIs (Filas y Nulos) y pulsa «Confirmar F3 →» cuando estés listo.',
      });
    }

    tarjetas.forEach(c => wrap.append(c));
    return wrap;
  }

  /* ==================== GRÁFICOS (1 vista enfocada a la vez) ==================== */

  kdeChart(data) {
    const kde = data.kde?.[this.column];
    if (!kde || !kde.x?.length) return null;
    const series = [
      ['original', 'Observados', '#137c87'],
      ['media', 'Con media', '#1d5bd6'],
      ['mediana', 'Con mediana', '#8b5cf6']
    ];
    const lo = kde.x[0], hi = kde.x.at(-1);
    const maxY = Math.max(...series.flatMap(([k]) => kde.curvas[k])) || 1;
    const x = v => 58 + (v - lo) / (hi - lo || 1) * 620;
    const y = v => 190 - v / maxY * 148;
    const svg = this.svg('svg', { viewBox: '0 0 710 236', role: 'img', 'aria-label': 'Distribución KDE de ' + this.column });
    [0, 0.5, 1].forEach(t => {
      svg.append(
        this.svg('line', { x1: 58, x2: 678, y1: y(t * maxY), y2: y(t * maxY), stroke: '#e5ebf3' }),
        this.svg('text', { x: 50, y: y(t * maxY) + 4, 'text-anchor': 'end' }, Number((t * maxY).toPrecision(3)))
      );
    });
    [0, 0.25, 0.5, 0.75, 1].forEach(t => {
      const v = lo + t * (hi - lo);
      svg.append(this.svg('text', { x: x(v), y: 210, 'text-anchor': 'middle' }, Number(v.toPrecision(4))));
    });
    series.forEach(([key, label, color], i) => {
      let d = '';
      kde.x.forEach((v, j) => { d += (j ? 'L' : 'M') + x(v) + ',' + y(kde.curvas[key][j]) + ' '; });
      const line = this.svg('path', { d, fill: 'none', stroke: color, 'stroke-width': this.choice === key ? 3 : 2, 'stroke-dasharray': ['none', '7,3', '3,3'][i] });
      line.append(this.svg('title', {}, label));
      svg.append(line);
    });
    svg.append(this.svg('text', { x: 368, y: 230, 'text-anchor': 'middle' }, this.column + ' (unidades actuales)'));

    const wrap = this.node('div');
    const leg = this.node('div', null, 'f3-legend-row');
    series.forEach(([key, label, color], i) => {
      const d = kde.estadisticas[key];
      const base = kde.estadisticas.original.desviacion;
      const pct = base ? 100 * (d.desviacion - base) / base : 0;
      const txt = label + ' · DE ' + d.desviacion.toFixed(2) + (key === 'original' ? '' : ' (' + (pct > 0 ? '+' : '') + pct.toFixed(1) + '%)');
      const sp = this.node('span', txt);
      sp.style.color = color;
      const sw = this.node('i');
      sw.style.borderTop = '3px ' + (i ? 'dashed' : 'solid') + ' ' + color;
      sp.prepend(sw);
      leg.append(sp);
    });
    wrap.append(leg, svg);
    return {
      el: wrap,
      note: kde.faltantes
        ? kde.faltantes + ' nulos y ' + kde.observados + ' observados. Misma rejilla y suavizado en las tres curvas.'
        : 'Esta variable no tiene valores nulos: las tres curvas coinciden.'
    };
  }

  missingMapChart(before, after) {
    const wrap = this.node('div');
    const original = before.graficos?.[this.column], result = after?.graficos?.[this.column];
    if (original) {
      const bands = this.node('div', null, 'f3-missing-map');
      [['Antes', null], ...(after ? [['Después', result]] : [])].forEach(([name, g]) => {
        const row = this.node('div');
        row.append(this.node('strong', name + ' (pulsa un bloque para ampliar)'));
        const track = this.node('div', null, 'f3-coverage-band');
        const map = new Map((g?.puntos || []).map(p => [p.x, p]));
        original.puntos.forEach(p => {
          const q = name === 'Antes' ? p : map.get(p.x);
          const n = p.total || 1;
          const avail = Math.min(p.disponibles, q?.disponibles || 0) / n * 100;
          const filled = Math.max(0, (q?.disponibles || 0) - p.disponibles) / n * 100;
          const miss = (q ? Math.max(0, q.total - q.disponibles) : 0) / n * 100;
          const b = this.button('', () => this.action('ventana', { fila: p.fila }));
          b.disabled = this.busy || !p.fila;
          b.style.background = p.total
            ? `linear-gradient(to top,#99d6cd 0% ${avail}%,#8b5cf6 ${avail}% ${avail + filled}%,#f59e0b ${avail + filled}% ${avail + filled + miss}%,#cbd5e1 ${avail + filled + miss}% 100%)`
            : '#cbd5e1';
          b.title = `${p.x}: ${q?.disponibles || 0} disponibles, ${q ? Math.max(0, q.total - q.disponibles) : 0} nulos`;
          track.append(b);
        });
        row.append(track);
        bands.append(row);
      });
      wrap.append(bands);
    }

    const records = this.missingWindow || this.preview?.ventana || before.ventanas?.[this.column] || [];
    if (records.length) {
      const nums = records.flatMap(p => [p.antes, p.despues]).filter(v => typeof v === 'number');
      const lo = Math.min(0, ...nums), hi = Math.max(1, ...nums);
      const y = v => 152 - (v - lo) / (hi - lo || 1) * 112;
      const x = i => 52 + i * 620 / Math.max(1, records.length - 1);
      const svg = this.svg('svg', { viewBox: '0 0 710 202', role: 'img', 'aria-label': 'Ventana ampliada de ' + this.column });
      [lo, (lo + hi) / 2, hi].forEach(v => svg.append(
        this.svg('line', { x1: 50, x2: 682, y1: y(v), y2: y(v), stroke: '#e5ebf3' }),
        this.svg('text', { x: 44, y: y(v) + 4, 'text-anchor': 'end' }, Number(v.toPrecision(4)))
      ));
      ['antes', ...(after ? ['despues'] : [])].forEach(key => {
        let d = '', conn = false;
        records.forEach((p, i) => {
          const v = p[key];
          if (typeof v !== 'number') { conn = false; return; }
          d += (conn ? 'L' : 'M') + x(i) + ',' + y(v) + ' ';
          conn = true;
        });
        svg.append(this.svg('path', { d, fill: 'none', stroke: key === 'antes' ? '#137c87' : '#1d5bd6', 'stroke-width': 1.6, 'stroke-dasharray': key === 'despues' ? '5,3' : 'none' }));
      });
      records.forEach((p, i) => {
        const val = after ? p.despues : p.antes;
        if (typeof val === 'number') {
          const dot = this.svg('circle', { cx: x(i), cy: y(val), r: p.imputado ? 4.8 : 3, fill: p.imputado ? '#8b5cf6' : '#137c87', tabindex: 0 });
          dot.append(this.svg('title', {}, `Fila ${p.fila} · ${p.fecha || 'Sin fecha'} · ${val}${p.imputado ? ' (imputado)' : ''}`));
          svg.append(dot);
        } else {
          svg.append(this.svg('text', { x: x(i), y: 170, 'text-anchor': 'middle', fill: '#b45309' }, p.eliminado ? '×' : '∅'));
        }
      });
      [...new Set([0, Math.floor((records.length - 1) / 2), records.length - 1])].forEach(i => {
        svg.append(this.svg('text', { x: x(i), y: 194, 'text-anchor': 'middle' }, 'Fila ' + records[i].fila));
      });
      wrap.append(svg);

      const centerIdx = records.findIndex(r => r.antes == null);
      const mid = centerIdx >= 0 ? centerIdx : Math.floor(records.length / 2);
      const slice = records.slice(Math.max(0, mid - 3), mid + 4);
      wrap.append(this.neighborsTable(slice, records[mid]?.fila, Boolean(after)));
    }
    return {
      el: wrap,
      note: 'Verde: original · Ámbar: nulo · Morado: imputado · Gris/×: excluido. Muestra hasta 31 registros vecinos.'
    };
  }

  neighborsTable(records, focusRow, hasAfter) {
    const box = this.node('div', null, 'f2v3-caption');
    box.style.marginTop = '8px';
    box.append(this.node('strong', focusRow ? `Registros vecinos alrededor de la fila ${focusRow}` : 'Registros vecinos'));
    const table = document.createElement('table');
    table.className = 'f2v3-mini-table';
    const thead = document.createElement('thead');
    const trH = document.createElement('tr');
    const cols = ['Fila', 'Fecha', `${this.column} (Antes)`, ...(hasAfter ? ['Después'] : [])];
    cols.forEach(c => trH.append(this.node('th', c)));
    thead.append(trH);
    table.append(thead);
    const tbody = document.createElement('tbody');
    records.forEach(r => {
      const tr = document.createElement('tr');
      if (r.fila === focusRow || r.antes == null) tr.className = 'is-me';
      tr.append(
        this.node('td', String(r.fila)),
        this.node('td', r.fecha ? String(r.fecha).replace('T', ' ').slice(0, 16) : '—'),
        this.node('td', r.antes == null ? 'Vacío (∅)' : String(Number(Number(r.antes).toFixed(2)))),
      );
      if (hasAfter) {
        const dTxt = r.eliminado ? 'Excluido (×)'
          : r.despues == null ? 'Vacío (∅)'
            : `${Number(Number(r.despues).toFixed(2))}${r.imputado ? ' (imputado)' : ''}`;
        tr.append(this.node('td', dTxt));
      }
      tbody.append(tr);
    });
    table.append(tbody);
    box.append(table);
    return box;
  }

  outlierScatterChart(before, after) {
    const d = before.diagnostico?.[this.column], upd = after?.diagnostico?.[this.column];
    const wrap = this.node('div');
    if (!d) { wrap.append(this.node('p', 'No hay mediciones numéricas válidas.')); return { el: wrap, note: '' }; }
    const pct = s => s.disponibles ? (100 * s.candidatos / s.disponibles).toFixed(2) : '0.00';
    const leg = this.node('div', null, 'f3-legend-row');
    leg.append(this.node('span', `Antes: ${d.candidatos.toLocaleString('es-PE')} candidatos (${pct(d)}%)`));
    if (upd) {
      const s2 = this.node('span', `Después: ${upd.candidatos.toLocaleString('es-PE')} candidatos (${pct(upd)}%)`);
      s2.style.color = '#1d5bd6';
      leg.append(s2);
    }
    const points = this.preview?.dispersion || d.dispersion || [];
    const lo = Math.min(0, d.minimo, upd?.minimo ?? d.minimo);
    const hi = Math.max(1, d.maximo, upd?.maximo ?? d.maximo);
    const lastRow = Math.max(1, ...points.map(p => p.fila));
    const x = f => 56 + (f - 1) / Math.max(1, lastRow - 1) * 620;
    const y = v => 205 - (v - lo) / (hi - lo || 1) * 165;
    const svg = this.svg('svg', { viewBox: '0 0 710 245', role: 'img', 'aria-label': 'Mediciones individuales de ' + this.column });
    [lo, (hi + lo) / 2, hi].forEach(v => svg.append(
      this.svg('line', { x1: 56, x2: 678, y1: y(v), y2: y(v), stroke: '#e5ebf3' }),
      this.svg('text', { x: 48, y: y(v) + 4, 'text-anchor': 'end' }, Number(v.toPrecision(4)))
    ));
    [['media', '#1d5bd6', 'none'], ['q1', '#8b5cf6', '5,4'], ['q3', '#8b5cf6', '5,4']].forEach(([k, color, dash]) => {
      const line = this.svg('line', { x1: 56, x2: 678, y1: y(d[k]), y2: y(d[k]), stroke: color, 'stroke-dasharray': dash, opacity: 0.7 });
      line.append(this.svg('title', {}, `${k}: ${d[k].toFixed(3)}`));
      svg.append(line);
    });
    points.forEach(p => {
      const sel = this.selectedNeighborRow === p.fila;
      const dot = this.svg('circle', {
        cx: x(p.fila), cy: y(p.valor),
        r: sel ? 6.5 : (p.atipico ? 4.2 : 3),
        fill: p.atipico ? '#d97706' : '#137c87',
        stroke: sel ? '#18181b' : 'none', 'stroke-width': sel ? 2 : 0,
        opacity: sel ? 1 : 0.72, tabindex: 0, class: 'f2v3-click'
      });
      dot.append(this.svg('title', {}, `Fila ${p.fila} · ${p.valor}${p.atipico ? ' · candidato IQR (clic para ver vecinos)' : ' (clic para ver vecinos)'}`));
      dot.addEventListener('click', () => this.action('ventana', { fila: p.fila }));
      svg.append(dot);
      if (after && (p.eliminado || p.despues !== p.valor)) {
        if (p.eliminado) {
          svg.append(this.svg('text', { x: x(p.fila), y: y(p.valor) + 4, 'text-anchor': 'middle', fill: '#64748b' }, '×'));
        } else {
          svg.append(this.svg('line', { x1: x(p.fila), x2: x(p.fila), y1: y(p.valor), y2: y(p.despues), stroke: '#1d5bd6', opacity: 0.45 }));
          const np = this.svg('circle', { cx: x(p.fila), cy: y(p.despues), r: 3.5, fill: '#fff', stroke: '#1d5bd6', 'stroke-width': 1.6, tabindex: 0 });
          np.append(this.svg('title', {}, `Fila ${p.fila} · después ${p.despues}`));
          svg.append(np);
        }
      }
    });
    [1, Math.ceil(lastRow / 2), lastRow].forEach(f => svg.append(this.svg('text', { x: x(f), y: 226, 'text-anchor': 'middle' }, 'Fila ' + f)));
    wrap.append(leg, svg);
    if (this.missingWindow?.length && this.selectedNeighborRow) {
      const idxF = this.missingWindow.findIndex(r => r.fila === this.selectedNeighborRow);
      const mid = idxF >= 0 ? idxF : Math.floor(this.missingWindow.length / 2);
      const slice = this.missingWindow.slice(Math.max(0, mid - 3), mid + 4);
      wrap.append(this.neighborsTable(slice, this.selectedNeighborRow, Boolean(after)));
    } else {
      const hint = this.node('p', 'Pulsa cualquier punto ámbar (candidato IQR) en el gráfico para inspeccionar sus filas vecinas antes de decidir.', 'f2v3-caption');
      hint.style.marginTop = '6px';
      wrap.append(hint);
    }
    return {
      el: wrap,
      note: 'Verde: habitual · Ámbar: candidato IQR · Azul hueco: recortado · ×: excluido. Líneas: media, Q1 y Q3.'
    };
  }

  outlierBoxplotChart(before, after) {
    const datasets = [['Antes', before, '#137c87'], ...(after ? [['Después', after, '#1d5bd6']] : [])];
    const stats = datasets.map(([name, data, color]) => ({ name, color, stats: data.diagnostico?.[this.column] })).filter(s => s.stats);
    const wrap = this.node('div');
    if (!stats.length) { wrap.append(this.node('p', 'Sin mediciones numéricas válidas.')); return { el: wrap, note: '' }; }
    const escalaPropia = this.choice === 'log1p' && stats.length === 2;
    const leg = this.node('div', null, 'f3-legend-row');
    stats.forEach(s => {
      const d = s.stats;
      const sp = this.node('span', `${s.name}: med. ${d.mediana.toFixed(2)} · asim. ${(d.asimetria ?? 0).toFixed(2)} · ${d.candidatos} cand. IQR`);
      sp.style.color = s.color;
      leg.append(sp);
    });
    const svg = this.svg('svg', { viewBox: '0 0 710 245', role: 'img', 'aria-label': 'Boxplot comparativo de ' + this.column });
    if (escalaPropia) {
      // Escala propia por panel para que log(1+x) no quede aplastado frente a la escala original
      stats.forEach((s, i) => {
        const d = s.stats;
        const xLeft = i === 0 ? 58 : 395, xRight = i === 0 ? 330 : 680, cx = (xLeft + xRight) / 2 - 20;
        const lo = d.minimo, hi = d.maximo;
        const y = v => 202 - (v - lo) / (hi - lo || 1) * 158;
        [lo, (lo + hi) / 2, hi].forEach(v => svg.append(
          this.svg('line', { x1: xLeft, x2: xRight, y1: y(v), y2: y(v), stroke: '#e5ebf3' }),
          this.svg('text', { x: xLeft - 6, y: y(v) + 4, 'text-anchor': 'end' }, Number(v.toPrecision(3)))
        ));
        svg.append(
          this.svg('text', { x: cx + 10, y: 228, 'text-anchor': 'middle' }, i === 0 ? 'Antes (escala original)' : 'Después (escala log(1+x))'),
          this.svg('line', { x1: cx, x2: cx, y1: y(d.bigote_inferior), y2: y(d.bigote_superior), stroke: s.color, 'stroke-width': 2 }),
          this.svg('rect', { x: cx - 32, y: y(d.q3), width: 64, height: Math.max(2, y(d.q1) - y(d.q3)), fill: s.color, 'fill-opacity': 0.16, stroke: s.color, 'stroke-width': 2 })
        );
        [d.bigote_inferior, d.bigote_superior, d.mediana].forEach(v => svg.append(this.svg('line', { x1: cx - 32, x2: cx + 32, y1: y(v), y2: y(v), stroke: s.color, 'stroke-width': 2 })));
        d.puntos.forEach((p, j) => {
          svg.append(this.svg('circle', { cx: cx + 44 + (j % 5) * 4, cy: y(p.valor), r: p.atipico ? 3.2 : 2.3, fill: p.atipico ? '#d97706' : s.color, opacity: 0.7 }));
        });
      });
      wrap.append(leg, svg);
      return { el: wrap, note: 'Cada panel usa su propia escala vertical para comparar la reducción de asimetría tras log(1+x).' };
    }
    const lo = Math.min(...stats.map(s => s.stats.minimo)), hi = Math.max(...stats.map(s => s.stats.maximo));
    const y = v => 202 - (v - lo) / (hi - lo || 1) * 160;
    [lo, (lo + hi) / 2, hi].forEach(v => svg.append(
      this.svg('line', { x1: 60, x2: 680, y1: y(v), y2: y(v), stroke: '#e5ebf3' }),
      this.svg('text', { x: 52, y: y(v) + 4, 'text-anchor': 'end' }, Number(v.toPrecision(4)))
    ));
    stats.forEach((s, i) => {
      const cx = stats.length === 1 ? 360 : 235 + i * 260, d = s.stats;
      svg.append(
        this.svg('text', { x: cx, y: 228, 'text-anchor': 'middle' }, `${s.name} (med. ${d.mediana.toFixed(2)})`),
        this.svg('line', { x1: cx, x2: cx, y1: y(d.bigote_inferior), y2: y(d.bigote_superior), stroke: s.color, 'stroke-width': 2 }),
        this.svg('rect', { x: cx - 36, y: y(d.q3), width: 72, height: Math.max(2, y(d.q1) - y(d.q3)), fill: s.color, 'fill-opacity': 0.16, stroke: s.color, 'stroke-width': 2 })
      );
      [d.bigote_inferior, d.bigote_superior, d.mediana].forEach(v => svg.append(this.svg('line', { x1: cx - 36, x2: cx + 36, y1: y(v), y2: y(v), stroke: s.color, 'stroke-width': 2 })));
      d.puntos.forEach((p, j) => {
        svg.append(this.svg('circle', { cx: cx + 52 + (j % 6) * 4, cy: y(p.valor), r: p.atipico ? 3.2 : 2.3, fill: p.atipico ? '#d97706' : s.color, opacity: 0.7 }));
      });
    });
    wrap.append(leg, svg);
    return { el: wrap, note: 'Caja Q1–Q3 con misma escala vertical antes y después; puntos ámbar = candidatos IQR.' };
  }

  scaleChart(before, after) {
    const wrap = this.node('div');
    if (!this.scaleColumns.length) {
      wrap.append(this.node('p', 'Selecciona al menos una medida en el panel izquierdo.'));
      return { el: wrap, note: '' };
    }
    const colors = ['#137c87', '#1d5bd6', '#d97706', '#8b5cf6', '#db2777', '#16a34a'];
    const grid = this.node('div', null, 'f3-scale-grid');
    const labelDespues = this.choice === 'normalizar'
      ? 'escala Min–Max 0–1'
      : this.choice === 'estandarizar'
        ? 'Z-Score (media 0, DE 1)'
        : 'unidades reales';
    [['Antes (unidades reales)', before, false], ['Después (' + labelDespues + ')', after, this.choice === 'normalizar']].forEach(([title, data, norm]) => {
      const card = this.node('div', null, 'f3-scale-card');
      card.append(this.node('h4', title));
      if (!data) {
        card.append(this.node('p', 'Pulsa «Normalizar (0–1)» para ver la comparación.'));
        grid.append(card);
        return;
      }
      const series = this.scaleColumns.map((c, i) => ({ col: c, color: colors[i % colors.length], g: data.graficos?.[c] })).filter(s => s.g);
      const labels = [...new Set(series.flatMap(s => s.g.puntos.map(p => p.x)))].sort((a, b) =>
        series[0]?.g.temporal ? a.localeCompare(b) : Number(a.replace('Bloque ', '')) - Number(b.replace('Bloque ', ''))
      );
      const vals = series.flatMap(s => s.g.puntos.filter(p => p.valor !== null).map(p => p.valor));
      const lo = norm ? 0 : Math.min(0, ...vals), hi = norm ? 1 : Math.max(1, ...vals);
      const x = i => 48 + (labels.length === 1 ? 260 : i * 520 / Math.max(1, labels.length - 1));
      const y = v => 155 - (v - lo) / (hi - lo || 1) * 122;
      const svg = this.svg('svg', { viewBox: '0 0 600 185', role: 'img', 'aria-label': title });
      [lo, (lo + hi) / 2, hi].forEach(v => svg.append(
        this.svg('line', { x1: 48, x2: 576, y1: y(v), y2: y(v), stroke: '#e5ebf3' }),
        this.svg('text', { x: 42, y: y(v) + 4, 'text-anchor': 'end' }, Number(v.toPrecision(3)))
      ));
      series.forEach(s => {
        const map = new Map(s.g.puntos.map(p => [p.x, p]));
        let d = '', conn = false;
        labels.forEach((lab, i) => {
          const p = map.get(lab);
          if (!p || p.valor === null) { conn = false; return; }
          d += (conn ? 'L' : 'M') + x(i) + ',' + y(p.valor) + ' ';
          conn = true;
        });
        svg.append(this.svg('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2 }));
      });
      const leg = this.node('div', null, 'f3-legend-row');
      series.forEach(s => { const sp = this.node('span', s.col); sp.style.color = s.color; leg.append(sp); });
      card.append(svg, leg);
      grid.append(card);
    });
    wrap.append(grid);
    return { el: wrap, note: 'Cada medida se normaliza por separado entre 0 y 1; las columnas de fecha se conservan intactas.' };
  }

  dateTransformChart() {
    const s = this.session;
    const info = s.fecha_info || {};
    const prev = this.preview?.fecha_preview || null;
    const cols = prev?.columnas || info.columnas || ['year', 'month', 'day', 'hour'];
    const wrap = this.node('div', null, 'f3-date-stage');

    const pills = this.node('div', null, 'f2-q-meta');
    if (prev) {
      pills.append(
        this.node('span', 'Vista previa lista', 'f3-version-pill is-done'),
        this.node('span', `Rango: ${(prev.inicio || '').slice(0, 10)} → ${(prev.fin || '').slice(0, 10)}`, 'f2-var-pill'),
        this.node('span', `${prev.validas.toLocaleString('es-PE')} válidas · ${prev.invalidas} inválidas`, 'f2-var-pill'),
      );
    } else if (info.construida) {
      pills.append(this.node('span', '✓ Columna datetime creada en el borrador', 'f3-version-pill is-done'));
    } else {
      pills.append(this.node('span', `Columnas actuales separadas: ${cols.join(', ')}`, 'f2-var-pill'));
    }
    wrap.append(pills);

    const table = document.createElement('table');
    table.className = 'f2v3-mini-table';
    table.style.marginTop = '10px';
    const thead = document.createElement('thead');
    const trH = document.createElement('tr');
    trH.append(this.node('th', 'Fila'));
    cols.forEach(c => trH.append(this.node('th', `${c} (Antes)`)));
    trH.append(this.node('th', prev ? '→ datetime (Vista previa)' : (info.construida ? '→ datetime (Creado)' : '→ datetime (Al unir)')));
    thead.append(trH);
    table.append(thead);

    const tbody = document.createElement('tbody');
    const pad2 = v => String(v ?? 0).padStart(2, '0');
    const rows = (prev && this.preview?.ejemplos?.length) ? this.preview.ejemplos : (info.muestra || []);
    rows.forEach(r => {
      const tr = document.createElement('tr');
      const partes = r.partes || r;
      tr.append(this.node('td', String(r.fila ?? '—')));
      cols.forEach(c => tr.append(this.node('td', partes[c] == null ? '—' : String(partes[c]))));
      let dtTxt = r.despues || r.datetime || '';
      if (!dtTxt && partes.year != null) {
        dtTxt = `${partes.year}-${pad2(partes.month)}-${pad2(partes.day)}${partes.hour != null ? ` ${pad2(partes.hour)}:00:00` : ''}`;
      }
      const tdDt = this.node('td', dtTxt || '—');
      tdDt.style.fontWeight = '700';
      tdDt.style.color = prev || info.construida ? '#166534' : '#71717a';
      tr.append(tdDt);
      tbody.append(tr);
    });
    table.append(tbody);
    wrap.append(table);

    return {
      el: wrap,
      note: prev
        ? 'Pulsa «✓ Guardar» arriba para añadir la columna datetime al borrador (conserva las columnas originales intactas).'
        : (info.construida
          ? 'La columna datetime ya está lista en tu borrador para el análisis temporal en Fase 4.'
          : 'Pulsa «Unir fecha (datetime)» arriba para previsualizar el resultado antes de guardarlo.'),
    };
  }

  /* ==================== RENDER PRINCIPAL (ESTILO LIMPIO UNIFICADO F1–F3) ==================== */

  render() {
    const s = this.session;
    if (!s) return;
    this.onState(s);
    this.host.replaceChildren();
    this.host.classList.add('phase1-host', 'f3-host', 'f3-clean-host');

    const treatedCols = new Set((s.historial || []).map(h => h.columna));
    const names = ['Autónomo', 'Orientar', 'Dirigir', 'Prescribir'];
    const planStepRank = tarea => {
      const a = (tarea.accion || '').toLowerCase();
      if (/fecha|datetime|temporal/.test(a)) return 1;
      if (/at[ií]pic|extremo|iqr|recort|winsor|log/.test(a)) return 2;
      if (/faltant|nulo|imput|vac[ií]|complet/.test(a)) return 3;
      if (/escala|normaliz|estandariz|unidad/.test(a)) return 4;
      return 5;
    };
    const planPasos = [...(s.plan?.pasos || [])].sort((a, b) => planStepRank(a) - planStepRank(b));

    const esControl = this.mode === 'control' || s.modo_sesion === 'control' || window.SIGAD_CONFIG?.modo === 'control';
    this.host.classList.add('f1-spotlight-on');

    /* 1. CABECERA SUPERIOR EN 1 LÍNEA (IDÉNTICA A F1 Y F2) */
    const header = this.node('div', null, 'f1-header');
    const brand = this.node('span', 'SiGAD', 'f1-brand');
    const strip = this.node('nav', null, 'f1-phase-strip');
    strip.setAttribute('aria-label', 'Fases del ciclo PPDAC');
    ['Problema', 'Plan', 'Datos', 'Análisis', 'Conclusión'].forEach((label, i) => {
      const sp = this.node('span');
      sp.append(this.node('b', String(i + 1)), document.createTextNode(label));
      if (i === 2) sp.setAttribute('aria-current', 'step');
      strip.append(sp);
    });
    const stepGuide = this.node('nav', null, 'f1-step-guide');
    stepGuide.setAttribute('aria-label', 'Pasos de esta fase');
    stepGuide.hidden = false;
    [
      [1, 'Elige tarea'],
      [2, 'Previsualiza y guarda'],
      [3, 'Confirma datos'],
    ].forEach(([n, txt], idx) => {
      if (idx > 0) stepGuide.append(this.node('span', '→', 'f1-step-arrow'));
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.gotoStep = String(n);
      b.append(this.node('b', String(n)), document.createTextNode(' ' + txt));
      b.addEventListener('click', () => { this.focusStep = n; this.syncVisualFocus(); });
      stepGuide.append(b);
    });
    header.append(brand, strip, window.sigadTarea(3, s, esControl), stepGuide);

    /* 2. WORKBENCH: 2 COLUMNAS EN N1 (GRÁFICO PROTAGONISTA) + RAIL COLAPSABLE SOLO SI HAY APOYO/RESULTADO */
    const hasAssist = Boolean(
      s.completada
      || s.resultado
      || (s.modo_sesion === 'entrenamiento' && s.nivel > 1)
    );
    const showAssist = hasAssist && this.assistOpen;
    const bench = this.node('div', null, 'f3-clean-bench' + (showAssist ? ' has-assist' : ''));

    /* --- COLUMNA 1: TAREAS DEL PLAN + VARIABLES --- */
    const col1 = this.node('aside', null, 'f3-col');
    col1.dataset.focusPanel = '1';
    col1.addEventListener('pointerdown', () => {
      this.focusStep = 1;
      this.interactedStep = Math.max(this.interactedStep, 1);
      this.syncVisualFocus();
    });
    const c1 = this.node('div', null, 'f3-col-scroll');

    const c1Head = this.node('p', null, 'f3-section-label');
    c1Head.append(
      this.node('span', '1', 'f1-step-dot'),
      document.createTextNode('Checklist de tu plan'),
      this.node('span', 'Empieza aquí', 'f1-focus-pill'),
    );
    c1.append(c1Head);
    const planList = this.node('div', null, 'f3-plan-list');
    planPasos.forEach((tarea, idx) => {
      const done = this.isPlanStepDone(tarea);
      const isActive = this.activePlanIdx === idx;
      const stepBtn = this.button(
        '',
        () => this.focusPlanStep(tarea, idx),
        'f3-plan-step' + (done ? ' is-done' : ' is-todo') + (isActive ? ' is-active' : '')
      );
      stepBtn.title = done ? 'Tarea completada (clic para revisar)' : 'Clic para ir directo a esta tarea';
      const head = this.node('div', null, 'f3-plan-step-head');
      head.append(this.node('span', tarea.accion));
      head.append(done ? this.node('span', '✓', 'f3-check-tag') : this.node('span', 'Ir →', 'f3-go-tag'));
      stepBtn.append(head, this.node('span', (tarea.variables || []).join(', '), 'f3-plan-step-vars'));
      planList.append(stepBtn);
    });
    c1.append(planList, this.node('div', null, 'f3-divider'));

    c1.append(this.node('p', 'Variables del plan', 'f3-section-label'));
    const varList = this.node('div', null, 'f3-var-list');
    s.variables.forEach(c => {
      const isScale = this.step === 'escalas';
      const active = isScale ? this.scaleColumns.includes(c) : c === this.column;
      const nulos = s.datos.nulos[c] || 0;
      const b = this.button('', () => {
        if (isScale) {
          this.scaleColumns = this.scaleColumns.includes(c)
            ? this.scaleColumns.filter(v => v !== c)
            : [...this.scaleColumns, c];
          this.preview = null;
          if (this.scaleColumns.length) { this.choice = this.choice || 'normalizar'; this.action('previsualizar'); }
          else this.render();
        } else {
          this.column = c; this.choice = null; this.preview = null; this.missingWindow = null; this.render();
        }
      }, 'f3-var-item');
      b.disabled = this.busy || (isScale && !s.medidas.includes(c));
      b.setAttribute('aria-pressed', String(active));
      const meta = this.node('span', null, 'f3-var-meta');
      const dot = this.node('span', null, 'f3-dot ' + (nulos > 0 ? 'warn' : treatedCols.has(c) ? 'ok' : 'info'));
      meta.append(dot, document.createTextNode(nulos > 0 ? `${nulos} nul.` : 'OK'));
      b.append(this.node('span', c, 'f3-var-name'), meta);
      varList.append(b);
    });
    c1.append(varList);
    col1.append(c1);

    /* --- COLUMNA 2: LABORATORIO ANTES / DESPUÉS --- */
    const col2 = this.node('section', null, 'f3-col');
    col2.dataset.focusPanel = '2';
    col2.addEventListener('pointerdown', () => {
      this.focusStep = 2;
      this.interactedStep = Math.max(this.interactedStep, 2);
      this.syncVisualFocus();
    });
    const labHead = this.node('div', null, 'f3-lab-head');

    const availSteps = this.availableSteps();
    if (!availSteps.some(([id]) => id === this.step)) {
      this.step = availSteps[0][0];
    }

    const labTop = this.node('div', null, 'f3-lab-top');
    const titleEl = this.node('h2', null, 'f3-lab-title');
    titleEl.append(
      this.node('span', '2', 'f1-step-dot'),
      document.createTextNode('Preparar '),
      this.node('span', this.step === 'escalas' ? (this.scaleColumns.join(', ') || 'medidas') : this.step === 'fecha' ? 'Fecha (datetime)' : this.column, 'f3-var-tag'),
      this.node('span', 'Prueba aquí', 'f1-focus-pill'),
    );
    const seg = this.node('div', null, 'f3-segmented');
    availSteps.forEach(([id, label]) => {
      const b = this.button(label, () => {
        this.step = id; this.chartView = 'principal'; this.choice = null; this.preview = null; this.missingWindow = null;
        if (id === 'escalas' && this.scaleColumns.length) { this.choice = 'normalizar'; this.action('previsualizar'); }
        else if (id === 'fecha' && this.needsDatetimeAction()) { this.choice = 'construir_fecha'; this.action('previsualizar', { accion: 'construir_fecha' }); }
        else this.render();
      });
      b.setAttribute('aria-pressed', String(this.step === id));
      seg.append(b);
    });
    labTop.append(titleEl, seg);

    const optRow = this.node('div', null, 'f3-actions-row');
    this.options().forEach(([id, label, desc]) => {
      if (this.step !== 'escalas' && this.step !== 'fecha' && !s.datos.numericas.includes(this.column) && ['media', 'mediana', 'normalizar', 'estandarizar', 'limitar_iqr', 'winsorizar', 'log1p', 'excluir_atipicos'].includes(id)) return;
      const tieneNegativos = id === 'log1p' && (s.datos.diagnostico?.[this.column]?.minimo ?? 0) < 0;
      const yaFecha = id === 'construir_fecha' && !this.needsDatetimeAction();
      const b = this.button(yaFecha ? '✓ Fecha unida (datetime)' : label, () => {
        this.choice = id; this.preview = null; this.missingWindow = null;
        this.action('previsualizar', id === 'construir_fecha' ? { accion: 'construir_fecha' } : {});
      });
      b.setAttribute('aria-pressed', String(this.choice === id || yaFecha));
      if (tieneNegativos) {
        b.disabled = true;
        b.title = 'No disponible: log(1+x) requiere valores ≥ 0 (esta variable contiene negativos).';
      } else if (yaFecha) {
        b.disabled = true;
        b.title = 'La columna datetime ya está creada en tu borrador.';
      } else {
        b.title = desc;
      }
      optRow.append(b);
    });

    const descText = this.busy
      ? 'Calculando vista previa sobre el CSV…'
      : (this.choice ? this.options().find(o => o[0] === this.choice)?.[2] : 'Elige una operación para ver el antes y después.');

    /* Barra KPI + Botón Aplicar en posición prioritaria */
    const activeCols = this.preview?.variables || (this.step === 'escalas' ? this.scaleColumns : [this.column]);
    const nulosAntes = activeCols.reduce((n, c) => n + (s.datos.nulos[c] || 0), 0);
    const nulosDesp = this.preview ? activeCols.reduce((n, c) => n + (this.preview.datos.nulos[c] || 0), 0) : nulosAntes;
    const filasAntes = s.datos.filas;
    const filasDesp = this.preview ? this.preview.datos.filas : filasAntes;

    const kpiBar = this.node('div', null, 'f3-kpi-bar' + (this.preview ? ' is-preview' : ''));
    const kpis = this.node('div', null, 'f3-kpis');
    const addKpi = (lbl, val, cls = '') => {
      const k = this.node('div', null, 'f3-kpi');
      k.append(this.node('span', lbl), this.node('strong', val, cls));
      kpis.append(k);
    };
    addKpi('Filas', this.preview ? `${filasAntes.toLocaleString('es-PE')} → ${filasDesp.toLocaleString('es-PE')}` : filasAntes.toLocaleString('es-PE'), filasDesp < filasAntes ? 'delta-warn' : '');
    addKpi('Nulos', this.preview ? `${nulosAntes.toLocaleString('es-PE')} → ${nulosDesp.toLocaleString('es-PE')}` : nulosAntes.toLocaleString('es-PE'), nulosDesp < nulosAntes ? 'delta-good' : '');
    if (this.preview) {
      addKpi('Afectados', this.preview.cambios.toLocaleString('es-PE') + ' reg.', this.preview.cambios > 0 ? 'delta-good' : '');
    }
    kpiBar.append(kpis);

    if (this.preview) {
      const cta = this.node('div', null, 'f3-kpi-cta');
      cta.append(
        this.button('✕', () => { this.preview = null; this.choice = null; this.render(); }, 'f3-btn-ghost f3-btn-sm'),
        this.button('✓ Guardar', () => this.action('aplicar'), 'f3-btn-teal')
      );
      kpiBar.append(cta);
    }

    const teachTxt = this.explainChoice();
    if (teachTxt) {
      const tone = this.choiceToneN3();
      const prefix = tone === 'warn' ? '⚠ ' : tone === 'ok' ? '✓ ' : '';
      labHead.append(
        labTop,
        optRow,
        this.node('p', prefix + teachTxt, 'f3-teach-strip' + (tone ? ' is-' + tone : '')),
        kpiBar,
      );
    } else {
      labHead.append(labTop, optRow, kpiBar);
    }
    col2.append(labHead);

    /* Escenario del gráfico (1 sola tarjeta limpia) */
    const stage = this.node('div', null, 'f3-stage');
    if (this.notice) stage.append(this.node('p', this.notice, 'f3-banner ok'));
    if (this.error) stage.append(this.node('p', this.error, 'f3-banner err'));

    const chartCard = this.node('section', null, 'f3-chart-card');
    const cHead = this.node('div', null, 'f3-chart-head');
    let built = null;

    if (this.step === 'fecha') {
      cHead.append(this.node('h3', 'Transformación temporal: Antes vs. Después (datetime)'));
      built = this.dateTransformChart();
    } else if (this.step === 'escalas') {
      cHead.append(this.node('h3', 'Comparación de escalas'));
      built = this.scaleChart(s.datos, this.preview?.datos);
    } else if (this.step === 'atipicos') {
      cHead.append(this.node('h3', this.chartView === 'secundaria' ? 'Distribución (Boxplot)' : 'Mediciones individuales y candidatos IQR'));
      const sub = this.node('div', null, 'f3-subtabs');
      [['principal', 'Dispersión'], ['secundaria', 'Boxplot']].forEach(([v, l]) => {
        const b = this.button(l, () => { this.chartView = v; this.render(); });
        b.setAttribute('aria-pressed', String(this.chartView === v));
        sub.append(b);
      });
      cHead.append(sub);
      built = this.chartView === 'secundaria'
        ? this.outlierBoxplotChart(s.datos, this.preview?.datos)
        : this.outlierScatterChart(s.datos, this.preview?.datos);
    } else {
      const hasKde = !!(s.datos.kde?.[this.column]?.x?.length);
      const showMap = !hasKde || this.chartView === 'secundaria';
      cHead.append(this.node('h3', showMap ? 'Mapa de huecos y registros vecinos' : 'Efecto en la distribución (KDE)'));
      if (hasKde) {
        const sub = this.node('div', null, 'f3-subtabs');
        [['principal', 'Densidad (KDE)'], ['secundaria', 'Huecos y vecinos']].forEach(([v, l]) => {
          const b = this.button(l, () => { this.chartView = v; this.render(); });
          b.setAttribute('aria-pressed', String(this.chartView === v));
          sub.append(b);
        });
        cHead.append(sub);
      }
      built = showMap ? this.missingMapChart(s.datos, this.preview?.datos) : this.kdeChart(s.datos);
    }

    chartCard.append(cHead);
    if (!esControl && s.nivel >= 3) {
      const cue = this.buildVisualCueN34();
      if (cue) chartCard.append(cue);
    }
    chartCard.append(built.el);
    if (built.note) {
      const det = this.node('details', null, 'f3-tech-note');
      det.append(this.node('summary', 'ⓘ Nota técnica del gráfico'), this.node('p', built.note));
      chartCard.append(det);
    }
    stage.append(chartCard);
    col2.append(stage);

    /* --- COLUMNA 3 (COLAPSABLE): SOLO SE ABRE EN N2–N4, FEEDBACK O COMPLETADA --- */
    const col3 = this.node('aside', null, 'f3-col f3-assist-col');
    col3.dataset.focusPanel = 'assist';
    col3.addEventListener('pointerdown', () => { this.focusStep = 'assist'; this.syncVisualFocus(); });
    col3.hidden = !showAssist;
    if (showAssist) {
      const aHead = this.node('div', null, 'f1-assist-head');
      const esPrescrito = s.dataset_preparado?.origen === 'prescrito' && Boolean(s.apoyo?.pasos);
      const tituloRail = esPrescrito ? 'Preparación prescrita' : s.completada
        ? 'CSV limpio confirmado'
        : s.nivel === 2
          ? 'Orientación para limpiar'
          : s.nivel === 3
            ? 'Rutas sugeridas'
            : s.nivel >= 4
              ? 'Operación recomendada'
              : 'Resultado de revisión';
      aHead.append(
        this.node('strong', tituloRail),
        this.node('span', 'Mira aquí', 'f1-focus-pill'),
        this.button('×', () => { this.assistOpen = false; this.focusStep = 2; this.render(); }, 'f3-btn-ghost f3-btn-sm'),
      );
      col3.append(aHead);

      const railBody = this.node('div', null, 'f3-col-scroll');

      if (s.resultado) {
        railBody.append(this.node('p', s.resultado.feedback, 'f3-banner ' + (s.resultado.completa ? 'ok' : 'err')));
      }

      if (s.modo_sesion === 'entrenamiento' && s.nivel > 1 && !s.completada) {
        if (s.nivel === 2) {
          railBody.append(this.buildN2Orientacion());
        } else if (s.nivel === 3) {
          railBody.append(this.buildN3Dirigir());
        } else {
          railBody.append(this.buildN4Prescribir());
        }
      }

      if (esPrescrito) railBody.append(this.buildN4Prescribir());

      if (s.completada && this.onAnalysis) {
        const next = this.node('div', null, 'f4-next-banner');
        next.append(
          this.node('p', '✓ Dataset limpio confirmado. Ya puedes analizar tus datos en Fase 4.'),
          this.button('Continuar a Análisis (F4) →', () => this.onAnalysis(s.sesion), 'f3-btn-primary')
        );
        railBody.append(next);
      }

      col3.append(railBody);
    }

    bench.append(col1, col2, col3);

    /* 3. BARRA INFERIOR FIJA: PASOS EN BORRADOR (CON ✕) + ACCIONES PRINCIPALES */
    const bottomBar = this.node('section', null, 'f1-panel f3-bottom-bar');
    bottomBar.dataset.focusPanel = '3';
    bottomBar.addEventListener('pointerdown', () => { this.focusStep = 3; this.syncVisualFocus(); });
    const draftSide = this.node('div', null, 'f3-bottom-draft');
    const draftMeta = this.node('div', null, 'f3-draft-meta');
    draftMeta.append(
      this.node('span', '3', 'f1-step-dot'),
      this.node('span', s.completada ? `✓ CSV limpio v${s.dataset_version}` : `Borrador v${s.dataset_version}`, 'f3-version-pill' + (s.completada ? ' is-done' : '')),
      this.node('span', s.completada ? 'Continúa aquí' : 'Confirma aquí', 'f1-focus-pill'),
    );
    if (this.mode === 'control') draftMeta.append(this.node('span', 'Modo Control', 'f3-version-pill'));
    const chipsWrap = this.node('div', null, 'f3-draft-chips');
    if (s.historial.length) {
      s.historial.forEach((h, idx) => {
        const chip = this.node('span', null, 'f3-draft-chip');
        chip.append(this.node('span', `${h.columna} · ${h.accion}`));
        if (!s.completada) {
          const rm = this.button('×', () => this.action('quitar_paso', { indice: idx }), 'f3-draft-rm');
          rm.title = 'Quitar paso y recalcular desde el CSV original intacto';
          chip.append(rm);
        }
        chipsWrap.append(chip);
      });
    } else {
      chipsWrap.append(this.node('span', 'Original intacto · elige una operación arriba para previsualizar.', 'f1-note'));
    }
    draftSide.append(draftMeta, chipsWrap);

    const actions = this.node('div', null, 'f1-bar-actions');
    if (s.historial.length && !s.completada) {
      actions.append(
        this.button('↩ Deshacer', () => this.action('deshacer'), 'f3-btn-ghost f3-btn-sm'),
        this.button('↺ Reiniciar', () => this.action('reiniciar'), 'f3-btn-ghost f3-btn-sm'),
      );
    }
    if (s.completada) {
      actions.append(this.button('↓ CSV limpio', () => this.download(), 'f3-btn-ghost f3-btn-sm'));
    }
    if (hasAssist && !showAssist) {
      actions.append(this.button('Ver guía', () => { this.assistOpen = true; this.render(); }, 'f3-btn-ghost f3-btn-sm'));
    }
    if (!s.completada && s.modo_sesion === 'entrenamiento' && s.nivel < 4) {
      const helpBtn = this.button(s.nivel > 1 ? 'Más ayuda' : 'Ayuda', () => this.action('ayuda'), 'f2v3-btn');
      helpBtn.dataset.helpButton = '1';
      actions.append(helpBtn);
    }
    if (s.completada && this.onAnalysis) {
      actions.append(this.button('Continuar a Análisis (F4) →', () => this.onAnalysis(s.sesion), 'f2v3-btn primary'));
    } else if (!s.completada) {
      if (this.mode === 'control' && this.onAnalysis) {
        actions.append(this.button('Ir a Análisis (F4) →', () => this.onAnalysis(s.sesion), 'f2v3-btn primary'));
      } else if (s.nivel === 4) {
        actions.append(this.button('Reintentar preparación', () => this.action('resolver_prescripcion'), 'f2v3-btn primary'));
      } else {
        actions.append(this.button(this.busy ? 'Verificando…' : 'Confirmar F3 →', () => this.evaluatePreparation(), 'f2v3-btn primary'));
      }
    }

    bottomBar.append(draftSide, actions);
    this.host.append(header, bench, bottomBar);
    this.syncVisualFocus();
  }

  buildVisualCueN34() {
    const s = this.session;
    if (!s) return null;
    const chips = [];
    let msg = '';
    const diag = s.datos?.diagnostico?.[this.column];
    if (this.step === 'nulos') {
      const n = s.datos?.nulos?.[this.column] || 0;
      chips.push(`Variable: ${this.column}`, `Nulos actuales: ${n.toLocaleString('es-PE')}`);
      if (this.preview) chips.push(`Tras cambio: ${(this.preview.datos?.nulos?.[this.column] || 0).toLocaleString('es-PE')}`);
      msg = 'Zona clave: compara la curva original vs. la vista previa para verificar que la forma de la distribución no se distorsione.';
    } else if (this.step === 'atipicos') {
      const cand = diag?.candidatos ?? diag?.atipicos ?? 0;
      chips.push(`Variable: ${this.column}`, `Candidatos IQR: ${cand.toLocaleString('es-PE')}`);
      if (diag?.limite_superior != null) chips.push(`Límite sup.: ${Number(diag.limite_superior).toFixed(1)}`);
      msg = 'Puntos clave: los puntos marcados superan 1.5×IQR; haz clic en uno para comprobar si es un pico real o un error.';
    } else if (this.step === 'fecha') {
      chips.push(this.needsDatetimeAction() ? 'Pendiente: unir datetime' : '✓ datetime construida');
      msg = 'Zona clave: verifica que el rango de fechas antes y después conserve todos los registros válidos.';
    } else if (this.step === 'escalas') {
      chips.push(`Columnas: ${this.scaleColumns.join(', ') || 'ninguna'}`);
      msg = 'Zona clave: compara el rango original vs. escalado; recuerda no escalar columnas de fecha.';
    }
    const box = this.node('div', null, 'sigad-chart-cue');
    const row = this.node('div', null, 'sigad-chart-cue-chips');
    row.append(this.node('span', `Guía visual N${s.nivel}`, 'sigad-cue-badge'));
    chips.forEach(c => row.append(this.node('span', c, 'sigad-cue-chip')));
    box.append(row, this.node('p', msg));
    return box;
  }

  syncVisualFocus() {
    if (!this.host) return;
    const s = this.session;
    const panels = this.host.querySelectorAll('[data-focus-panel]');
    this.host.classList.add('f1-spotlight-on');
    const railVisible = !this.host.querySelector('[data-focus-panel="assist"]')?.hidden;
    let active = s?.completada ? 3 : this.focusStep;
    if (!s?.completada && railVisible && this.focusStep === 'assist') active = 'assist';
    const activeKey = String(active);
    let preKey = null, postKey = null, pulsePost = false;
    if (active === 1) {
      postKey = '2';
      pulsePost = this.interactedStep >= 1;
    } else if (active === 2) {
      preKey = '1';
      postKey = '3';
      pulsePost = Boolean((s?.historial?.length || 0) > 0 || this.preview);
    } else if (active === 3) {
      preKey = '2';
      postKey = railVisible ? 'assist' : null;
    } else if (active === 'assist') {
      preKey = '1';
      postKey = '2';
      pulsePost = true;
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
  }

  async download() {
    try {
      const response = await fetch((window.SIGAD_API_BASE ?? '') + '/api/fase3/descargar', {
        headers: { 'X-SiGAD-Practica': location.pathname, 'X-SiGAD-Phase3': this.session.sesion }
      });
      if (!response.ok) throw Error('No se pudo descargar la copia.');
      const url = URL.createObjectURL(await response.blob());
      const a = this.node('a');
      a.href = url;
      a.download = 'datos_preparados.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      this.error = e.message;
      this.render();
    }
  }
};
