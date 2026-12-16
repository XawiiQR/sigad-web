/* Fase 4 · Análisis: Visual Analytics interactivo, diagnósticos de supuestos, evidencia y BKT (K13–K16). */
window.SigadPhase4 = class {
  static limiteHallazgo = 4000;
  constructor(host, api, originF3, callbacks) {
    Object.assign(this, {
      host,
      api,
      originF3,
      callbacks: typeof callbacks === 'function' ? { onState: callbacks } : (callbacks || {}),
      session: null,
      tipo: 'distribucion',
      var1: '',
      var2: '',
      subView: 'principal',
      frecuenciaTemporal: 'auto',
      anioTemporal: null,
      rangoFechas: null,
      paginaMapa: 0,
      periodosComparados: [],
      marcaActiva: null,
      marcasConsultadas: new Set(),
      controlesAbiertos: false,
      fechasAbiertas: false,
      notasPorGrafico: new Map(),
      vistaComplementariaAbierta: false,
      stageMode: 'explorar',
      activeTaskIdx: null,
      assistOpen: true,
      focusStep: 1,
      interactedStep: 0,
      notaEvidencia: '',
      borradores: {},
      pendingEval: null,
      busy: false,
      error: '',
      notice: '',
    });
  }

  isControlMode() {
    return this.callbacks.mode === 'control' || window.SIGAD_CONFIG?.modo === 'control';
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

  headers() {
    return {
      'Content-Type': 'application/json',
      'X-SiGAD-Phase3': this.originF3 || '',
      'X-SiGAD-Mode': this.isControlMode() ? 'control' : 'entrenamiento',
      ...(this.session ? { 'X-SiGAD-Phase4': this.session.sesion } : {}),
    };
  }

  async mount() {
    this.session = await this.api('/api/fase4/sesion', {
      method: 'POST',
      headers: this.headers(),
      body: '{}',
    });
    const actual = this.session.analisis_actual;
    if (actual) {
      this.tipo = actual.tipo;
      this.rangoFechas = actual.rango_fechas || null;
      if (actual.tipo === 'temporal') {
        this.frecuenciaTemporal = actual.grafico.frecuencia;
        this.anioTemporal = actual.grafico.anio ?? null;
      }
      this.var1 = actual.variable || '';
      this.var2 = actual.secundaria || '';
      const firstTask = this.buildAnalysisTasks()[0];
      if (firstTask && this.matchesTask(actual, firstTask) && (firstTask.subView !== 'heat' || actual.grafico?.heatmap)) {
        this.subView = firstTask.subView;
        this.activeTaskIdx = 0;
      }
    } else {
      this.syncDefaultVars('distribucion');
    }
    if (!this.isControlMode() && this.session.nivel > 1 && !this.session.completada && (!this.session.apoyo || this.session.nivel === 4)) {
      try {
        const sup = await this.api('/api/fase4/apoyo', {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({ revision: this.session.revision }),
        });
        if (sup.estado) this.session = sup.estado;
      } catch (error) { this.error = error.message; }
    }
    this.render();
  }

  syncDefaultVars(tipo) {
    const comp = this.session?.compatibilidad?.[tipo];
    const meta = this.session?.meta || { numericas: [], categoricas: [] };
    this.tipo = tipo;
    this.subView = 'principal';
    if (!comp?.disponible) return;
    if (tipo === 'distribucion' || tipo === 'temporal') {
      const candidatas = (this.session?.objetivo?.variables || []).filter(v => meta.numericas.includes(v));
      if (!meta.numericas.includes(this.var1)) this.var1 = candidatas[0] || meta.numericas[0] || '';
      this.var2 = tipo === 'temporal' && (this.isControlMode() || [1, 2].includes(this.session?.nivel))
        ? candidatas.find(v => v !== this.var1) || '' : '';
    } else if (tipo === 'comparacion') {
      if (!meta.categoricas.includes(this.var1)) this.var1 = meta.categoricas[0] || '';
      if (!meta.numericas.includes(this.var2)) this.var2 = meta.numericas[0] || '';
    } else if (tipo === 'relacion') {
      if (!meta.numericas.includes(this.var1)) this.var1 = meta.numericas[0] || '';
      if (!meta.numericas.includes(this.var2) || this.var2 === this.var1) {
        this.var2 = meta.numericas.find(v => v !== this.var1) || '';
      }
    }
  }

  async runAnalysis(tipo = this.tipo, v1 = this.var1, v2 = this.var2, preferredSubView = 'principal', frecuencia = this.frecuenciaTemporal, anio = this.anioTemporal, rango = this.rangoFechas, mes = this.session.analisis_actual?.grafico?.mes ?? null) {
    if (this.busy) return;
    this.recordarNota();
    this.busy = true;
    this.error = '';
    this.notice = '';
    this.stageMode = 'explorar';
    this.render();
    try {
      const r = await this.api('/api/fase4/analizar', {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          revision: this.session.revision,
          tipo,
          variable: v1,
          secundaria: v2 || null,
          ...((this.isControlMode() || [1, 2].includes(this.session.nivel)) && rango ? { rango_fechas: rango } : {}),
          ...(tipo === 'temporal' && (this.isControlMode() || [1, 2].includes(this.session.nivel)) ? {
            frecuencia, anio: frecuencia === 'anual' ? null : anio,
            mes: rango || frecuencia === 'anual' ? null : mes,
          } : {}),
        }),
      });
      this.session = r.estado;
      this.marcaActiva = null;
      this.marcasConsultadas.clear();
      this.guiaN2 = '';
      this.graficoVinculado = null;
      this.periodosComparados = [];
      this.rangoFechas = this.session.analisis_actual.rango_fechas || null;
      if (tipo === 'temporal') {
        this.frecuenciaTemporal = this.session.analisis_actual.grafico.frecuencia;
        if (frecuencia !== 'anual') this.anioTemporal = this.session.analisis_actual.grafico.anio ?? null;
        this.paginaMapa = 0;
        this.periodosComparados = [];
      }
      this.tipo = tipo;
      this.var1 = v1;
      this.var2 = v2 || '';
      this.subView = preferredSubView === 'heat' && !this.session.analisis_actual?.grafico?.heatmap ? 'principal' : preferredSubView;
      this.notaEvidencia = this.notasPorGrafico.get(this.claveGrafico()) || '';
    } catch (e) {
      this.error = e.message;
    } finally {
      this.busy = false;
      this.render();
    }
  }

  claveGrafico() {
    const a = this.session.analisis_actual;
    return JSON.stringify([a?.tipo, a?.variable, a?.secundaria, this.subView, a?.grafico?.frecuencia,
      a?.grafico?.anio, a?.grafico?.mes, a?.rango_fechas]);
  }

  recordarNota() {
    if (this.notaEvidencia.trim()) this.notasPorGrafico.set(this.claveGrafico(), this.notaEvidencia);
    else this.notasPorGrafico.delete(this.claveGrafico());
  }

  enfocarHallazgo() {
    this.stageMode = 'explorar';
    this.render();
    this.host.querySelector('.f4-hallazgo textarea')?.focus();
  }

  hayBorradores() {
    return Boolean(this.notaEvidencia.trim() || this.session.evidencias.some(ev =>
      this.borradores[ev.id] != null && this.borradores[ev.id] !== ev.nota));
  }

  respuestasPendientes() {
    return [...(this.respuestasN2 || [])].filter(([, guia]) =>
      Object.values(guia.respuestas).some(valor => valor.trim()));
  }

  actualizarRevision() {
    const boton = this.host.querySelector('.f4-confirmar');
    if (!boton || this.busy) return;
    const pendientes = this.respuestasPendientes().length;
    boton.textContent = pendientes ? 'Guardar respuestas y revisar' : 'Revisar mi análisis';
    boton.disabled = this.hayBorradores() || (!pendientes && (!this.session.evidencias.length || !!this.session.resultado));
  }

  combinarHallazgo(original, respuestas) {
    const lineas = original.trim() ? [original.trim()] : [];
    const normalizar = t => t.trim().replace(/\s+/g, ' ').replace(/\.$/, '').toLowerCase();
    const vistas = new Set(original.split('\n').map(normalizar));
    for (const respuesta of Object.values(respuestas)) {
      for (const linea of respuesta.split('\n')) {
        const clave = normalizar(linea);
        if (!clave || (vistas.has(clave) && /\p{L}/u.test(clave))) continue;
        vistas.add(clave);
        lineas.push(linea.trim());
      }
    }
    return lineas.join('\n');
  }

  async guardarRespuestas() {
    const cambios = [];
    const pendientes = this.respuestasPendientes();
    const disponibles = pendientes.filter(([clave]) => clave === this.claveGrafico() ||
      this.session.evidencias.some(ev => ev.id === clave));
    for (const [clave, guia] of disponibles.length ? disponibles : pendientes) {
      const ev = this.session.evidencias.find(e => e.id === clave);
      if (!ev && clave !== this.claveGrafico()) {
        const [tipo, x, y, vista, frecuencia, anio, mes, rango] = JSON.parse(clave);
        await this.runAnalysis(tipo, x, y || '', vista, frecuencia || 'auto', anio, rango, mes);
        if (this.error) return false;
        this.assistOpen = true;
        this.notice = 'Recuperamos el gráfico con respuestas pendientes. Compruébalas y vuelve a pulsar «Guardar respuestas y revisar».';
        this.render();
        return false;
      }
      const original = ev?.nota || '';
      const nota = this.combinarHallazgo(original, guia.respuestas);
      if (nota === original && ev) {
        this.respuestasN2.delete(clave);
        continue;
      }
      const exceso = nota.length - this.constructor.limiteHallazgo;
      if (exceso > 0) {
        this.guiaN2 = ev?.id || '';
        this.assistOpen = true;
        this.notice = '';
        this.error = `El hallazgo con sus respuestas supera los ${this.constructor.limiteHallazgo} caracteres por ${exceso}. Puedes editarlo sin perder tus respuestas.`;
        this.render();
        return false;
      }
      cambios.push({ id: ev?.id, nota });
    }
    for (const cambio of cambios) {
      await this.pinEvidence(cambio.id, cambio.nota);
      if (this.error) return false;
    }
    if (this.respuestasPendientes().length) return this.guardarRespuestas();
    return true;
  }

  redaccionAutomatica(campo, ev, guia = null, paso = null, pregunta = '') {
    const estado = this.node('small', '', 'f4-redaccion');
    estado.setAttribute('role', 'status');
    campo.spellcheck = true;
    campo.lang = 'es';
    const grafico = this.claveGrafico();
    const leer = () => guia ? guia.respuestas[paso] : ev ? this.borradores[ev.id]
      : grafico === this.claveGrafico() ? this.notaEvidencia : this.notasPorGrafico.get(grafico);
    let modificado = false;
    let version = 0;
    let temporizador;
    let anterior;
    const aplicar = texto => {
      campo.value = texto;
      if (campo.isConnected) campo.oninput();
      else if (guia) guia.respuestas[paso] = texto;
      else if (ev) this.borradores[ev.id] = texto;
      else if (grafico === this.claveGrafico()) this.notaEvidencia = texto;
      else this.notasPorGrafico.set(grafico, texto);
    };
    const corregir = () => {
      clearTimeout(temporizador);
      const original = campo.value;
      if (!modificado || !original.trim() || leer() !== original) return;
      modificado = false;
      const solicitud = version;
      estado.textContent = 'Revisando la redacción…';
      this.correcciones ??= new Set();
      const tarea = this.api('/api/fase4/redaccion', {
        method: 'POST', headers: this.headers(),
        body: JSON.stringify({ nota: original, id: ev?.id, pregunta }),
      }).then(r => {
        if (solicitud !== version || leer() !== original) return;
        if (r.propuesta && r.propuesta !== original) {
          anterior = original;
          const alFinal = campo.selectionStart === original.length;
          const inicio = campo.selectionStart, fin = campo.selectionEnd;
          aplicar(r.propuesta);
          if (!alFinal) campo.setSelectionRange(inicio, fin);
          estado.textContent = 'Redacción corregida. Ctrl+Z para deshacer.';
        } else estado.textContent = r.duda || '';
      }).catch(() => {
        if (solicitud === version) estado.textContent = 'Se conserva tu texto original.';
      }).finally(() => this.correcciones.delete(tarea));
      this.correcciones.add(tarea);
    };
    campo.addEventListener('input', e => {
      version++;
      anterior = null;
      modificado = true;
      estado.textContent = '';
      clearTimeout(temporizador);
      if (!e.isComposing) temporizador = setTimeout(corregir, 2200);
    });
    campo.addEventListener('keydown', e => {
      if (anterior && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        aplicar(anterior);
        anterior = null;
        estado.textContent = '';
      }
    });
    campo.addEventListener('blur', corregir);
    campo.corregir = corregir;
    return estado;
  }

  async terminarRedaccion() {
    this.host.querySelectorAll('textarea').forEach(campo => campo.corregir?.());
    if (this.correcciones?.size) await Promise.all([...this.correcciones]);
  }

  editorHallazgo(ev = null) {
    const panel = this.node('section', null, 'f4-hallazgo f4-diag-card');
    panel.dataset.hallazgo = ev?.id || 'nuevo';
    const campo = this.node('textarea');
    campo.rows = 4;
    campo.maxLength = this.constructor.limiteHallazgo;
    campo.disabled = this.busy;
    campo.placeholder = 'Describe un patrón, cita una cifra y explica qué aporta a tu pregunta.';
    campo.setAttribute('aria-label', ev ? 'Editar ' + ev.id : 'Nuevo hallazgo');
    campo.value = ev ? (this.borradores[ev.id] ?? ev.nota) : this.notaEvidencia;
    const guardar = this.button(ev ? 'Actualizar hallazgo' : 'Guardar hallazgo',
      () => this.pinEvidence(ev?.id), 'f3-btn-teal');
    campo.oninput = () => {
      if (ev) this.borradores[ev.id] = campo.value;
      else this.notaEvidencia = campo.value;
      guardar.disabled = this.busy || !campo.value.trim() || campo.value === ev?.nota;
      this.actualizarRevision();
    };
    guardar.disabled = this.busy || !campo.value.trim() || campo.value === ev?.nota;
    panel.append(this.node('strong', ev ? 'Tu hallazgo' : '¿Qué descubriste?'),
      this.node('p', ev ? 'Corrige tu observación y guarda los cambios.' : 'Guarda una observación breve junto a este gráfico. La conclusión final se redacta en la fase 5.'),
      campo, this.redaccionAutomatica(campo, ev), guardar);
    return panel;
  }

  async pinEvidence(editar = null, notaGuiada = null) {
    if (this.busy) return;
    await this.terminarRedaccion();
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    this.notice = '';
    this.render();
    try {
      const r = await this.api('/api/fase4/fijar', {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          revision: this.session.revision,
          editar, nota: notaGuiada ?? (editar ? this.borradores[editar] : this.notaEvidencia),
          marcas: [...this.marcasConsultadas],
          subvista: this.subView,
          ...(this.periodosComparados.length >= 2 && this.temporalInteractivo(this.session.analisis_actual)
            ? { periodos_comparados: this.periodosComparados } : {}),
        }),
      });
      this.session = r.estado;
      if (editar) delete this.borradores[editar];
      else {
        this.guiaN2 = this.session.evidencias.at(-1)?.id;
        const pendientes = this.respuestasN2?.get(this.claveGrafico());
        if (pendientes) {
          this.respuestasN2.set(this.guiaN2, pendientes);
          this.respuestasN2.delete(this.claveGrafico());
        }
        this.notaEvidencia = '';
        this.notasPorGrafico.delete(this.claveGrafico());
      }
      this.guiaN2 = editar || this.session.evidencias.at(-1)?.id;
      if (notaGuiada) this.respuestasN2.delete(this.guiaN2);
      const guardada = this.respuestasN2?.get(this.guiaN2);
      if (guardada) Object.assign(guardada, { paso: null, respondiendo: false, contexto: null });
      this.graficoVinculado = null;
      this.pendingEval = null;
      this.notice = this.isControlMode() ? 'Evidencia guardada.' : 'Hallazgo guardado. Puedes seguir explorando o revisar tu análisis.';
      this.callbacks.onHistory?.('Fase 4 · ' + this.notice);
    } catch (e) {
      this.error = e.message;
    } finally {
      this.busy = false;
      this.render();
    }
  }

  async removeEvidence(id) {
    if (this.busy) return;
    await this.terminarRedaccion();
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    this.render();
    try {
      const r = await this.api('/api/fase4/quitar-evidencia', {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ revision: this.session.revision, id }),
      });
      this.session = r.estado;
      this.respuestasN2?.delete(id);
      delete this.borradores[id];
      this.pendingEval = null;
      if (!this.session.evidencias.length) this.stageMode = 'explorar';
    } catch (e) {
      this.error = e.message;
    } finally {
      this.busy = false;
      this.render();
    }
  }

  async requestHelp(accion) {
    if (this.busy || this.isControlMode()) return;
    this.busy = true;
    this.error = '';
    this.render();
    try {
      const r = await this.api('/api/fase4/accion', {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ revision: this.session.revision, accion }),
      });
      this.session = r.estado;
      this.assistOpen = true;
      this.guiaN2 = this.session.evidencias[0]?.id || '';
      if (this.session.nivel > 1 && !this.session.completada) {
        const sup = await this.api('/api/fase4/apoyo', {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({ revision: this.session.revision }),
        });
        if (sup.estado) this.session = sup.estado;
      }
      this.callbacks.onHistory?.(`Fase 4: ${accion} · L${this.session.nivel}; BKT sin cambio`);
    } catch (e) {
      this.error = e.message;
    } finally {
      this.busy = false;
      this.render();
    }
  }


  async evaluateAnalysis() {
    if (this.busy) return;
    await this.terminarRedaccion();
    if (this.busy) return;
    if (this.hayBorradores()) return;
    if (this.respuestasPendientes().length && !await this.guardarRespuestas()) return;
    if (this.session.resultado) return;
    const texto = this.session.evidencias.map(ev => ev.id + ' · ' + ev.nota).join('\n');
    this.busy = true;
    this.error = '';
    this.notice = '';
    this.render();
    try {
      const clave = `${texto}|${this.session.analysis_version}|${this.session.supuestos_revisados}`;
      if (this.pendingEval?.clave !== clave) {
        this.pendingEval = { clave, interpretacion: texto, intento: crypto.randomUUID() };
      }
      const estado = await this.api('/api/fase4/evaluar', {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          revision: this.session.revision,
          interpretacion: this.pendingEval.interpretacion,
          intento: this.pendingEval.intento,
        }),
      });
      this.session = estado;
      this.guiaN2 = undefined;
      this.respuestasN2?.forEach(guia => { guia.paso = null; guia.respondiendo = false; guia.contexto = null; });
      this.pendingEval = null;
      this.assistOpen = true;
      this.callbacks.onHistory?.(`Fase 4: análisis ${estado.completada ? 'confirmado' : 'evaluado'}; BKT actualizado`);
      if (estado.completada) {
        this.notice = 'Evidencia analítica confirmada. Pulsa «Continuar a Conclusión (Fase 5) →» para redactar tu cierre.';
      } else if (estado.nivel > 1 && !this.isControlMode()) {
        const sup = await this.api('/api/fase4/apoyo', {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({ revision: this.session.revision }),
        });
        if (sup.estado) this.session = sup.estado;
      }
    } catch (e) {
      this.error = e.message;
    } finally {
      this.busy = false;
      this.render();
    }
  }

  /* ═══════════════ GRÁFICOS VISUAL ANALYTICS SVG ═══════════════ */

  puedeInspeccionar(a) {
    return Boolean(a && a === this.session?.analisis_actual
      && !this.session.completada);
  }

  inspeccionarMarca(a, marca, id, titulo, valores, navegable = true, alSeleccionar = null) {
    if (!this.puedeInspeccionar(a)) return;
    marca.classList.add('f4-marca-temporal');
    const activa = this.marcaActiva?.id === id;
    if (activa) {
      marca.setAttribute('stroke', '#a54812');
      marca.setAttribute('stroke-width', '3');
      marca.setAttribute('opacity', '1');
    }
    marca.setAttribute('role', 'button');
    marca.setAttribute('aria-label', [titulo, ...valores.map(par => par.join(' '))].join(', '));
    marca.setAttribute('aria-pressed', String(activa));
    marca.dataset.f4Marca = id;
    if (navegable) marca.setAttribute('tabindex', '0');
    const activar = () => {
      if (this.busy) return;
      this.marcaActiva = activa ? null : { id, titulo, valores };
      if (!activa) {
        this.marcasConsultadas.delete(id);
        this.marcasConsultadas.add(id);
        if (this.marcasConsultadas.size > 20) this.marcasConsultadas.delete(this.marcasConsultadas.values().next().value);
      }
      if (alSeleccionar) alSeleccionar(!activa);
      if (this.session.nivel === 2 && !alSeleccionar) this.orientarSeleccionN2(a);
      this.renderSinSaltar();
      if (navegable) {
        [...this.host.querySelectorAll('[data-f4-marca]')].find(m => m.dataset.f4Marca === id)?.focus();
      }
    };
    marca.onclick = activar;
    marca.onkeydown = event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      activar();
    };
  }

  renderSinSaltar() {
    const scroll = this.host.querySelector('.f3-stage')?.scrollTop || 0;
    this.render();
    const stage = this.host.querySelector('.f3-stage');
    if (stage) stage.scrollTop = scroll;
  }

  detalleExploracion(a) {
    const panel = this.node('section', null, 'f4-diag-card f4-inspeccion');
    panel.setAttribute('aria-live', 'polite');
    const marca = this.marcaActiva;
    if (!marca) {
      const indicacion = {
        distribucion: 'Selecciona una barra, la caja o un punto para consultar sus valores.',
        comparacion: 'Selecciona un grupo en las barras o cajas para ver su tamaño y sus valores.',
        relacion: 'Selecciona un punto de la dispersión o del perfil para ver los valores que representa.',
      };
      panel.append(this.node('p', indicacion[a.tipo]));
      return panel;
    }
    panel.append(this.node('strong', marca.titulo));
    const lista = this.node('dl');
    marca.valores.forEach(([nombre, valor]) => {
      lista.append(this.node('dt', nombre), this.node('dd', String(valor)));
    });
    panel.append(lista, this.button('Cerrar detalle', () => {
      this.marcaActiva = null;
      this.renderSinSaltar();
    }, 'f3-btn-sm'));
    return panel;
  }

  chartHistogram(a) {
    const bins = a.grafico.histograma || [];
    const wrap = this.node('div');
    if (!bins.length) { wrap.append(this.node('p', 'Sin barras disponibles.')); return wrap; }
    const maxN = Math.max(1, ...bins.map(b => b.n));
    const svg = this.svg('svg', { viewBox: '0 0 710 245', role: 'img', 'aria-label': `Histograma de ${a.variable}` });
    const x0 = 56, x1 = 682, y0 = 200, y1 = 26;
    const w = (x1 - x0) / bins.length;
    [0, 0.5, 1].forEach(t => {
      const y = y0 - t * (y0 - y1);
      svg.append(
        this.svg('line', { x1: x0, x2: x1, y1: y, y2: y, stroke: '#e5ebf3' }),
        this.svg('text', { x: x0 - 8, y: y + 4, 'text-anchor': 'end' }, Math.round(t * maxN))
      );
    });
    const totalHistograma = bins.reduce((total, barra) => total + barra.n, 0);
    bins.forEach((b, i) => {
      const h = (b.n / maxN) * (y0 - y1);
      const rect = this.svg('rect', {
        x: x0 + i * w + 1.5,
        y: y0 - h,
        width: Math.max(2, w - 3),
        height: Math.max(1, h),
        rx: 3,
        fill: '#137c87',
        opacity: 0.85,
      });
      rect.append(this.svg('title', {}, `[${b.desde} – ${b.hasta}]: ${b.n} registros`));
      this.inspeccionarMarca(a, rect, `intervalo-${i}`, `${a.variable} de ${b.desde} a ${b.hasta}`,
        [['Registros', b.n], ['Porcentaje de valores válidos', `${(100 * b.n / totalHistograma).toFixed(1)} %`]]);
      svg.append(rect);
    });
    // Líneas verticales de Media (azul) y Mediana (morado)
    const minV = bins[0].desde, maxV = bins.at(-1).hasta;
    const span = (maxV - minV) || 1;
    const xVal = v => x0 + Math.max(0, Math.min(1, (v - minV) / span)) * (x1 - x0);
    [['media', '#1d5bd6', 'none'], ['mediana', '#8b5cf6', '5,3']].forEach(([k, col, dash]) => {
      const xv = xVal(a.cifras[k]);
      const ln = this.svg('line', { x1: xv, x2: xv, y1: y1, y2: y0, stroke: col, 'stroke-width': 2.2, 'stroke-dasharray': dash });
      ln.append(this.svg('title', {}, `${k}: ${a.cifras[k]}`));
      svg.append(ln);
    });
    [0, Math.floor(bins.length / 2), bins.length - 1].forEach(idx => {
      const cx = x0 + (idx + 0.5) * w;
      svg.append(this.svg('text', { x: cx, y: 222, 'text-anchor': 'middle' }, Number(bins[idx].desde.toPrecision(3))));
    });
    const leg = this.node('div', null, 'f3-legend-row');
    [['Barras: frecuencia', '#137c87'], [`Media: ${a.cifras.media}`, '#1d5bd6'], [`Mediana: ${a.cifras.mediana}`, '#8b5cf6']].forEach(([lbl, col]) => {
      const sp = this.node('span', lbl);
      sp.style.color = col;
      leg.append(sp);
    });
    wrap.append(leg, svg);
    return wrap;
  }

  chartBoxplotSingle(a) {
    const bp = a.grafico.boxplot;
    const wrap = this.node('div');
    const lo = bp.minimo, hi = bp.maximo, span = (hi - lo) || 1;
    const x = v => 66 + ((v - lo) / span) * 590;
    const svg = this.svg('svg', { viewBox: '0 0 710 190', role: 'img', 'aria-label': `Boxplot de ${a.variable}` });
    [lo, (lo + hi) / 2, hi].forEach(v => svg.append(
      this.svg('line', { x1: x(v), x2: x(v), y1: 35, y2: 145, stroke: '#e5ebf3' }),
      this.svg('text', { x: x(v), y: 168, 'text-anchor': 'middle' }, Number(v.toPrecision(4)))
    ));
    const cy = 90;
    svg.append(
      this.svg('line', { x1: x(bp.bigote_inferior), x2: x(bp.bigote_superior), y1: cy, y2: cy, stroke: '#137c87', 'stroke-width': 2.2 }),
      this.svg('line', { x1: x(bp.bigote_inferior), x2: x(bp.bigote_inferior), y1: cy - 18, y2: cy + 18, stroke: '#137c87', 'stroke-width': 2 }),
      this.svg('line', { x1: x(bp.bigote_superior), x2: x(bp.bigote_superior), y1: cy - 18, y2: cy + 18, stroke: '#137c87', 'stroke-width': 2 }),
      this.svg('rect', { x: x(bp.q1), y: cy - 28, width: Math.max(3, x(bp.q3) - x(bp.q1)), height: 56, fill: '#137c87', 'fill-opacity': 0.16, stroke: '#137c87', 'stroke-width': 2 }),
      this.svg('line', { x1: x(bp.mediana), x2: x(bp.mediana), y1: cy - 28, y2: cy + 28, stroke: '#8b5cf6', 'stroke-width': 3 }),
      this.svg('circle', { cx: x(bp.media), cy, r: 5, fill: '#1d5bd6' })
    );
    const centro = [['Promedio', bp.media], ['Mediana', bp.mediana], ['Inicio de la caja', bp.q1],
      ['Fin de la caja', bp.q3], ['Amplitud central', a.cifras.iqr]];
    this.inspeccionarMarca(a, svg.querySelector('rect'), 'caja', 'Mitad central de los datos', centro);
    this.inspeccionarMarca(a, svg.querySelector('circle'), 'media', 'Promedio de todos los valores', centro);
    this.inspeccionarMarca(a, svg.querySelector('line[stroke="#8b5cf6"]'), 'mediana', 'Valor central al ordenar los datos', centro);
    (bp.extremos || []).forEach((v, i) => {
      const c = this.svg('circle', { cx: x(v), cy, r: 3.5, fill: '#d97706', opacity: 0.75 });
      c.append(this.svg('title', {}, `Candidato extremo: ${v}`));
      this.inspeccionarMarca(a, c, `extremo-${i}`, 'Posible valor atípico',
        [[a.variable, v], ['Límite del bigote', v < bp.q1 ? bp.bigote_inferior : bp.bigote_superior],
          ['Qué revisar', 'Comprueba el contexto de la medición antes de descartarla.']], i < 10);
      svg.append(c);
    });
    const leg = this.node('div', null, 'f3-legend-row');
    leg.append(
      this.node('span', `Q1–Q3: ${bp.q1} a ${bp.q3} (IQR = ${a.cifras.iqr})`),
      this.node('span', `Punto azul = media (${bp.media}) · Raya morada = mediana (${bp.mediana}) · Ámbar = extremos`)
    );
    wrap.append(leg, svg);
    return wrap;
  }

  chartComparacion(a) {
    const grupos = a.grafico.grupos || [];
    const wrap = this.node('div');
    if (!grupos.length) { wrap.append(this.node('p', 'Sin categorías para comparar.')); return wrap; }
    const isBox = this.subView === 'box';
    const lo = Math.min(0, ...grupos.map(g => isBox ? g.minimo : Math.min(g.media, g.mediana)));
    const hi = Math.max(1, ...grupos.map(g => isBox ? g.maximo : Math.max(g.media, g.mediana)));
    const x0 = 58, x1 = 682, y0 = 195, y1 = 26;
    const y = v => y0 - ((v - lo) / ((hi - lo) || 1)) * (y0 - y1);
    const step = (x1 - x0) / grupos.length;
    const svg = this.svg('svg', { viewBox: '0 0 710 245', role: 'img', 'aria-label': a.titulo });
    [lo, (lo + hi) / 2, hi].forEach(v => svg.append(
      this.svg('line', { x1: x0, x2: x1, y1: y(v), y2: y(v), stroke: '#e5ebf3' }),
      this.svg('text', { x: x0 - 8, y: y(v) + 4, 'text-anchor': 'end' }, Number(v.toPrecision(3)))
    ));
    grupos.forEach((g, i) => {
      const cx = x0 + (i + 0.5) * step;
      const detalle = [['Registros', g.n], ['Media', g.media], ['Mediana', g.mediana], ['Q1', g.q1], ['Q3', g.q3]];
      const grupoId = `grupo-${i}`;
      if (!isBox) {
        const bw = Math.min(34, step * 0.36);
        const yMed = y(g.media), yBase = y(Math.max(0, lo));
        const r1 = this.svg('rect', {
          x: cx - bw - 1,
          y: Math.min(yMed, yBase),
          width: bw,
          height: Math.max(2, Math.abs(yBase - yMed)),
          rx: 3,
          fill: '#137c87',
          opacity: 0.85,
        });
        r1.append(this.svg('title', {}, `${g.categoria} · Media: ${g.media} (n=${g.n})`));
        const yMdn = y(g.mediana);
        const r2 = this.svg('rect', {
          x: cx + 1,
          y: Math.min(yMdn, yBase),
          width: bw,
          height: Math.max(2, Math.abs(yBase - yMdn)),
          rx: 3,
          fill: '#8b5cf6',
          opacity: 0.78,
        });
        r2.append(this.svg('title', {}, `${g.categoria} · Mediana: ${g.mediana} (n=${g.n})`));
        this.inspeccionarMarca(a, r1, grupoId, g.categoria, detalle);
        this.inspeccionarMarca(a, r2, grupoId, g.categoria, detalle, false);
        svg.append(r1, r2);
      } else {
        const hw = Math.min(18, step * 0.3);
        const caja = this.svg('rect', { x: cx - hw, y: y(g.q3), width: hw * 2, height: Math.max(2, y(g.q1) - y(g.q3)), fill: '#137c87', 'fill-opacity': 0.2, stroke: '#137c87', 'stroke-width': 2 });
        this.inspeccionarMarca(a, caja, grupoId, g.categoria, detalle);
        svg.append(
          this.svg('line', { x1: cx, x2: cx, y1: y(g.bigote_inferior), y2: y(g.bigote_superior), stroke: '#137c87', 'stroke-width': 2 }),
          caja,
          this.svg('line', { x1: cx - hw, x2: cx + hw, y1: y(g.mediana), y2: y(g.mediana), stroke: '#8b5cf6', 'stroke-width': 2.5 })
        );
      }
      const lbl = g.categoria.length > 10 ? g.categoria.slice(0, 9) + '…' : g.categoria;
      svg.append(
        this.svg('text', { x: cx, y: 214, 'text-anchor': 'middle' }, lbl),
        this.svg('text', { x: cx, y: 230, 'text-anchor': 'middle', fill: '#94a3b8' }, `n=${g.n}`)
      );
    });
    const leg = this.node('div', null, 'f3-legend-row');
    if (!isBox) {
      const l1 = this.node('span', 'Verde: Media'), l2 = this.node('span', 'Morado: Mediana');
      l1.style.color = '#137c87'; l2.style.color = '#8b5cf6';
      leg.append(l1, l2);
    } else {
      leg.append(this.node('span', 'Cajas Q1–Q3 por categoría · Raya morada = mediana'));
    }
    wrap.append(leg, svg);
    return wrap;
  }

  guiaGrafico(a, vista) {
    const g = a.grafico;
    const caja = vista === 'box';
    const centro = 'La media es el promedio. La mediana es el valor central al ordenar los datos. Los valores extremos pueden desplazar mucho la media y afectar menos a la mediana.';
    const cuartiles = 'Los bordes de la caja son los cuartiles Q1 y Q3. Entre ellos queda la mitad central de los datos. Su diferencia se llama rango intercuartílico (IQR). Los bigotes llegan hasta los valores más alejados dentro de los límites habituales.';
    const panel = this.node('section', null, 'f4-guia-relacion');
    const explicar = (titulo, lectura, concepto, tarea) => {
      const ayuda = this.node('details');
      const clave = `${a.tipo}-${vista}`;
      this.guiasAbiertas ??= new Set();
      ayuda.open = this.guiasAbiertas.has(clave);
      ayuda.ontoggle = () => {
        if (ayuda.isConnected) ayuda.open ? this.guiasAbiertas.add(clave) : this.guiasAbiertas.delete(clave);
      };
      ayuda.append(this.node('summary', 'Cómo interpretarlo'), this.node('p', concepto));
      panel.append(this.node('strong', titulo), this.node('p', lectura), ayuda, this.node('p', tarea));
      return panel;
    };
    if (vista === 'perfil') {
      return explicar('¿Cómo cambia el valor típico?', `Cada punto resume la mediana de ${a.secundaria} para un intervalo de ${a.variable}.`,
        centro + ' Aquí n indica cuántos pares de mediciones se usaron en cada intervalo.',
        'Selecciona dos rangos y compara sus medianas. ¿El cambio mantiene la misma dirección en los rangos intermedios?');
    }
    if (vista === 'cobertura') {
      return explicar('¿Cuántas mediciones respaldan cada periodo?', 'Una barra alta indica más registros. El ámbar señala periodos sin mediciones.',
        'Un periodo con pocos registros puede reflejar solo una parte de lo que ocurrió. Un hueco no equivale a una medición de cero.',
        'Selecciona una barra y revisa cuántos registros respaldan el promedio antes de compararlo.');
    }
    if (a.tipo === 'distribucion') {
      if (caja) {
        const b = g.boxplot;
        return explicar('¿Cuánto varían los valores?', `La mitad central de ${a.variable} se sitúa entre ${b.q1} y ${b.q3}. La raya morada marca la mediana (${b.mediana}).`,
          cuartiles + ' Los puntos ámbar son posibles valores atípicos. Pueden ser mediciones reales.',
          'Selecciona la caja y compara el punto azul del promedio con la raya morada. ¿Hacia qué lado se alejan más los valores?');
      }
      const pico = g.histograma.reduce((mejor, b) => !mejor || b.n > mejor.n ? b : mejor, null);
      return explicar('¿Dónde se concentran los datos?', 'Cada barra agrupa valores de un intervalo. Su altura indica cuántas observaciones contiene.',
        centro + ' La asimetría describe hacia dónde se alarga la distribución. Un valor positivo sugiere una cola hacia valores altos y uno negativo, hacia valores bajos.',
        pico ? `Selecciona la barra de ${pico.desde} a ${pico.hasta}. Contiene ${pico.n} registros. ¿Qué proporción del total representa?` : 'Revisa los intervalos disponibles.');
    }
    if (a.tipo === 'comparacion') {
      return caja
        ? explicar('¿En qué grupo hay más variación?', 'Compara la altura de las cajas. Una caja más alta indica mayor dispersión en la mitad central. La raya morada señala la mediana.',
          cuartiles + ' Dos grupos pueden tener medianas parecidas y dispersiones distintas.',
          'Selecciona dos cajas y compara sus amplitudes y el número de registros de cada grupo.')
        : explicar(`¿Cómo cambia ${a.secundaria} entre grupos de ${a.variable}?`, 'Compara barras del mismo color entre grupos. Verde indica promedio y morado indica mediana.',
          centro + ' El número n debajo de cada grupo cuenta sus registros. Una diferencia observada por sí sola no demuestra una causa.',
          'Selecciona un grupo y luego otro. ¿Cuál tiene mayor mediana? Comprueba si el orden cambia al comparar los promedios.');
    }
    if (vista === 'heat' && g.heatmap) {
      const unidad = g.heatmap.unidad || 'hora';
      const fila = this.etiquetaFrecuencia(g.frecuencia).toLowerCase();
      return explicar('¿Cuándo se concentran los valores altos?', `Cada fila representa un ${fila} y cada columna indica ${unidad}. El azul más oscuro corresponde a un promedio mayor. El gris indica ausencia de registros.`,
        'El color representa el promedio de la celda. Revisa cuántas mediciones lo respaldan. Al cambiar el filtro también pueden cambiar los límites de la escala de color.',
        'Selecciona una celda para ver su promedio. Compara la misma columna en otra fila o recorre la fila si hay un solo periodo.');
    }
    return explicar('¿Cómo cambia la medida con el tiempo?', 'Lee de izquierda a derecha. Un tramo ascendente indica un aumento y uno descendente, una disminución. La línea verde muestra el promedio y la azul discontinua, la mediana.',
      centro + ' Los cortes indican periodos sin datos. Un pico aislado no basta para identificar una tendencia sostenida.',
      g.puntos.length === 1 ? 'Selecciona el punto para consultar sus cifras. Amplía el periodo para observar cambios.' :
        'Selecciona varios puntos para comparar sus promedios. ¿Los puntos intermedios mantienen esa dirección?');
  }

  lecturaRelacion(a) {
    const { pearson_r: r, fuerza_lineal: fuerza } = a.cifras;
    const x = a.variable, y = a.secundaria;
    if (r === 0) return 'La línea es prácticamente horizontal. No se aprecia una tendencia lineal. Puede existir un patrón curvo.';
    const direccion = r > 0 ? 'sube' : 'baja';
    const cambio = r > 0 ? 'aumentar' : 'disminuir';
    return `La línea azul ${direccion} hacia la derecha. Cuando ${x} aumenta, ${y} tiende a ${cambio}. La relación lineal es ${fuerza} (r = ${r}).`;
  }

  guiaRelacion(a) {
    const panel = this.node('section', null, 'f4-guia-relacion');
    panel.append(this.node('strong', 'Cómo leer la línea azul'), this.node('p', this.lecturaRelacion(a)),
      this.node('p', 'La inclinación indica la dirección. Para estimar la fuerza, observa qué tan cerca de la recta se agrupan los puntos. Una línea más inclinada no implica una relación más fuerte.'));
    const ayuda = this.node('details');
    ayuda.append(this.node('summary', '¿Qué significan Pearson y Spearman?'),
      this.node('p', 'Pearson (r) mide la relación lineal entre dos variables. Cerca de +1, ambas tienden a subir juntas. Cerca de −1, una tiende a bajar cuando la otra sube. Cerca de 0 hay poca relación lineal, aunque podría haber una curva.'),
      this.node('p', 'Spearman (ρ) compara el orden de los valores. Puede detectar que una variable tiende a aumentar o disminuir con la otra aunque el patrón no sea una recta. Ninguno de los dos demuestra que una variable cause la otra.'));
    panel.append(ayuda);
    return panel;
  }

  chartRelacion(a) {
    const pts = a.grafico.puntos || [];
    const tr = a.grafico.tendencia;
    const wrap = this.node('div');
    if (!pts.length) { wrap.append(this.node('p', 'Sin pares válidos.')); return wrap; }
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    const xLo = Math.min(...xs), xHi = Math.max(...xs);
    const yLo = Math.min(...ys), yHi = Math.max(...ys);
    const x = v => 62 + ((v - xLo) / ((xHi - xLo) || 1)) * 610;
    const y = v => 198 - ((v - yLo) / ((yHi - yLo) || 1)) * 165;
    const svg = this.svg('svg', { viewBox: '0 0 710 245', role: 'group', 'aria-label': a.titulo });
    [yLo, (yLo + yHi) / 2, yHi].forEach(v => svg.append(
      this.svg('line', { x1: 62, x2: 676, y1: y(v), y2: y(v), stroke: '#e5ebf3' }),
      this.svg('text', { x: 54, y: y(v) + 4, 'text-anchor': 'end' }, Number(v.toPrecision(3)))
    ));
    [xLo, (xLo + xHi) / 2, xHi].forEach(v => svg.append(
      this.svg('text', { x: x(v), y: 220, 'text-anchor': 'middle' }, Number(v.toPrecision(3)))
    ));
    svg.append(
      this.svg('text', { x: 368, y: 238, 'text-anchor': 'middle', fill: '#64748b' }, a.variable),
      this.svg('text', { x: 64, y: 20, fill: '#64748b' }, a.secundaria)
    );
    let puntoActivo;
    pts.forEach((p, i) => {
      const c = this.svg('circle', {
        cx: x(p.x),
        cy: y(p.y),
        r: p.extremo ? 3.4 : 2.7,
        fill: p.extremo ? '#d97706' : '#137c87',
        opacity: 0.62,
      });
      c.append(this.svg('title', {}, `Fila ${p.fila} · ${a.variable}=${p.x}, ${a.secundaria}=${p.y}${p.extremo ? ' (extremo)' : ''}`));
      this.inspeccionarMarca(a, c, `fila-${p.fila}`, `Fila ${p.fila}`,
        [[a.variable, p.x], [a.secundaria, p.y], ['Valor potencialmente extremo', p.extremo ? 'Sí' : 'No'],
          ['Qué representa', 'Una observación con ambas mediciones. La tendencia se calcula con todos los pares válidos.']], pts.length <= 25 || i === 0);
      if (this.marcaActiva?.id === `fila-${p.fila}`) puntoActivo = c;
      svg.append(c);
    });
    if (tr) {
      const ln = this.svg('line', {
        x1: x(tr.x1), y1: y(tr.y1), x2: x(tr.x2), y2: y(tr.y2),
        stroke: '#1d5bd6', 'stroke-width': 2.2, 'stroke-dasharray': '6,3',
      });
      ln.append(this.svg('title', {}, `Tendencia lineal exploratoria (Pearson r = ${a.cifras.pearson_r})`));
      this.inspeccionarMarca(a, ln, 'tendencia', 'Tendencia del conjunto',
        [['Pearson (r)', a.cifras.pearson_r], ['Pares analizados', a.cifras.pares_validos], ['Lectura', this.lecturaRelacion(a)]]);
      // La recta queda detrás de los puntos para que se puedan seleccionar.
      svg.insertBefore(ln, svg.querySelector('circle'));
      if (puntoActivo) svg.append(puntoActivo);
    }
    const leg = this.node('div', null, 'f3-legend-row');
    const s1 = this.node('span', `Pearson r = ${a.cifras.pearson_r}`); s1.style.color = '#1d5bd6';
    const s2 = this.node('span', `Spearman ρ = ${a.cifras.spearman_rho}`); s2.style.color = '#8b5cf6';
    const s3 = this.node('span', `Ámbar: extremos (${a.cifras.pares_extremos})`); s3.style.color = '#b45309';
    leg.append(s1, s2, s3);
    if (this.puedeInspeccionar(a)) {
      if (this.session.nivel !== 2 || !this.assistOpen) wrap.append(this.guiaRelacion(a));
      wrap.append(this.node('p', 'Selecciona un punto para ver las dos mediciones de esa fila o la línea azul para consultar la tendencia del conjunto.', 'f4-pista'));
    }
    wrap.append(leg, svg);
    return wrap;
  }

  controlesFechas(a) {
    const limites = this.session.meta.limites_fechas;
    const form = this.node('form', null, 'f4-filtro-fechas');
    const campos = {};
    for (const [clave, titulo] of [['desde', 'Desde'], ['hasta', 'Hasta']]) {
      const label = this.node('label', titulo, 'f4-frecuencia');
      const input = this.node('input');
      input.type = 'date';
      input.required = true;
      input.min = limites.desde;
      input.max = limites.hasta;
      input.value = a.rango_fechas?.[clave] || limites[clave];
      input.disabled = this.busy;
      label.append(input);
      form.append(label);
      campos[clave] = input;
    }
    const aplicar = this.node('button', 'Filtrar fechas', 'f3-btn-sm');
    aplicar.type = 'submit';
    aplicar.disabled = this.busy;
    form.append(aplicar);
    const recalcular = rango => this.runAnalysis(a.tipo, a.variable, a.secundaria || '', this.subView,
      this.frecuenciaTemporal, rango ? null : this.anioTemporal, rango);
    form.onsubmit = e => {
      e.preventDefault();
      this.fechasAbiertas = false;
      recalcular({ desde: campos.desde.value, hasta: campos.hasta.value });
    };
    if (a.rango_fechas) form.append(this.button('Quitar filtro', () => recalcular(null), 'f3-btn-ghost f3-btn-sm'));
    return form;
  }

  etiquetaFrecuencia(frecuencia) {
    return { anual: 'Año', mensual: 'Mes', diaria: 'Día' }[frecuencia] || 'Periodo';
  }

  temporalInteractivo(a) {
    return Boolean(a?.tipo === 'temporal' && a === this.session?.analisis_actual
      && (this.isControlMode() || [1, 2].includes(this.session.nivel)) && !this.session.completada);
  }

  seleccionarPeriodo(a, periodo) {
    if (this.busy || !this.temporalInteractivo(a)) return;
    const seleccion = this.periodosComparados;
    if (seleccion.includes(periodo)) {
      this.periodosComparados = seleccion.filter(p => p !== periodo);
      this.marcaActiva = null;
    } else {
      seleccion.push(periodo);
    }
    const posicion = a.grafico.puntos.findIndex(p => p.periodo === periodo);
    if (posicion >= 0) this.paginaMapa = Math.floor(posicion / 12);
    if (this.session.nivel === 2) this.orientarSeleccionN2(a);
  }

  compararPeriodos(a, guardados = null) {
    const panel = this.node('section', null, 'f4-diag-card f4-comparar-periodos');
    const elegidos = guardados || this.periodosComparados;
    const series = [a, a.serie_secundaria].filter(Boolean);
    panel.append(this.node('h3', `Comparar periodos (${elegidos.length})`));
    if (!guardados) {
      panel.append(this.node('p', 'Selecciona puntos o filas del mapa. Repite el clic para quitar un periodo.'));
      const controles = this.node('div', null, 'f4-periodos-select');
      const select = this.node('select');
      select.setAttribute('aria-label', 'Añadir periodo');
      const opcion = this.node('option', 'Añadir periodo…');
      opcion.value = '';
      select.append(opcion);
      const disponibles = new Set(series.flatMap(serie => serie.grafico.puntos.filter(p => p.n).map(p => p.periodo)));
      elegidos.forEach(p => disponibles.delete(p));
      [...disponibles].sort().forEach(p => select.append(this.node('option', p)));
      select.disabled = this.busy || !disponibles.size;
      select.onchange = () => {
        if (!select.value) return;
        this.marcaActiva = null;
        this.seleccionarPeriodo(a, select.value);
        this.renderSinSaltar();
      };
      controles.append(select);
      if (elegidos.length) controles.append(this.button('Limpiar selección', () => {
        this.periodosComparados = [];
        this.marcaActiva = null;
        if (this.session.nivel === 2) this.orientarSeleccionN2(a);
        this.renderSinSaltar();
      }, 'f3-btn-sm'));
      panel.append(controles);
    }
    if (!elegidos.length) return panel;
    panel.append(this.node('p', 'En orden de selección. Las diferencias comparan la media de cada fila con la primera y con la anterior.'));
    series.forEach(serie => {
      const datos = new Map(serie.grafico.puntos.map(p => [p.periodo, p]));
      const medias = elegidos.map(p => datos.get(p)?.media).filter(Number.isFinite);
      const max = Math.max(...medias), min = Math.min(...medias);
      const contenedor = this.node('div', null, 'f4-tabla-periodos');
      const tabla = this.node('table');
      tabla.append(this.node('caption', serie.variable));
      const cabecera = this.node('thead');
      const titulos = this.node('tr');
      ['Periodo', 'Media', 'Mediana', 'Registros', 'Dif. inicial', 'Dif. anterior'].forEach(t => titulos.append(this.node('th', t)));
      cabecera.append(titulos);
      const cuerpo = this.node('tbody');
      elegidos.forEach((periodo, i) => {
        const p = datos.get(periodo);
        const fila = this.node('tr');
        const nombre = this.node('th', `${i + 1}. ${periodo}`);
        if (!guardados) {
          const quitar = this.button('×', () => {
            this.seleccionarPeriodo(a, periodo);
            this.renderSinSaltar();
          }, 'f3-btn-sm');
          quitar.setAttribute('aria-label', `Quitar ${periodo}`);
          nombre.append(quitar);
        }
        fila.append(nombre);
        const diferencia = j => {
          const base = datos.get(elegidos[j])?.media;
          return i && Number.isFinite(p?.media) && Number.isFinite(base) ? Number((p.media - base).toFixed(4)) : '—';
        };
        const media = this.node('td', String(p?.media ?? '—'));
        if (medias.length > 1 && (p?.media === min || p?.media === max)) {
          media.append(this.node('strong', min === max ? 'Iguales' : p.media === max ? 'Máx.' : 'Mín.'));
        }
        fila.append(media);
        [p?.mediana, p?.n, diferencia(0), diferencia(i - 1)].forEach(v => fila.append(this.node('td', String(v ?? '—'))));
        cuerpo.append(fila);
      });
      tabla.append(cabecera, cuerpo);
      contenedor.append(tabla);
      panel.append(contenedor);
    });
    return panel;
  }
  chartTemporal(a) {
    if (!a.serie_secundaria) return this.chartSerieTemporal(a, this.temporalInteractivo(a));
    const wrap = this.node('div', null, 'f4-series-vinculadas');
    if (this.subView !== 'heat') {
      wrap.append(this.node('p', 'Mismas fechas · Cada variable usa su propia escala vertical.', 'f1-note'));
    }
    [a, a.serie_secundaria].forEach(serie => {
      const panel = this.node('section');
      panel.append(this.node('h3', serie.variable),
        this.chartSerieTemporal(serie, this.temporalInteractivo(a), a));
      wrap.append(panel);
    });
    return wrap;
  }

  chartSerieTemporal(a, interactivo, seleccion = a) {
    if (this.subView === 'heat' && a.grafico.heatmap) {
      const hm = a.grafico.heatmap;
      const wrap = this.node('div');
      const legacy = Array.isArray(hm.meses);
      const filas = legacy ? hm.meses : a.grafico.puntos.map(p => p.periodo);
      const pagina = Math.min(this.paginaMapa, Math.ceil(filas.length / 12) - 1);
      const visibles = filas.slice(pagina * 12, (pagina + 1) * 12);
      const posiciones = new Map(visibles.map((periodo, i) => [periodo, i]));
      const unidad = hm.unidad || 'hora';
      const meses = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
      const columnas = unidad === 'mes' ? 12 : unidad === 'día' ? 31 : 24;
      const etiqueta = i => unidad === 'mes' ? meses[i] : unidad === 'día' ? String(i + 1) : String(i).padStart(2, '0') + 'h';
      const nombreMapa = legacy ? 'Mes del año × hora' : `${this.etiquetaFrecuencia(a.grafico.frecuencia)} × ${unidad}`;
      const W = 710, H = 52 + visibles.length * 17, padL = legacy ? 48 : 84, padT = 16, padR = 20, padB = 36;
      const innerW = W - padL - padR, innerH = H - padT - padB;
      const cellW = innerW / columnas, cellH = innerH / visibles.length;
      const svg = this.svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Mapa de calor ${nombreMapa} de ${a.variable}` });
      const lo = hm.min, hi = hm.max, span = (hi - lo) || 1;
      const colorFor = v => {
        const t = Math.max(0, Math.min(1, (v - lo) / span));
        const r = Math.round(232 - t * 212);
        const g = Math.round(244 - t * 172);
        const b = Math.round(248 - t * 98);
        return `rgb(${r},${g},${b})`;
      };
      visibles.forEach((periodo, i) => {
        const [year, month] = String(periodo).split('-').map(Number);
        const dias = unidad === 'día' ? new Date(Date.UTC(year, month, 0)).getUTCDate() : columnas;
        svg.append(this.svg('rect', { x: padL, y: padT + i * cellH, width: dias * cellW, height: cellH, fill: '#f1f5f9' }));
      });
      (hm.celdas || []).forEach(c => {
        const periodo = legacy ? hm.meses[c.mes - 1] : c.periodo;
        const fila = posiciones.get(periodo);
        if (fila === undefined) return;
        const col = (c.detalle ?? c.hora) - (unidad === 'hora' ? 0 : 1);
        const rect = this.svg('rect', {
          x: padL + col * cellW + 0.6,
          y: padT + fila * cellH + 0.6,
          width: Math.max(3, cellW - 1.2),
          height: Math.max(3, cellH - 1.2),
          rx: 2,
          fill: colorFor(c.valor),
        });
        rect.append(this.svg('title', {}, `${periodo} · ${unidad === 'día' ? 'día ' : ''}${etiqueta(col)} → ${c.valor} (n=${c.n})`));
        if (!legacy) {
          this.inspeccionarMarca(seleccion, rect, `celda-${a.variable}-${periodo}-${col}`,
            `${a.variable} · ${periodo} · ${unidad === 'día' ? 'día ' : ''}${etiqueta(col)}`,
            [['Promedio de la celda', c.valor], ['Registros', c.n]], col === 0,
            () => this.seleccionarPeriodo(seleccion, periodo));
        }
        svg.append(rect);
      });
      if (interactivo && !legacy) {
        this.periodosComparados.forEach((periodo, indice) => {
          const fila = posiciones.get(periodo);
          if (fila === undefined) return;
          svg.append(
            this.svg('rect', { x: padL, y: padT + fila * cellH, width: innerW, height: cellH,
              fill: 'none', stroke: '#a54812', 'stroke-width': 2, 'pointer-events': 'none' }),
            this.svg('text', { x: 7, y: padT + fila * cellH + 12, fill: '#a54812' }, String(indice + 1)),
          );
        });
      }
      visibles.forEach((m, idx) => {
        svg.append(this.svg('text', { x: padL - 7, y: padT + idx * cellH + cellH * 0.72, 'text-anchor': 'end' }, m));
      });
      for (let i = 0; i < columnas; i++) {
        if (unidad === 'hora' && i % 3 && i !== 23) continue;
        svg.append(this.svg('text', { x: padL + (i + 0.5) * cellW, y: H - 12, 'text-anchor': 'middle' }, etiqueta(i)));
      }
      const leg = this.node('div', null, 'f3-legend-row');
      leg.append(this.node('span', `Mapa de calor ${nombreMapa} · ${a.variable}: claro (${lo}) → oscuro (${hi}) · gris = sin registros`));
      if (interactivo) {
        leg.append(this.node('span', '👆 Haz clic en una fila para comparar periodos', 'f4-interact-hint'));
      }
      wrap.append(leg, svg);
      if (filas.length > 12) {
        const nav = this.node('div', null, 'f3-subtabs f4-mapa-paginas');
        const anterior = this.button('‹ Anteriores', () => { this.paginaMapa = pagina - 1; this.render(); });
        const siguiente = this.button('Siguientes ›', () => { this.paginaMapa = pagina + 1; this.render(); });
        anterior.disabled ||= pagina === 0;
        siguiente.disabled ||= (pagina + 1) * 12 >= filas.length;
        nav.append(anterior, this.node('span', `${visibles[0]} a ${visibles.at(-1)}`), siguiente);
        wrap.append(nav);
      }
      return wrap;
    }
    const pts = a.grafico.puntos || [];
    const wrap = this.node('div');
    const vals = pts.flatMap(p => [p.media, p.mediana]).filter(v => v !== null);
    if (!vals.length) { wrap.append(this.node('p', 'Sin puntos temporales.')); return wrap; }
    const lo = Math.min(0, ...vals), hi = Math.max(1, ...vals);
    const x = i => 58 + (pts.length === 1 ? 305 : (i * 616) / Math.max(1, pts.length - 1));
    const y = v => 198 - ((v - lo) / ((hi - lo) || 1)) * 165;
    const svg = this.svg('svg', { viewBox: '0 0 710 245', role: 'img', 'aria-label': a.titulo });
    [lo, (lo + hi) / 2, hi].forEach(v => svg.append(
      this.svg('line', { x1: 58, x2: 678, y1: y(v), y2: y(v), stroke: '#e5ebf3' }),
      this.svg('text', { x: 50, y: y(v) + 4, 'text-anchor': 'end' }, Number(v.toPrecision(3)))
    ));
    [['media', '#137c87', 'none'], ['mediana', '#1d5bd6', '5,3']].forEach(([key, color, dash]) => {
      let d = '', conn = false;
      pts.forEach((p, i) => {
        if (p[key] === null) { conn = false; return; }
        d += `${conn ? 'L' : 'M'}${x(i)},${y(p[key])} `;
        conn = true;
      });
      svg.append(this.svg('path', { d, fill: 'none', stroke: color, 'stroke-width': 2.2, 'stroke-dasharray': dash }));
    });
    const sinSeleccionAun = interactivo && !this.periodosComparados.length && !this.marcaActiva;
    const idxPico = pts.reduce((best, p, idx) => (p.media !== null && (best < 0 || p.media > pts[best].media) ? idx : best), -1);
    pts.forEach((p, i) => {
      if (p.media === null) return;
      if (sinSeleccionAun && i === idxPico) {
        svg.append(this.svg('circle', {
          cx: x(i), cy: y(p.media), r: 10, fill: '#ea580c', opacity: 0.22, class: 'f4-dot-pulse', 'pointer-events': 'none',
        }));
      }
      const dot = this.svg('circle', {
        cx: x(i), cy: y(p.media), r: interactivo ? 4.2 : 3.3,
        fill: sinSeleccionAun && i === idxPico ? '#ea580c' : '#0f766e',
        stroke: '#ffffff', 'stroke-width': 1.2,
        class: interactivo ? 'f4-dot-click' : '',
      });
      dot.append(this.svg('title', {}, `${p.periodo} · Media: ${p.media} · Mediana: ${p.mediana} (n=${p.n}) · Clic para comparar`));
      this.inspeccionarMarca(seleccion, dot, `serie-${a.variable}-${p.periodo}`, `${a.variable} · ${p.periodo}`,
        [['Promedio', p.media], ['Mediana', p.mediana], ['Registros', p.n]], pts.length <= 30 || i === 0,
        () => this.seleccionarPeriodo(seleccion, p.periodo));
      if (interactivo || (this.session.nivel === 3 && !this.session.completada)) {
        const indice = this.periodosComparados.indexOf(p.periodo);
        if (indice >= 0) {
          dot.setAttribute('r', '6');
          dot.setAttribute('fill', '#a54812');
          svg.append(this.svg('text', { x: x(i), y: y(p.media) - 10, 'text-anchor': 'middle',
            fill: '#a54812' }, String(indice + 1)));
        }
      }
      svg.append(dot);
    });
    [...new Set([0, Math.floor((pts.length - 1) / 2), pts.length - 1])].forEach(i => {
      svg.append(this.svg('text', { x: x(i), y: 222, 'text-anchor': 'middle' }, pts[i].periodo));
    });
    const leg = this.node('div', null, 'f3-legend-row');
    const l1 = this.node('span', 'Línea sólida: Media'); l1.style.color = '#137c87';
    const l2 = this.node('span', 'Línea punteada: Mediana'); l2.style.color = '#1d5bd6';
    leg.append(l1, l2, this.node('span', `Huecos respetados: ${a.cifras.periodos_vacios}`));
    if (interactivo) {
      leg.append(this.node('span', '👆 Haz clic en cualquier punto para ver su cifra y comparar', 'f4-interact-hint'));
    }
    wrap.append(leg, svg);
    return wrap;
  }

  renderKPIs(a) {
    const kpis = this.node('div', null, 'f3-kpis');
    const add = (lbl, val, cls = '') => {
      const k = this.node('div', null, 'f3-kpi');
      k.append(this.node('span', lbl), this.node('strong', String(val), cls));
      kpis.append(k);
    };
    const c = a.cifras;
    if (a.tipo === 'distribucion') {
      add('Media', c.media);
      add('Mediana', c.mediana);
      add('IQR', c.iqr);
      add('Asimetría', c.asimetria, Math.abs(c.asimetria) >= 1 ? 'delta-warn' : 'delta-good');
      add('Extremos', `${c.candidatos_iqr} (${c.pct_extremos}%)`);
    } else if (a.tipo === 'comparacion') {
      add('Grupos', c.cantidad_grupos);
      add('Mayor media', `${c.mayor_media_grupo} (${c.mayor_media_valor})`);
      add('Menor media', `${c.menor_media_grupo} (${c.menor_media_valor})`);
      add('Diferencia', c.diferencia_medias);
    } else if (a.tipo === 'relacion') {
      add('Pearson r', c.pearson_r);
      add('Spearman ρ', c.spearman_rho);
      add('Fuerza', `${c.fuerza_lineal} (${c.sentido})`);
      add('Pares válidos', c.pares_validos.toLocaleString('es-PE'));
    } else {
      add('Cobertura', `${c.inicio} → ${c.fin}`);
      add('Cambio neto', (c.cambio_neto >= 0 ? '+' : '') + c.cambio_neto);
      add('Pico', `${c.pico_periodo} (${c.pico_valor})`);
      add('Huecos', c.periodos_vacios, c.periodos_vacios > 0 ? 'delta-warn' : 'delta-good');
    }
    return kpis;
  }

  taskInstruction({ tipo, id, variable: x, secundaria: y }) {
    if (id === 'ciclicidad') return [`Busca ciclos en ${x}`, 'Compara la misma columna en dos filas del mapa. ¿Qué patrón se repite?'];
    if (id === 'variabilidad') return [`Mide la variabilidad de ${x}`, 'Compara los cuartiles y revisa si hay valores extremos.'];
    return {
      temporal: [`Compara periodos de ${x}${y ? ' y ' + y : ''}`, y
        ? 'Elige varios periodos y comprueba si ambas medidas cambian en la misma dirección.'
        : 'Cita el valor de cada periodo y describe cuánto cambió.'],
      relacion: [`Relaciona ${x} con ${y}`, 'Describe la dirección de la relación y respáldala con el coeficiente r o ρ.'],
      comparacion: [`Compara ${y} por ${x}`, 'Elige dos grupos y calcula la diferencia entre sus medianas.'],
      distribucion: [`Describe la distribución de ${x}`, 'Compara la media con la mediana y explica cuál representa mejor los datos.'],
    }[tipo];
  }

  buildAnalysisTasks() {
    const s = this.session;
    if (!s) return [];
    return (s.rutas_objetivo || []).map(ruta => ({
      ...ruta,
      var1: ruta.variable,
      var2: ruta.secundaria || '',
      subView: ruta.id === 'ciclicidad' ? 'heat' : 'principal',
      varsTxt: [ruta.variable, ruta.secundaria || (ruta.tipo === 'temporal' ? 'tiempo' : '')].filter(Boolean).join(' · '),
    }));
  }

  matchesTask(a, task) {
    if (!a || a.tipo !== task.tipo) return false;
    const same = a.variable === task.var1 && (a.secundaria || '') === task.var2;
    return same || (a.tipo === 'relacion' && a.variable === task.var2 && a.secundaria === task.var1);
  }

  isAnalysisTaskDone(task) {
    return this.session.evidencias.some(ev => ev.nota?.trim() && this.matchesTask(ev, task)
      && (task.id !== 'ciclicidad' || !ev.grafico?.heatmap || ev.subvista === 'heat')
      && (task.id !== 'evolucion' || ev.subvista !== 'heat'));
  }

  readingPrompt(a) {
    if (!a) return '';
    if (a.tipo === 'temporal' && this.subView === 'heat' && a.grafico?.heatmap) {
      return 'Identifica la fila y la columna donde aparece el patrón. Compara dos celdas y revisa cuántos registros resumen.';
    }
    return {
      temporal: 'Compara varios periodos. ¿En qué dirección cambia la medida y qué huecos limitan la comparación?',
      distribucion: 'Ubica el valor típico y la dispersión. ¿La mediana o la media representa mejor lo que observas?',
      relacion: 'Describe la dirección y la forma de la nube. ¿Qué valor de r o ρ respalda tu lectura y qué papel tienen los puntos extremos?',
      comparacion: 'Compara la misma medida entre dos grupos. ¿Qué dos cifras muestran la diferencia y cuántos registros tiene cada grupo?',
    }[a.tipo];
  }

  focusAnalysisTask(task, idx) {
    this.activeTaskIdx = idx;
    this.stageMode = 'explorar';
    this.runAnalysis(task.tipo, task.var1, task.var2, task.subView || 'principal');
  }

  /* ==================== ANDAMIAJE NOVATO F4 (N2 ORIENTAR · N3 DIRIGIR · N4 PRESCRIBIR) ==================== */

  preguntasN2(a, ev) {
    const x = a.variable, y = a.secundaria;
    const vista = ev ? ev.subvista : this.subView;
    const periodos = ev ? ev.comparacion_periodos?.periodos || [] : this.periodosComparados;
    const tramo = periodos.length >= 2 ? `entre ${periodos[0]} y ${periodos.at(-1)}` : 'entre los periodos que observaste';
    const preguntas = {
      relacion: [
        `Cuando ${x} aumenta, ¿qué suele pasar con ${y}?`,
        `¿Qué te dice el valor de Pearson sobre la dirección y la fuerza de esa relación?`,
        '¿Hay puntos que se alejen de la tendencia? ¿Cómo matizarías tu observación?'],
      temporal: vista === 'heat' ? [
        '¿En qué filas o columnas se repite un patrón de color?',
        '¿Qué promedios tienen dos celdas que ilustren ese patrón?',
        '¿Se mantiene el patrón en todas las filas con registros?']
        : [
          y ? `¿Cómo varió ${y} cuando subió ${x}?` : `¿Cómo cambió ${x} ${tramo}?`,
          `¿Qué valores de ${x}${y ? ' y ' + y : ''} puedes comparar ${tramo} para respaldar tu observación?`,
          y ? '¿En qué tramos se movieron en direcciones distintas? ¿Cómo lo explicarías en tu hallazgo?'
            : '¿El cambio se mantuvo o hubo algún periodo en que se invirtió?'],
      distribucion: [
        vista === 'box' ? `¿Qué tan dispersa está la mitad central de ${x}?` : `¿En qué intervalos se concentran los valores de ${x}?`,
        '¿Qué cifra representa mejor un valor típico y por qué?',
        '¿Cómo influyen los valores más alejados en tu lectura del promedio?'],
      comparacion: [
        `¿Qué diferencias observas en ${y} entre los grupos de ${x}?`,
        '¿Qué valores de dos grupos respaldan esa diferencia?',
        vista === 'box' ? '¿Qué cambia al comparar la amplitud de las cajas?' : '¿Se mantiene la diferencia si comparas medianas en lugar de promedios?'],
    }[a.tipo];
    const lista = [
      ['supuestos', preguntas[0]], ['lectura', preguntas[1]], ['coherencia', preguntas[2]],
      ['seleccion', '¿Qué parte de tu pregunta inicial puedes responder con este gráfico?'],
    ];
    const criterios = ev && this.session.resultado?.criterios;
    if (criterios) lista.sort(([a], [b]) => (criterios[a]?.puntuacion ?? 2) - (criterios[b]?.puntuacion ?? 2));
    return lista;
  }

  pistaN2(a, vista, id) {
    const x = a.variable, y = a.secundaria;
    if (id === 'seleccion') return 'Vuelve a tu pregunta inicial. Identifica las variables que menciona y busca dónde se representan en el gráfico.';
    const pistas = {
      relacion: [
        `Recorre la nube de izquierda a derecha. A medida que aumenta ${x}, observa si los puntos de ${y} tienden a quedar más arriba, más abajo o a la misma altura.`,
        'Observa el coeficiente de Pearson junto al gráfico. El signo indica la dirección de la relación lineal. Cuanto más cerca esté de −1 o +1, más fuerte es. Cerca de 0 puede haber poca relación lineal.',
        'Mira los puntos que quedan lejos de la recta. Compara su posición con la del resto de la nube antes de describir una regla general.'],
      temporal: vista === 'heat' ? [
        'Recorre una misma columna en distintas filas. Busca zonas oscuras que se repitan. El gris indica ausencia de registros.',
        'Elige dos celdas de la misma columna. Compara sus promedios y la cantidad de registros que resume cada una.',
        'Busca una fila donde cambie el patrón de color. Distingue un promedio bajo de una celda sin mediciones.']
        : [
          y ? `Busca un tramo en el que ${x} aumente. Mira las mismas fechas en la serie de ${y}. Compara la dirección de los cambios, porque las escalas verticales pueden ser distintas.`
            : `Recorre la serie de ${x} desde las fechas más antiguas. Fíjate en los tramos donde la línea cambia de dirección.`,
          `Elige dos fechas con registros. Compara la media de ${x}${y ? ' y la de ' + y : ''} al inicio y al final del tramo. Mantén el mismo orden de fechas.`,
          y ? 'Recorre otros tramos. Busca algún intervalo en que una serie aumente y la otra disminuya o se mantenga estable.'
            : 'Revisa los puntos entre las dos fechas. Un aumento entre los extremos puede incluir descensos intermedios.'],
      distribucion: [
        vista === 'box' ? 'Observa los dos bordes de la caja. Entre ellos se concentra la mitad central de las observaciones.'
          : 'Localiza las barras más altas y lee los intervalos que ocupan. La altura indica cuántos datos hay en cada intervalo.',
        'Compara el promedio con la mediana. La mediana es el valor central de los datos ordenados y suele cambiar menos ante valores extremos.',
        'Busca valores alejados del centro. Observa si el promedio se desplaza hacia ellos respecto de la mediana.'],
      comparacion: [
        vista === 'box' ? 'Compara la altura de las rayas moradas entre las cajas. Cada una indica la mediana de un grupo.'
          : 'Elige dos grupos y compara las barras del mismo color. El verde representa la media y el morado, la mediana.',
        `Compara la misma medida de ${y} en dos grupos de ${x}. Anota los dos valores y observa cuánto se separan.`,
        vista === 'box' ? 'Compara la altura de las cajas. Una caja más alta indica más variación en la mitad central de los datos.'
          : 'Compara el orden de los grupos según sus medias y luego según sus medianas. Fíjate si cambia el orden.'],
    };
    return pistas[a.tipo][{supuestos: 0, lectura: 1, coherencia: 2}[id]];
  }

  orientarSeleccionN2(a) {
    this.guiaN2 = this.graficoVinculado || '';
    const clave = this.guiaN2 || this.claveGrafico();
    this.respuestasN2 ??= new Map();
    const guia = this.respuestasN2.get(clave) || { respuestas: {} };
    const marca = this.marcaActiva;
    const periodos = this.periodosComparados;
    const extremo = marca?.id.startsWith('extremo-') ||
      (a.tipo === 'relacion' && a.grafico.puntos.some(p => p.extremo && marca?.id === 'fila-' + p.fila));
    let pista, pregunta;
    if (periodos.length > 1) {
      pista = `Elegiste ${periodos.length} periodos. Contrasta las medias en la tabla y comprueba el orden de las fechas.`;
      pregunta = '¿Qué diferencias entre los periodos seleccionados respaldan o matizan tu observación?';
    } else if (marca?.id === 'tendencia') {
      pista = 'Relaciona el signo de Pearson con la inclinación de la recta y su magnitud con la dispersión de los puntos.';
      pregunta = '¿Cómo describirías la dirección y la fuerza de la relación usando la nube de puntos y Pearson?';
    } else if (extremo) {
      pista = 'Compara el valor seleccionado con la zona donde se concentra el resto de los datos.';
      pregunta = '¿Cómo podría influir ese valor en tu interpretación del conjunto?';
    } else if (marca || periodos.length) {
      pista = `Observa «${marca?.titulo || periodos[0]}» en relación con los demás datos del gráfico.`;
      pregunta = '¿Qué tiene en común con el patrón general y en qué se diferencia?';
    }
    if (!guia.respondiendo || !guia.paso?.startsWith('contexto:')) {
      const id = 'contexto:' + pista;
      guia.contexto = pista ? { id, pista, pregunta } : null;
      if (!guia.respondiendo) guia.paso = pista ? id : null;
    }
    this.respuestasN2.set(clave, guia);
  }

  async volverAlGraficoN2(ev) {
    if (this.busy) return;
    await this.runAnalysis(ev.tipo, ev.variable, ev.secundaria || '', ev.subvista || 'principal',
      ev.grafico.frecuencia || 'auto', ev.grafico.anio ?? null, ev.rango_fechas || null, ev.grafico.mes ?? null);
    if (this.error) return;
    this.guiaN2 = this.graficoVinculado = ev.id;
    this.periodosComparados = [...(ev.comparacion_periodos?.periodos || [])];
    this.render();
    this.host.querySelector('.f3-stage .f3-chart-card')?.scrollIntoView({block: 'nearest'});
  }

  editarHallazgoN2(ev) {
    this.guiaN2 = ev.id;
    this.stageMode = 'tablero';
    this.render();
    this.host.querySelector('[data-hallazgo="' + ev.id + '"] textarea')?.focus();
  }

  buildN2Orientacion(tasks) {
    const s = this.session;
    const wrap = this.node('div', null, 'f3-n2-stack');
    const actual = s.analisis_actual;
    const opciones = [...s.evidencias];
    if (actual) opciones.push(null);
    if (!opciones.length) {
      wrap.append(this.node('p', '¿Qué variables de tu pregunta necesitas explorar? Elige un gráfico para empezar.'));
      return wrap;
    }
    const opcion = this.guiaN2 ?? (s.resultado || this.stageMode === 'tablero' ? opciones[0]?.id : '');
    const ev = s.evidencias.find(e => e.id === opcion) || (actual ? null : opciones[0]);
    const a = ev || actual;
    const clave = ev?.id || this.claveGrafico();
    this.respuestasN2 ??= new Map();
    if (!this.respuestasN2.has(clave)) this.respuestasN2.set(clave, { respuestas: {}, paso: null });
    const guia = this.respuestasN2.get(clave);
    const lista = this.preguntasN2(a, ev);
    const personalizada = ev ? s.apoyo?.orientaciones?.[ev.id]
      : s.apoyo?.grafico === a.titulo ? s.apoyo?.orientaciones?.actual : null;
    if (personalizada) {
      const posicion = lista.findIndex(([id]) => id === personalizada.foco);
      if (posicion >= 0) {
        lista.splice(posicion, 1);
        lista.unshift([personalizada.foco, personalizada.pregunta, personalizada.pista]);
      }
    } else if (ev && !s.resultado) {
      const posicion = lista.findIndex(([id]) => id === 'lectura');
      lista.splice(posicion, 1);
      lista.unshift(['lectura', '¿Qué evidencia del gráfico respalda lo que acabas de escribir?',
        'Relee tu hallazgo y busca un valor o una comparación que permita comprobarlo.']);
    }
    if (guia.contexto) lista.unshift([guia.contexto.id, guia.contexto.pregunta, guia.contexto.pista]);
    for (const [id, anterior] of Object.entries(guia.pistasGuardadas || {})) {
      if (guia.respuestas[id]?.trim() && id !== guia.contexto?.id) lista.push([id, anterior.pregunta, anterior.pista]);
    }
    const selector = this.node('select');
    selector.setAttribute('aria-label', 'Hallazgo para trabajar');
    opciones.forEach(e => {
      const opt = this.node('option', e ? e.id + ' · ' + e.titulo : 'Gráfico actual');
      opt.value = e?.id || '';
      selector.append(opt);
    });
    selector.value = ev?.id || '';
    selector.disabled = this.busy;
    selector.onchange = () => {
      this.guiaN2 = selector.value;
      this.graficoVinculado = null;
      this.stageMode = selector.value ? 'tablero' : 'explorar';
      this.render();
      if (selector.value) this.host.querySelector('[data-hallazgo="' + selector.value + '"]')?.scrollIntoView({block: 'nearest'});
    };
    const card = this.node('section', null, 'f3-n2-card f4-preguntas');
    card.append(this.node('strong', 'Profundiza en tu hallazgo'), selector);
    if (ev) {
      const botones = this.node('div', null, 'f3-n2-actions');
      botones.append(this.button('Volver al gráfico', () => this.volverAlGraficoN2(ev), 'f3-btn-sm'),
        this.button('Editar hallazgo', () => this.editarHallazgoN2(ev), 'f3-btn-sm'));
      card.append(this.node('blockquote', this.borradores[ev.id] ?? ev.nota), botones);
    }
    else card.append(this.node('strong', a.titulo));
    const paso = this.node('div');
    const mostrar = (i, foco = false, responder = false) => {
      const [id, pregunta, orientacion] = lista[i];
      guia.paso = id;
      guia.respondiendo = responder;
      const progreso = this.node('small');
      if (!responder) {
        progreso.textContent = `Paso ${i + 1} de ${lista.length} · Observa`;
        const pista = this.node('p', orientacion || this.pistaN2(a, ev ? ev.subvista : this.subView, id));
        const listo = this.button('Ver pregunta', () => mostrar(i, true, true), 'f3-btn-teal');
        paso.replaceChildren(progreso, pista, listo);
        if (i > 0) paso.append(this.button('Anterior', () => mostrar(i - 1, true, true), 'f3-btn-sm'));
        if (foco) listo.focus();
        return;
      }
      const label = this.node('label', pregunta);
      const campo = this.node('textarea');
      campo.rows = 4;
      campo.maxLength = 600;
      campo.disabled = this.busy;
      campo.placeholder = 'Escribe tu observación…';
      campo.value = guia.respuestas[id] || '';
      label.append(campo);
      const nav = this.node('div', null, 'f3-n2-actions');
      const anterior = this.button('Anterior', () => mostrar(i - 1, true, true), 'f3-btn-sm');
      const siguiente = this.button('Siguiente', () => mostrar(i + 1, true), 'f3-btn-sm');
      anterior.disabled ||= i === 0;
      siguiente.disabled ||= i === lista.length - 1;
      nav.append(anterior, siguiente);
      const aviso = this.node('p', '', 'f1-note');
      const incorporar = this.button('Añadir al borrador', async () => {
        await this.terminarRedaccion();
        if (!incorporar.isConnected) return;
        const original = ev ? (this.borradores[ev.id] ?? ev.nota) : this.notaEvidencia;
        const texto = this.combinarHallazgo(original, guia.respuestas);
        if (texto.length > this.constructor.limiteHallazgo) {
          aviso.textContent = `El borrador supera el límite por ${texto.length - this.constructor.limiteHallazgo} caracteres. Acorta tus respuestas o el texto original.`;
          return;
        }
        if (ev) this.borradores[ev.id] = texto;
        else this.notaEvidencia = texto;
        this.respuestasN2.delete(clave);
        this.guiaN2 = ev?.id || '';
        this.stageMode = ev ? 'tablero' : 'explorar';
        this.render();
        this.host.querySelector('[data-hallazgo="' + (ev?.id || 'nuevo') + '"] textarea')?.focus();
      }, 'f3-btn-teal');
      const actualizar = () => {
        const n = Object.values(guia.respuestas).filter(v => v.trim()).length;
        progreso.textContent = `Pregunta ${i + 1} de ${lista.length} · ${n} respondidas`;
        incorporar.disabled = this.busy || !n;
        const base = ev ? (this.borradores[ev.id] ?? ev.nota) : this.notaEvidencia;
        const total = this.combinarHallazgo(base, guia.respuestas).length;
        aviso.textContent = `Hallazgo con respuestas · ${total} de ${this.constructor.limiteHallazgo} caracteres. ` +
          (total > this.constructor.limiteHallazgo ? 'Acorta el texto antes de revisar.' : 'Al revisar se guardará todo junto.');
        this.actualizarRevision();
      };
      campo.oninput = () => {
        guia.respuestas[id] = campo.value;
        if (id.startsWith('contexto:')) {
          guia.pistasGuardadas ??= {};
          guia.pistasGuardadas[id] = { pregunta, pista: orientacion };
        }
        actualizar();
      };
      actualizar();
      paso.replaceChildren(progreso, this.button('Volver a la guía', () => mostrar(i, true), 'f3-btn-sm'), label,
        this.redaccionAutomatica(campo, ev, guia, id, pregunta), nav, aviso, incorporar);
      if (foco) campo.focus();
    };
    mostrar(Math.max(0, lista.findIndex(([k]) => k === guia.paso)), false, guia.respondiendo);
    card.append(paso);
    wrap.append(card);
    const idx = tasks.findIndex(t => !this.isAnalysisTaskDone(t) && !this.matchesTask(actual, t));
    if (idx >= 0) wrap.append(this.button('Explorar ' + tasks[idx].titulo, () => this.focusAnalysisTask(tasks[idx], idx), 'f3-btn-sm'));
    return wrap;
  }

  buildN3Dirigir(s, bench) {
    const n = this.node.bind(this);
    const guia = s.apoyo;
    const ev = s.analisis_actual;
    const centro = n('section', null, 'f3-col');
    centro.dataset.focusPanel = '2';
    centro.addEventListener('pointerdown', () => { this.focusStep = 2; this.syncVisualFocus(); });
    const panel = n('aside', null, 'f3-col f3-assist-col f4-dirigido');
    panel.dataset.focusPanel = 'assist';
    panel.addEventListener('pointerdown', () => { this.focusStep = 'assist'; this.syncVisualFocus(); });
    const titulo = n('div', null, 'f1-assist-head');
    titulo.append(n('span', '2', 'f1-step-dot'), n('strong', s.completada ? 'Evidencia confirmada' : 'Análisis guiado'), n('span', 'Elige aquí', 'f1-focus-pill'));
    const contenido = n('div', null, 'f3-col-scroll');
    panel.append(titulo, contenido);
    bench.append(centro, panel);
    if (s.completada || !guia?.id || !guia.opciones || !ev) {
      centro.append(this.buildN4Prescribir(s, null));
      contenido.append(n('p', s.completada ? 'Tus hallazgos están listos para la conclusión.' : 'Espera a que se cargue la guía para continuar.'));
      return;
    }
    const cabecera = n('div', null, 'f3-lab-head');
    const titCentro = n('h3', null, 'f3-lab-title');
    titCentro.append(n('span', '1', 'f1-step-dot'), document.createTextNode(ev.titulo), n('span', 'Compara aquí', 'f1-focus-pill'));
    cabecera.append(titCentro);
    const grafico = n('div', null, 'f3-stage f4-dirigido');
    centro.append(cabecera, grafico);
    grafico.append(n('p', guia.mensaje, 'f4-indicacion'));
    contenido.append(n('p', 'Paso ' + guia.paso + ' de ' + guia.total, 'f3-section-label'));
    if (guia.anterior) contenido.append(n('p', '✓ Hallazgo guardado. ' + guia.anterior, 'f3-banner ok'));
    for (const aviso of guia.avisos || []) contenido.append(n('p', aviso, 'f3-banner err'));
    this.periodosComparados = [...guia.periodos];
    const figura = this.renderChartFor(ev, ev.subvista);
    const tarjeta = n('div', null, 'f3-chart-card');
    tarjeta.append(figura);
    grafico.append(tarjeta);
    if (this.marcaActiva && this.tareaDirigida === guia.id) {
      grafico.append(n('p', this.marcaActiva.titulo + ' · ' +
        this.marcaActiva.valores.map(([k,v]) => k + ' ' + v).join(' · '), 'f4-indicacion'));
    }
    if (this.tareaDirigida !== guia.id) {
      this.tareaDirigida = guia.id;
      this.eleccionDirigida = null;
      this.marcaActiva = null;
    }
    if (guia.periodos.length) {
      const resumen = n('div', null, 'f4-valores-dirigidos');
      for (const serie of [ev, ev.serie_secundaria].filter(Boolean)) {
        for (const periodo of guia.periodos) {
          const p = serie.grafico.puntos.find(p => p.periodo === periodo);
          if (p) resumen.append(n('span', serie.variable + ' · ' + periodo + ' · Media ' + p.media));
        }
      }
      grafico.append(resumen);
    }
    contenido.append(n('h3', '¿Qué hallazgo respalda el gráfico?'), n('p', 'Elige una interpretación y confirma para guardarla.'));
    const grupo = n('div', null, 'f4-elecciones');
    const aviso = n('p', this.error || guia.intentos.at(-1)?.pista || '', 'f4-pista-eleccion');
    aviso.setAttribute('role', 'status');
    let indice = this.eleccionDirigida;
    const confirmar = this.button('Confirmar hallazgo', async () => {
      if (indice === null || this.busy) return;
      this.busy = true;
      this.error = '';
      for (const boton of panel.querySelectorAll('button')) boton.disabled = true;
      try {
        const r = await this.api('/api/fase4/seleccionar', {
          method: 'POST', headers: this.headers(),
          body: JSON.stringify({revision: s.revision, id: guia.id, indice}),
        });
        this.session = r.estado;
        this.eleccionDirigida = null;
        this.marcaActiva = null;
        this.periodosComparados = [];
      } catch (error) { this.error = error.message; }
      finally {
        this.busy = false;
        this.render();
        this.host.querySelector('.f4-pista-eleccion:not(:empty)')?.scrollIntoView({block:'nearest'});
      }
    }, 'f3-btn-primary');
    confirmar.disabled = this.busy || indice === null;
    guia.opciones.forEach((texto, i) => {
      const opcion = this.button('', () => {
        indice = this.eleccionDirigida = i;
        for (const b of grupo.children) b.setAttribute('aria-pressed', String(b === opcion));
        confirmar.disabled = false;
      }, 'f4-opcion');
      opcion.setAttribute('aria-pressed', String(indice === i));
      opcion.append(n('strong', 'ABCD'[i]), n('span', texto));
      if (guia.intentos.some(t => t.indice === i)) {
        opcion.disabled = true;
        opcion.classList.add('descartada');
      }
      grupo.append(opcion);
    });
    const acciones = n('footer');
    acciones.append(confirmar);
    contenido.append(aviso, grupo, acciones);
  }

  buildN4Prescribir(s, nextHandler) {
    const n = this.node.bind(this);
    const vista = n('div', null, 'f4-prescrito');
    const cabecera = n('header');
    cabecera.append(n('strong', s.nivel === 3 ? 'Análisis guiado' : 'Análisis resuelto'), n('h2', s.objetivo?.pregunta || 'Resultados del análisis'));
    vista.append(cabecera);
    if (!s.completada) {
      vista.append(n('p', this.error || 'Preparando los resultados del gráfico…'));
      if (!this.busy) vista.append(this.button('Volver a cargar el análisis', async () => {
        this.busy = true;
        this.error = '';
        this.render();
        try {
          const r = await this.api('/api/fase4/apoyo', {
            method: 'POST', headers: this.headers(), body: JSON.stringify({ revision: s.revision }),
          });
          this.session = r.estado;
        } catch (e) { this.error = e.message; }
        finally { this.busy = false; this.render(); }
      }, 'f3-btn-primary'));
      return vista;
    }
    const continuar = () => this.button('Continuar a Conclusión (F5) →', () => nextHandler(s.sesion), 'f3-btn-primary');
    if (nextHandler) cabecera.append(continuar());
    vista.append(n('p', s.nivel === 3 ? 'Elegiste los hallazgos que coinciden con los datos. Ya están guardados para tu conclusión.' :
      'Los hallazgos se calcularon con los datos del gráfico y ya están guardados para tu conclusión.'));
    for (const aviso of s.apoyo?.avisos || []) vista.append(n('p', aviso, 'f3-banner err'));
    for (const ev of s.evidencias) {
      const card = n('article', null, 'f3-chart-card');
      card.append(n('h3', ev.titulo));
      const lectura = n('div', null, 'f4-lectura-final');
      for (const frase of ev.nota.split('\n')) lectura.append(n('p', frase));
      card.append(lectura, this.renderChartFor(ev, ev.subvista));
      vista.append(card);
    }
    if (nextHandler) vista.append(continuar());
    return vista;
  }

  chartRangeProfile(a) {
    const rangos = a.grafico?.perfil_por_rango || [];
    if (rangos.length < 2) return null;

    const chart = this.svg('svg', {
      viewBox: '0 0 660 200', role: 'img',
      'aria-label': rangos.map(r => `${a.variable} de ${r.desde} a ${r.hasta}: mediana de ${a.secundaria} ${r.mediana}, ${r.n} pares`).join('. '),
    });
    const valores = rangos.map(r => r.mediana);
    const min = Math.min(...valores);
    const max = Math.max(...valores);
    const margen = (max - min || Math.abs(min) || 1) * 0.15;
    const y = valor => 140 - (valor - min + margen) * 112 / (max - min + margen * 2);
    const precision = valor => Number(valor.toPrecision(5));
    const paso = 585 / rangos.length;

    [...new Set([min, (min + max) / 2, max])].forEach(valor => {
      chart.append(
        this.svg('line', { x1: 60, x2: 645, y1: y(valor), y2: y(valor), stroke: '#dce6ee' }),
        this.svg('text', { x: 54, y: y(valor) + 4, 'text-anchor': 'end' }, precision(valor)),
      );
    });
    rangos.forEach((r, i) => {
      const x = 60 + (i + .5) * paso;
      const cy = y(r.mediana);
      const etiqueta = r.desde === r.hasta ? precision(r.desde) : `${precision(r.desde)}–${precision(r.hasta)}`;
      const punto = this.svg('circle', { cx: x, cy, r: 6, fill: '#137c87' });
      punto.append(this.svg('title', {}, `${a.secundaria}: mediana ${r.mediana} · ${r.n} pares`));
      this.inspeccionarMarca(a, punto, `rango-${i}`, `${a.variable}: ${etiqueta}`,
        [[`Mediana de ${a.secundaria}`, r.mediana], ['Pares completos', r.n]]);
      chart.append(
        punto,
        this.svg('text', { x, y: cy - 11, 'text-anchor': 'middle' }, precision(r.mediana)),
        this.svg('text', { x, y: 158, 'text-anchor': 'middle' }, etiqueta),
        this.svg('text', { x, y: 175, 'text-anchor': 'middle', fill: '#475569' }, `n = ${r.n}`),
      );
    });
    chart.append(this.svg('text', { x: 350, y: 195, 'text-anchor': 'middle' }, `Rangos de ${a.variable}`));
    return chart;
  }

  chartTemporalCoverage(a) {
    const periodos = a.grafico.puntos;
    const max = Math.max(1, ...periodos.map(p => p.n));
    const ancho = 560 / periodos.length;
    const chart = this.svg('svg', {
      viewBox: '0 0 660 174', role: 'img',
      'aria-label': `Cobertura ${a.cifras.frecuencia} de ${a.variable}. ${a.cifras.periodos_vacios} periodos sin datos.`,
    });
    chart.append(
      this.svg('text', { x: 50, y: 19 }, `${max} registros`),
      this.svg('line', { x1: 50, y1: 122, x2: 610, y2: 122, stroke: '#dce6ee' }),
    );
    periodos.forEach((p, i) => {
      const h = 88 * p.n / max;
      const barra = this.svg('rect', {
        x: 50 + ancho * i, y: p.n ? 122 - h : 119, width: Math.max(1, ancho * .86),
        height: p.n ? h : 3, fill: p.n ? '#137c87' : '#b45309',
      });
      barra.append(this.svg('title', {}, `${p.periodo}: ${p.n} registros`));
      this.inspeccionarMarca(a, barra, `cobertura-${i}`, p.periodo,
        [['Registros', p.n], ['Promedio', p.media ?? 'Sin datos']], periodos.length <= 30 || i === 0);
      chart.append(barra);
    });
    chart.append(
      this.svg('text', { x: 50, y: 147 }, periodos[0].periodo),
      this.svg('text', { x: 610, y: 147, 'text-anchor': 'end' }, periodos.at(-1).periodo),
    );
    return chart;
  }

  autonomousCompanion(a) {
    const vistas = {
      distribucion: ['Caja y valores extremos', 'box', 'La caja marca el 50 % central de los registros.'],
      comparacion: ['Distribución dentro de cada grupo', 'box', 'Las cajas usan la misma escala. Debajo de cada grupo aparece su número de registros.'],
      temporal: [`Promedio por ${this.etiquetaFrecuencia(a.grafico.frecuencia).toLowerCase()} y ${a.grafico.heatmap?.unidad || 'hora'}`, 'heat', 'Cada celda muestra la media de los registros del periodo indicado.'],
    };
    if (a.tipo === 'relacion') {
      return {
        titulo: `Mediana de ${a.secundaria} por rangos de ${a.variable}`,
        descripcion: 'Cada punto resume un rango. Se usan todos los pares completos.',
        grafico: this.chartRangeProfile(a),
      };
    }
    const [titulo, vista, descripcion] = vistas[a.tipo];
    if (this.subView === vista) {
      const principal = { distribucion: 'Histograma', comparacion: 'Media y mediana por grupo', temporal: 'Serie por fecha' };
      return { titulo: principal[a.tipo], grafico: this.renderChartFor(a, 'principal') };
    }
    if (a.tipo === 'temporal' && !a.grafico?.heatmap) {
      return {
        titulo: 'Registros por periodo',
        descripcion: 'La altura muestra cuántos registros respaldan cada punto. En ámbar se marcan los periodos sin datos.',
        grafico: this.chartTemporalCoverage(a),
      };
    }
    return { titulo, descripcion, grafico: this.renderChartFor(a, vista) };
  }

  renderChartFor(a, subView = 'principal') {
    if (a.tipo === 'distribucion') {
      return subView === 'box' ? this.chartBoxplotSingle(a) : this.chartHistogram(a);
    }
    if (a.tipo === 'relacion') return this.chartRelacion(a);
    const prevSub = this.subView;
    this.subView = subView;
    const el = a.tipo === 'comparacion' ? this.chartComparacion(a) : this.chartTemporal(a);
    this.subView = prevSub;
    return el;
  }

  render() {
    const s = this.session;
    if (!s) return;
    this.callbacks.onState?.(s);
    this.host.replaceChildren();
    this.host.classList.add('phase1-host', 'f3-host', 'f3-clean-host', 'f4-host');

    const control = this.isControlMode();
    const tasks = this.buildAnalysisTasks();
    const nextHandler = this.callbacks.onConclusion || this.callbacks.onNext;
    if (!control && s.nivel >= 4) {
      this.host.classList.remove('f4-nivel-autonomo');
      const vista = this.buildN4Prescribir(s, nextHandler);
      vista.prepend(window.sigadTarea(4, s));
      this.host.append(vista);
      return;
    }
    const dirigido = !control && s.nivel === 3;
    const puedeAvanzar = s.completada || (control && s.evidencias.length > 0);
    const a = s.analisis_actual;
    const autonomo = (control || s.nivel === 1) && !s.completada;
    this.host.classList.toggle('f4-nivel-autonomo', autonomo);

    this.host.classList.add('f1-spotlight-on');

    /* 1. CABECERA SUPERIOR EN 1 LÍNEA (IDÉNTICA A F1–F3) */
    const header = this.node('div', null, 'f1-header');
    const brand = this.node('span', 'SiGAD', 'f1-brand');
    const strip = this.node('nav', null, 'f1-phase-strip');
    strip.setAttribute('aria-label', 'Fases del ciclo PPDAC');
    ['Problema', 'Plan', 'Datos', 'Análisis', 'Conclusión'].forEach((label, i) => {
      const sp = this.node('span');
      sp.append(this.node('b', String(i + 1)), document.createTextNode(label));
      if (i === 3) sp.setAttribute('aria-current', 'step');
      strip.append(sp);
    });
    const stepGuide = this.node('nav', null, 'f1-step-guide');
    stepGuide.setAttribute('aria-label', 'Pasos de esta fase');
    stepGuide.hidden = false;
    const pasosF4 = dirigido
      ? [[2, 'Compara el gráfico'], ['assist', 'Elige hallazgo'], [3, 'Confirma']]
      : autonomo
        ? [[1, 'Explora el gráfico'], [2, 'Guarda tu hallazgo'], [3, 'Confirma evidencias']]
        : [[1, 'Elige método'], [2, 'Explora y guarda hallazgo'], [3, 'Confirma evidencias']];
    pasosF4.forEach(([n, txt], idx) => {
      if (idx > 0) stepGuide.append(this.node('span', '→', 'f1-step-arrow'));
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.gotoStep = String(n);
      b.append(this.node('b', String(idx + 1)), document.createTextNode(' ' + txt));
      b.addEventListener('click', () => { this.focusStep = n; this.syncVisualFocus(); });
      stepGuide.append(b);
    });
    header.append(brand, strip, window.sigadTarea(4, s, control), stepGuide);

    /* 2. WORKBENCH UNIFICADO: 2 COLUMNAS EN N1 (GRÁFICO GIGANTE) + RAIL COLAPSABLE EN N2–N4 / FEEDBACK / COMPLETADA */
    const hasAssist = Boolean(
      s.completada
      || (!control && s.nivel > 1)
    );
    const showAssist = dirigido || (hasAssist && this.assistOpen && !autonomo);
    const bench = this.node('div', null, 'f3-clean-bench' + (showAssist ? ' has-assist' : ''));

    /* --- COLUMNA 1: GOAL + TAREAS DEL PLAN + MÉTODOS + VARIABLES --- */
    const col1 = this.node('aside', null, 'f3-col');
    col1.dataset.focusPanel = '1';
    col1.addEventListener('pointerdown', () => {
      this.focusStep = 1;
      this.interactedStep = Math.max(this.interactedStep, 1);
      this.syncVisualFocus();
    });
    const col1Scroll = this.node('div', null, 'f3-col-scroll');

    const planPanel = this.node('section', null, 'f4-task-panel');
    if (!autonomo && s.objetivo?.pregunta) {
      const gBox = this.node('div', null, 'f4-goal-mini');
      gBox.append(this.node('span', 'Tu pregunta inicial'), this.node('p', s.objetivo.pregunta));
      planPanel.append(gBox);
    }

    if (tasks.length) {
      const total = tasks.filter(task => this.isAnalysisTaskDone(task)).length;
      planPanel.append(this.node('p', `Tareas de análisis · ${total} de ${tasks.length} con evidencia`, 'f3-section-label'));
      const tList = this.node('div', null, 'f3-plan-list');
      tasks.forEach((task, idx) => {
        const done = this.isAnalysisTaskDone(task);
        const isActive = this.stageMode !== 'tablero' && this.matchesTask(a, task)
          && (a.tipo !== 'temporal' || !a.grafico?.heatmap || task.subView === this.subView);
        const [action, detail] = this.taskInstruction(task);
        const clases = 'f3-plan-step' + (done ? ' is-done' : ' is-todo') + (isActive ? ' is-active' : '');
        const cardBtn = dirigido ? this.node('div', null, clases)
          : this.button('', () => this.focusAnalysisTask(task, idx), clases);
        if (!dirigido) cardBtn.title = done ? 'Hallazgo guardado' : 'Clic para cargar este gráfico';
        const hd = this.node('div', null, 'f3-plan-step-head');
        hd.append(this.node('span', `${idx + 1}. ${action}`), done ? this.node('span', '✓', 'f3-check-tag') : this.node('span', dirigido ? (isActive ? 'Actual' : '') : 'Ir →', 'f3-go-tag'));
        cardBtn.append(hd, this.node('span', detail, 'f3-plan-step-vars'));
        tList.append(cardBtn);
      });
      planPanel.append(tList);
    } else if (!dirigido) {
      planPanel.append(this.node('p', 'Elige las variables de tu pregunta y un método compatible. Identifica un patrón y una cifra que lo respalde.'));
    }
    if (!dirigido && !s.completada) planPanel.append(this.node('p', s.evidencias.length
      ? 'Puedes añadir más hallazgos o revisar los que ya guardaste.'
      : 'Registra un patrón que ayude a responder tu pregunta.'));
    if (!autonomo) col1Scroll.append(planPanel);
    if (dirigido) {
      col1.append(col1Scroll);
      bench.append(col1);
      this.buildN3Dirigir(s, bench);
      this.host.append(header, bench, this.bottomBar(s, {dirigido, nextHandler, puedeAvanzar}));
      if (this.focusStep !== 2 && this.focusStep !== 3) this.focusStep = 'assist';
      this.syncVisualFocus();
      return;
    }

    col1Scroll.append(this.node('p', 'Explorar otro método', 'f3-section-label'));
    const metodos = [
      ['temporal', 'Evolución temporal', 'Fecha + num'],
      ['distribucion', 'Distribución', '1 numérica'],
      ['comparacion', 'Comparación', '1 cat + 1 num'],
      ['relacion', 'Relación (r / ρ)', '2 numéricas'],
    ];
    const mList = this.node('div', null, 'f3-var-list');
    metodos.forEach(([id, lbl, req]) => {
      const info = s.compatibilidad[id];
      const b = this.button('', () => {
        this.activeTaskIdx = null;
        this.syncDefaultVars(id);
        this.runAnalysis(id, this.var1, this.var2);
      }, 'f3-var-item');
      b.disabled = this.busy || !info?.disponible;
      b.setAttribute('aria-pressed', String(this.tipo === id));
      if (!info?.disponible) b.title = info?.motivo || 'No compatible';
      const meta = this.node('span', req, 'f3-var-meta');
      meta.prepend(this.node('i', null, 'f3-dot ' + (info?.disponible ? 'ok' : 'info')));
      b.append(this.node('span', lbl, 'f3-var-name'), meta);
      mList.append(b);
    });
    col1Scroll.append(mList);

    const selWrap = this.node('div', null, 'f4-select-group');
    const addSelect = (labelTxt, opciones, valorActual, onChange) => {
      const lab = this.node('label', labelTxt);
      const sel = document.createElement('select');
      sel.disabled = this.busy || !opciones.length;
      opciones.forEach(opt => {
        const o = document.createElement('option');
        o.value = opt;
        o.textContent = opt || 'Ninguna';
        o.selected = opt === valorActual;
        sel.append(o);
      });
      sel.onchange = () => onChange(sel.value);
      lab.append(sel);
      selWrap.append(lab);
    };
    if (this.tipo === 'distribucion' || this.tipo === 'temporal') {
      addSelect('Variable numérica', s.meta.numericas, this.var1, val =>
        this.runAnalysis(this.tipo, val, this.var2 === val ? '' : this.var2, this.subView));
      if ((autonomo || this.temporalInteractivo(a)) && this.tipo === 'temporal' && s.meta.numericas.length > 1) {
        addSelect('Segunda variable', ['', ...s.meta.numericas.filter(v => v !== this.var1)], this.var2,
          val => this.runAnalysis('temporal', this.var1, val, this.subView));
      }
    } else if (this.tipo === 'comparacion') {
      addSelect('Categoría (grupos)', s.meta.categoricas, this.var1, val => this.runAnalysis('comparacion', val, this.var2));
      addSelect('Medida numérica', s.meta.numericas, this.var2, val => this.runAnalysis('comparacion', this.var1, val));
    } else if (this.tipo === 'relacion') {
      addSelect('Eje X', s.meta.numericas, this.var1, val => {
        const y = val === this.var2 ? s.meta.numericas.find(v => v !== val) : this.var2;
        this.runAnalysis('relacion', val, y);
      });
      addSelect('Eje Y', s.meta.numericas.filter(v => v !== this.var1), this.var2, val => this.runAnalysis('relacion', this.var1, val));
    }
    col1Scroll.append(selWrap);
    col1.append(col1Scroll);

    /* --- COLUMNA 2: VISUAL ANALYTICS PROTAGONISTA --- */
    const col2 = this.node('section', null, 'f3-col');
    if (!autonomo) {
      col2.dataset.focusPanel = '2';
      col2.addEventListener('pointerdown', () => {
        this.focusStep = 2;
        this.interactedStep = Math.max(this.interactedStep, 2);
        this.syncVisualFocus();
      });
    }
    const labHead = this.node('div', null, 'f3-lab-head');
    if (autonomo && s.objetivo?.pregunta) {
      const pregunta = this.node('div', null, 'f4-goal-mini f4-goal-autonomo');
      pregunta.append(this.node('span', 'Pregunta inicial'), this.node('p', s.objetivo.pregunta));
      labHead.append(pregunta);
    }
    const labTop = this.node('div', null, 'f3-lab-top');
    const title = this.node('h2', null, 'f3-lab-title');
    title.append(
      this.node('span', autonomo ? '1' : '2', 'f1-step-dot'),
      document.createTextNode(this.stageMode === 'tablero' ? `Tablero de evidencias (${s.evidencias.length})` : (a ? a.titulo : 'Selecciona un análisis')),
      this.node('span', 'Explora aquí', 'f1-focus-pill'),
    );
    if (!autonomo && a && this.stageMode !== 'tablero') title.append(this.node('span', a.tipo.toUpperCase(), 'f3-var-tag'));
    labTop.append(title);

    const rightSubs = this.node('div', null, 'f3-lab-top');
    if (this.temporalInteractivo(a) && this.stageMode !== 'tablero') {
      const label = this.node('label', 'Escala temporal', 'f4-frecuencia');
      const selector = this.node('select');
      selector.disabled = this.busy;
      ['anual', 'mensual', 'diaria'].forEach(frecuencia => {
        const opcion = this.node('option', this.etiquetaFrecuencia(frecuencia));
        opcion.value = frecuencia;
        opcion.selected = a.grafico.frecuencia === frecuencia;
        selector.append(opcion);
      });
      selector.onchange = () => this.runAnalysis('temporal', a.variable, a.secundaria || '', this.subView, selector.value);
      label.append(selector);
      rightSubs.append(label);
      if (!a.rango_fechas && a.grafico.frecuencia !== 'anual' && a.grafico.anios_disponibles?.length) {
        const periodo = this.node('label', 'Año', 'f4-frecuencia');
        const anios = this.node('select');
        anios.disabled = this.busy;
        const todos = this.node('option', 'Todos los años');
        todos.value = '';
        anios.append(todos);
        a.grafico.anios_disponibles.forEach(anio => {
          const opcion = this.node('option', String(anio));
          opcion.value = String(anio);
          anios.append(opcion);
        });
        anios.value = a.grafico.anio == null ? '' : String(a.grafico.anio);
        anios.onchange = () => this.runAnalysis('temporal', a.variable, a.secundaria || '', this.subView,
          a.grafico.frecuencia, anios.value === '' ? null : Number(anios.value), null, null);
        periodo.append(anios);
        rightSubs.append(periodo);

        const mesLabel = this.node('label', 'Mes', 'f4-frecuencia');
        const meses = this.node('select');
        meses.disabled = this.busy;
        const todosMeses = this.node('option', 'Todos los meses');
        todosMeses.value = '';
        meses.append(todosMeses);
        const nombres = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
          'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
        nombres.forEach((nombre, i) => {
          const opcion = this.node('option', nombre);
          opcion.value = String(i + 1);
          opcion.disabled = a.grafico.meses_disponibles?.includes(i + 1) === false;
          meses.append(opcion);
        });
        meses.value = String(a.grafico.mes ?? '');
        meses.onchange = () => this.runAnalysis('temporal', a.variable, a.secundaria || '', this.subView,
          a.grafico.frecuencia, a.grafico.anio ?? null, null, Number(meses.value) || null);
        mesLabel.append(meses);
        rightSubs.append(mesLabel);
      }
    }
    if (s.evidencias.length) {
      const modeToggle = this.node('div', null, 'f3-segmented');
      [['explorar', 'Explorar'], ['tablero', (control ? 'Evidencias' : 'Mis hallazgos') + ' (' + s.evidencias.length + ')']].forEach(([mId, mLbl]) => {
        const mb = this.button(mLbl, () => {
          this.stageMode = mId;
          this.guiaN2 = mId === 'explorar' ? '' : s.evidencias[0]?.id;
          this.render();
        });
        mb.setAttribute('aria-pressed', String(this.stageMode === mId));
        modeToggle.append(mb);
      });
      rightSubs.append(modeToggle);
    }
    if (this.stageMode !== 'tablero' && a && (a.tipo === 'distribucion' || a.tipo === 'comparacion' || (a.tipo === 'temporal' && a.grafico?.heatmap))) {
      const subs = this.node('div', null, 'f3-subtabs');
      const labels = a.tipo === 'distribucion'
        ? [['principal', 'Histograma'], ['box', 'Boxplot + extremos']]
        : a.tipo === 'comparacion'
          ? [['principal', 'Barras (media/mediana)'], ['box', 'Boxplots por grupo']]
          : [['principal', 'Serie temporal'], ['heat', 'Mapa de calor']];
      labels.forEach(([id, lbl]) => {
        const b = this.button(lbl, () => {
          this.recordarNota();
          this.marcaActiva = null;
          this.subView = id;
          this.notaEvidencia = this.notasPorGrafico.get(this.claveGrafico()) || '';
          this.render();
        });
        b.setAttribute('aria-pressed', String(this.subView === id));
        subs.append(b);
      });
      rightSubs.append(subs);
    }
    if ((autonomo || (!control && s.nivel === 2 && !s.completada)) && this.stageMode !== 'tablero' && tasks.some(t => t.tipo === 'relacion') && s.compatibilidad.temporal?.disponible) {
      const objetivo = tasks.find(t => t.tipo === 'relacion');
      const vistas = this.node('div', null, 'f3-segmented');
      [['relacion', 'Asociación'], ['temporal', 'Evolución de ambas']].forEach(([tipo, texto]) => {
        const b = this.button(texto, () => this.runAnalysis(tipo, objetivo.var1, objetivo.var2));
        b.setAttribute('aria-pressed', String(a?.tipo === tipo
          && a.variable === objetivo.var1 && a.secundaria === objetivo.var2));
        vistas.append(b);
      });
      rightSubs.prepend(vistas);
    }
    labTop.append(rightSubs);
    labHead.append(labTop);
    if (autonomo && this.stageMode !== 'tablero') {
      const controles = this.node('details', null, 'f4-controles-n1 f4-menu-compacto');
      controles.open = this.controlesAbiertos || !a;
      controles.append(this.node('summary', 'Método y variables'), col1Scroll);
      controles.ontoggle = () => { this.controlesAbiertos = controles.open; };
      rightSubs.append(controles);
    }
    if ((autonomo || (!control && s.nivel === 2 && !s.completada)) && this.stageMode !== 'tablero') {
      const filtros = this.node('div', null, 'f4-filtros-exploracion');
      if (autonomo && this.tipo === 'relacion') {
        selWrap.classList.add('f4-ejes-visibles');
        filtros.append(selWrap);
      }
      if (a && s.meta.limites_fechas) {
        const fechas = this.node('details', null, 'f4-menu-compacto');
        fechas.open = this.fechasAbiertas;
        fechas.ontoggle = () => { this.fechasAbiertas = fechas.open; };
        fechas.append(this.node('summary', a.rango_fechas ? 'Fechas filtradas' : 'Filtrar fechas'), this.controlesFechas(a));
        filtros.append(fechas);
      }
      if (filtros.childElementCount) rightSubs.append(filtros);
    }

    if (!autonomo && a && this.stageMode !== 'tablero') {
      const kpiBar = this.node('div', null, 'f3-kpi-bar');
      kpiBar.append(this.renderKPIs(a));
      const cta = this.node('div', null, 'f3-kpi-cta');
      if (control) cta.append(this.button('Fijar evidencia', () => this.pinEvidence(), 'f3-btn-teal'));
      else if (!s.completada) cta.append(this.button('Anotar hallazgo', () => this.enfocarHallazgo(), 'f3-btn-teal'));
      kpiBar.append(cta);
      labHead.append(kpiBar);
    }
    col2.append(labHead);

    const stage = this.node('div', null, 'f3-stage');
    if (autonomo) stage.append(planPanel);
    if (!control && s.resultado && !s.completada) {
      const aviso = this.node('p', 'La revisión quedó pendiente. Mejora un hallazgo y guarda los cambios antes de volver a revisar.', 'f1-note');
      aviso.setAttribute('role', 'status');
      stage.append(aviso);
    }
    if (this.notice) stage.append(this.node('p', this.notice, 'f3-banner ok'));
    if (this.error) stage.append(this.node('p', this.error, 'f3-banner err'));

    if (this.stageMode === 'tablero' && s.evidencias.length) {
      const board = this.node('div', null, 'f4-board-grid');
      s.evidencias.forEach(ev => {
        const card = this.node('article', null, 'f3-chart-card f4-board-card');
        const cTop = this.node('div', null, 'f4-ev-item-head');
        cTop.append(
          this.node('strong', `${ev.id} · ${ev.titulo}`),
          this.node('span', ev.nota ? 'Hallazgo guardado' : 'Evidencia', 'f3-check-tag')
        );
        card.append(cTop, this.renderKPIs(ev), this.renderChartFor(ev, ev.subvista || (ev.grafico?.heatmap ? 'heat' : 'principal')));
        if (ev.comparacion_periodos?.periodos) card.append(this.compararPeriodos(ev, ev.comparacion_periodos.periodos));
        if (!s.completada) card.append(this.editorHallazgo(ev));
        else if (ev.nota) card.append(this.node('p', ev.nota));
        board.append(card);
      });
      stage.append(board);
    } else if (a) {
      const chartCard = this.node('div', null, 'f3-chart-card' + (autonomo ? ' f4-grafico-principal' : ''));
      if (!control && s.nivel >= 3) {
        const cue = this.buildVisualCueN34(a);
        if (cue) chartCard.append(cue);
      }
      if (this.puedeInspeccionar(a) && a.tipo !== 'relacion' && !(s.nivel === 2 && showAssist)) chartCard.append(this.guiaGrafico(a, this.subView));
      if (a.tipo === 'distribucion') {
        chartCard.append(this.subView === 'box' ? this.chartBoxplotSingle(a) : this.chartHistogram(a));
      } else if (a.tipo === 'comparacion') {
        chartCard.append(this.chartComparacion(a));
      } else if (a.tipo === 'relacion') {
        chartCard.append(this.chartRelacion(a));
      } else {
        chartCard.append(this.chartTemporal(a));
      }
      const area = autonomo ? this.node('div', null, 'f4-area-n1') : stage;
      const columnaGrafico = autonomo ? this.node('div', null, 'f4-columna-grafico') : stage;
      const columnaDetalle = autonomo ? this.node('aside', null, 'f4-columna-detalle') : stage;
      if (autonomo) {
        columnaGrafico.dataset.focusPanel = '1';
        columnaGrafico.addEventListener('pointerdown', () => {
          this.focusStep = 1;
          this.interactedStep = Math.max(this.interactedStep, 1);
          this.syncVisualFocus();
        });
        columnaDetalle.dataset.focusPanel = '2';
        columnaDetalle.addEventListener('pointerdown', () => {
          this.focusStep = 2;
          this.interactedStep = Math.max(this.interactedStep, 2);
          this.syncVisualFocus();
        });
        const detHead = this.node('div', null, 'f4-n1-step-head');
        detHead.append(
          this.node('span', '2', 'f1-step-dot'),
          this.node('strong', 'Registra tu hallazgo'),
          this.node('span', 'Escribe aquí', 'f1-focus-pill'),
        );
        columnaDetalle.append(detHead);
      }
      columnaGrafico.append(chartCard);
      if (autonomo || (!control && s.nivel === 2 && !s.completada)) {
        if (autonomo) {
          const cifras = this.renderKPIs(a);
          cifras.classList.add('f4-cifras-n1');
          chartCard.append(cifras);
        }
        const companion = this.autonomousCompanion(a);
        if (companion?.grafico) {
          const panel = this.node('details', null, 'f3-chart-card f4-chart-companion');
          panel.open = this.vistaComplementariaAbierta;
          panel.ontoggle = () => { this.vistaComplementariaAbierta = panel.open; };
          const vista = a.tipo === 'relacion' ? 'perfil'
            : a.tipo === 'temporal' && !a.grafico.heatmap ? 'cobertura'
            : this.subView !== 'principal' ? 'principal' : a.tipo === 'temporal' ? 'heat' : 'box';
          panel.append(this.node('summary', companion.titulo));
          if (autonomo) panel.append(this.guiaGrafico(a, vista));
          panel.append(companion.grafico);
          columnaGrafico.append(panel);
        }
      }
      if (autonomo) {
        if (a.tipo !== 'temporal' || this.marcaActiva) columnaDetalle.append(this.detalleExploracion(a));
        if (this.temporalInteractivo(a)) columnaDetalle.append(this.compararPeriodos(a));
        area.append(columnaGrafico, columnaDetalle);
        stage.append(area);
      }
      if (!control && s.nivel >= 2 && !s.completada) {
        if (this.marcaActiva) stage.insertBefore(this.detalleExploracion(a), chartCard);
        if (this.temporalInteractivo(a)) stage.append(this.compararPeriodos(a));
        const lectura = this.node('div', null, 'f4-diag-card');
        lectura.append(this.node('strong', 'Qué buscar en este gráfico'), this.node('p', this.readingPrompt(a)));
        if (s.nivel !== 2 || !showAssist) stage.append(lectura);
      }

      if (!s.completada) {
        columnaDetalle.append(this.editorHallazgo());
        const alertas = [a, a.serie_secundaria].filter(Boolean).flatMap(serie =>
          (serie.diagnosticos || []).filter(d => d.estado === 'alerta').map(d => [serie.variable, d]));
        if (alertas.length) {
          const panel = this.node('details', null, 'f4-diag-card');
          panel.append(this.node('summary', 'Alertas para interpretar (' + alertas.length + ')'));
          alertas.forEach(([variable, d]) => panel.append(this.node('strong', variable + ' · ' + d.titulo), this.node('p', d.detalle)));
          columnaDetalle.append(panel);
        }
      }
    }
    if (s.evidencias.length && this.stageMode !== 'tablero') {
      const lista = this.node('section', null, 'f4-diag-card');
      lista.append(this.node('strong', 'Mis hallazgos'));
      s.evidencias.forEach(ev => lista.append(this.node('p', ev.id + ' · ' + ev.nota)));
      if (!s.completada) lista.append(this.button('Ver o editar hallazgos', () => { this.stageMode = 'tablero'; this.render(); }, 'f3-btn-sm'));
      stage.append(lista);
    }
    col2.append(stage);

    /* --- COLUMNA 3 (COLAPSABLE): SOLO EN N2–N4, FEEDBACK O COMPLETADA --- */
    const col3 = this.node('aside', null, 'f3-col f3-assist-col');
    col3.dataset.focusPanel = 'assist';
    col3.addEventListener('pointerdown', () => { this.focusStep = 'assist'; this.syncVisualFocus(); });
    col3.hidden = !showAssist;
    if (showAssist) {
      const aHead = this.node('div', null, 'f1-assist-head');
      const tituloRail = s.completada
        ? 'Evidencia confirmada'
        : s.nivel === 2
          ? 'Orientación analítica'
          : s.nivel === 3
            ? 'Dirección activa (F4)'
            : s.nivel >= 4
              ? 'Ruta recomendada'
              : 'Resultado de revisión';
      aHead.append(
        this.node('strong', tituloRail),
        this.button('×', () => { this.assistOpen = false; this.render(); }, 'f3-btn-ghost f3-btn-sm'),
      );
      col3.append(aHead);

      const railBody = this.node('div', null, 'f3-col-scroll');

      if (!control && s.nivel > 1 && !s.completada) {
        if (s.nivel === 2) {
          railBody.append(this.buildN2Orientacion(tasks));
        }
      }

      if (puedeAvanzar && nextHandler) {
        const next = this.node('div', null, 'f4-next-banner');
        next.append(
          this.node('p', '✓ Evidencia analítica lista. Continúa a redactar tu conclusión final en Fase 5.'),
          this.button('Continuar a Conclusión (F5) →', () => nextHandler(s.sesion), 'f3-btn-primary'),
        );
        railBody.append(next);
      }

      col3.append(railBody);
    }

    if (!autonomo) bench.append(col1);
    bench.append(col2, col3);

    this.host.append(header, bench, this.bottomBar(s, {control, hasAssist, showAssist, autonomo, puedeAvanzar, nextHandler}));
    this.actualizarRevision();
    this.syncVisualFocus();
  }

  buildVisualCueN34(a) {
    if (!a) return null;
    const c = a.cifras || {};
    const chips = [];
    let msg = '';
    if (a.tipo === 'temporal') {
      const pts = a.grafico?.puntos || [];
      if (pts.length) {
        const maxP = pts.reduce((p, q) => ((q.media ?? -Infinity) > (p.media ?? -Infinity) ? q : p));
        const minP = pts.reduce((p, q) => ((q.media ?? Infinity) < (p.media ?? Infinity) ? q : p));
        chips.push(`Pico máx.: ${maxP.periodo} (${Number(maxP.media).toFixed(1)})`);
        chips.push(`Mín.: ${minP.periodo} (${Number(minP.media).toFixed(1)})`);
      }
      if (c.media != null) chips.push(`Media global: ${Number(c.media).toFixed(1)}`);
      msg = 'Puntos clave: contrasta el pico máximo y el mínimo en la curva con las cifras que citarás en tu hallazgo.';
    } else if (a.tipo === 'distribucion') {
      if (c.media != null) chips.push(`Media: ${Number(c.media).toFixed(1)}`);
      if (c.mediana != null) chips.push(`Mediana: ${Number(c.mediana).toFixed(1)}`);
      if (c.iqr != null) chips.push(`IQR: ${Number(c.iqr).toFixed(1)}`);
      msg = 'Zona clave: observa dónde se concentra la mayoría de registros y si la media se separa de la mediana por extremos.';
    } else if (a.tipo === 'comparacion') {
      const grps = a.grafico?.grupos || [];
      if (grps.length >= 2) {
        const hi = grps.reduce((p, q) => ((q.media ?? -Infinity) > (p.media ?? -Infinity) ? q : p));
        const lo = grps.reduce((p, q) => ((q.media ?? Infinity) < (p.media ?? Infinity) ? q : p));
        chips.push(`Mayor: ${hi.categoria} (${Number(hi.media).toFixed(1)})`);
        chips.push(`Menor: ${lo.categoria} (${Number(lo.media).toFixed(1)})`);
      }
      msg = 'Zonas clave: compara las barras extremas y revisa el tamaño de grupo (n) antes de describir diferencias.';
    } else if (a.tipo === 'relacion') {
      if (c.pearson != null) chips.push(`Pearson r = ${Number(c.pearson).toFixed(2)}`);
      if (c.spearman != null) chips.push(`Spearman ρ = ${Number(c.spearman).toFixed(2)}`);
      msg = 'Zona clave: mira la dirección de la nube de puntos y si r y ρ coinciden (recuerda: asociación ≠ causalidad).';
    }
    if (!chips.length) return null;
    const box = this.node('div', null, 'sigad-chart-cue');
    const row = this.node('div', null, 'sigad-chart-cue-chips');
    row.append(this.node('span', `Guía visual N${this.session.nivel}`, 'sigad-cue-badge'));
    chips.forEach(ch => row.append(this.node('span', ch, 'sigad-cue-chip')));
    box.append(row, this.node('p', msg));
    return box;
  }

  syncVisualFocus() {
    if (!this.host) return;
    const s = this.session;
    const control = this.isControlMode();
    const panels = this.host.querySelectorAll('[data-focus-panel]');
    this.host.classList.add('f1-spotlight-on');
    const hasPanel1 = Boolean(this.host.querySelector('[data-focus-panel="1"]'));
    const railVisible = !this.host.querySelector('[data-focus-panel="assist"]')?.hidden;
    let active = s?.completada ? 3 : this.focusStep;
    if (!hasPanel1 && active === 1) active = 2;
    const activeKey = String(active);
    let preKey = null, postKey = null, pulsePost = false;
    if (active === 1) {
      postKey = '2';
      pulsePost = this.interactedStep >= 1 || Boolean(this.marcaActiva);
    } else if (active === 2) {
      preKey = hasPanel1 ? '1' : null;
      postKey = '3';
      pulsePost = Boolean((s?.evidencias?.length || 0) > 0);
    } else if (active === 3) {
      preKey = '2';
      postKey = railVisible ? 'assist' : null;
    } else if (active === 'assist') {
      const esDirigidoN3 = !control && s?.nivel === 3 && !s?.completada;
      preKey = esDirigidoN3 ? '2' : (hasPanel1 ? '1' : '2');
      postKey = esDirigidoN3 ? '3' : '2';
      pulsePost = !esDirigidoN3;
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

  bottomBar(s, {control, hasAssist, showAssist, autonomo, puedeAvanzar, nextHandler, dirigido = false}) {
    /* 3. BARRA INFERIOR FIJA: EVIDENCIAS FIJADAS (CON ×) + ACCIONES PRINCIPALES */
    const bottomBar = this.node('section', null, 'f1-panel f3-bottom-bar');
    bottomBar.dataset.focusPanel = '3';
    bottomBar.addEventListener('pointerdown', () => { this.focusStep = 3; this.syncVisualFocus(); });
    const draftSide = this.node('div', null, 'f3-bottom-draft');
    const draftMeta = this.node('div', null, 'f3-draft-meta');
    draftMeta.append(
      this.node('span', '3', 'f1-step-dot'),
      this.node('span', s.completada ? `✓ Evidencia v${s.analysis_version}` : `Dataset v${s.dataset_version}`, 'f3-version-pill' + (s.completada ? ' is-done' : '')),
      this.node('span', s.completada ? 'Continúa aquí' : 'Confirma aquí', 'f1-focus-pill'),
    );
    if (control) draftMeta.append(this.node('span', 'Modo Control', 'f3-version-pill'));

    const chipsWrap = this.node('div', null, 'f3-draft-chips');
    if (s.evidencias.length) {
      s.evidencias.forEach(ev => {
        const chip = this.node('span', null, 'f3-draft-chip');
        const lblSub = ev.subvista === 'heat' ? ' · Mapa de calor' : ev.subvista === 'box' ? ' · Boxplot' : '';
        const par = ev.comparacion_periodos;
        const comparacion = par?.periodos?.length > 2 ? ` · ${par.periodos.length} periodos` : par ? ` · ${par.primero} → ${par.segundo}` : '';
        chip.append(this.node('span', ev.id + ' · ' + ev.titulo + lblSub + comparacion));
        if (!s.completada && !dirigido) {
          const rm = this.button('×', () => this.removeEvidence(ev.id), 'f3-draft-rm');
          rm.title = 'Quitar esta evidencia';
          chip.append(rm);
        }
        chipsWrap.append(chip);
      });
    } else {
      chipsWrap.append(this.node('span', control || dirigido ? 'Sin evidencias.' : 'Guarda tu primera observación junto al gráfico.', 'f1-note'));
    }
    draftSide.append(draftMeta, chipsWrap);

    const actions = this.node('div', null, 'f1-bar-actions');
    if (this.callbacks.onBack && !s.completada) {
      actions.append(this.button('← Datos', () => this.callbacks.onBack(), 'f3-btn-ghost f3-btn-sm'));
    }
    if (hasAssist && !showAssist && !autonomo) {
      actions.append(this.button('Ver guía', () => { this.assistOpen = true; this.render(); }, 'f3-btn-ghost f3-btn-sm'));
    }
    if (dirigido && !s.completada) {
      const helpBtn = this.button('Ver análisis resuelto', () => this.requestHelp('ayuda'), 'f2v3-btn');
      helpBtn.dataset.helpButton = '1';
      actions.append(helpBtn);
    } else if (!s.completada && !control && s.nivel < 4) {
      const helpBtn = this.button(s.nivel > 1 ? 'Más ayuda' : 'Ayuda', () => this.requestHelp('ayuda'), 'f2v3-btn');
      helpBtn.dataset.helpButton = '1';
      actions.append(helpBtn);
    }
    if (puedeAvanzar && nextHandler) {
      actions.append(this.button('Continuar a Conclusión (F5) →', () => nextHandler(s.sesion), 'f2v3-btn primary'));
    } else if (!s.completada && !control && !dirigido) {
      const btnConf = this.button(this.busy ? 'Verificando…' : 'Revisar mi análisis', () => this.evaluateAnalysis(), 'f2v3-btn primary f4-confirmar');
      btnConf.disabled = this.busy || !s.evidencias.length || this.hayBorradores();
      actions.append(btnConf);
    }

    bottomBar.append(draftSide, actions);
    return bottomBar;
  }
};
