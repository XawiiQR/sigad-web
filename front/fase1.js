/* Fase Problema: selección visual; el backend controla niveles, BKT y cierre. */
window.SigadPhase1 = class {
  constructor(host, api, callbacks) {
    this.host = host; this.api = api; this.callbacks = callbacks;
    this.variable = ''; this.vista = ''; this.secundaria = null;
    this.busy = false; this.chartRequest = 0; this.viewSelections = {}; this.chosenVars = []; this.chartPage = 0;
    this.assistOpen = false;
    this.focusStep = 1;
    this.interactedStep = 0;
    this.clock = null;
  }
  $(selector) { return this.host.querySelector(selector); }
  async request(path, body) {
    return this.api(`/api/fase1/${path}`, {
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers: { 'Content-Type': 'application/json', ...(this.token ? { 'X-SiGAD-Session': this.token } : {}) },
    });
  }
  async mount() {
    this.perfil = (await this.callbacks.perfilInicial) || await this.request('perfil');
    if (!this.host.isConnected) return;
    const numericas = this.perfil.variables.filter(v => Object.values(v.vistas).some(x => x.disponible));
    if (!numericas.length) throw new Error('El dataset no tiene variables suficientes para las vistas de esta fase.');
    this.variable = numericas.find(v => v.columna === 'PM2.5')?.columna || numericas[0].columna;
    const variable = this.perfil.variables.find(v => v.columna === this.variable);
    this.vista = variable.vistas.evolucion?.disponible ? 'evolucion' : Object.keys(variable.vistas).find(k => variable.vistas[k].disponible);
    this.secundaria = variable.vistas[this.vista]?.pares?.[0] || null;
    this.token = sessionStorage.getItem('sigad_fase1_sesion');
    if (this.token) {
      try {
        this.session = await this.request('estado');
        this.variable = this.session.contexto.variable;
        this.vista = this.session.contexto.vista;
        this.secundaria = this.session.contexto.secundaria;
      } catch (error) {
        // Solo crear otra sesión si la anterior dejó de existir.
        if (error.status !== 404) throw error;
        this.token = null;
      }
    }
    if (!this.token) {
      const result = await this.request('sesion', this.context());
      this.token = result.sesion; this.session = result;
      sessionStorage.setItem('sigad_fase1_sesion', this.token);
    }
    this.chosenVars = [...this.selectedVariables()];
    this.host.classList.add('phase1-host', 'f1-clean-host');
    this.host.innerHTML = `
      <header class="f1-header">
        <h2>SiGAD</h2>
        <nav class="f1-phase-strip" aria-label="Fases del ciclo PPDAC">
          <span aria-current="step"><b>1</b> Problema</span><span><b>2</b> Plan</span><span><b>3</b> Datos</span><span><b>4</b> Análisis</span><span><b>5</b> Conclusión</span>
        </nav>
        <p class="f1-task-cue" role="status"></p>
        <nav class="f1-step-guide" data-step-guide hidden aria-label="Pasos de esta fase">
          <button type="button" data-goto-step="1"><b>1</b> Elige variables</button>
          <span class="f1-step-arrow" aria-hidden="true">→</span>
          <button type="button" data-goto-step="2"><b>2</b> Observa el gráfico</button>
          <span class="f1-step-arrow" aria-hidden="true">→</span>
          <button type="button" data-goto-step="3"><b>3</b> Escribe tu pregunta</button>
        </nav>
      </header>
      <div class="f1-layout f1-problem-layout">
        <aside class="f1-panel f1-variables" data-focus-panel="1" aria-labelledby="f1-variables-title">
          <div class="f1-panel-head">
            <h3 id="f1-variables-title"><span class="f1-step-dot" data-step-dot="1">1</span> Variables</h3>
            <span class="f1-focus-pill" data-focus-pill="1">Empieza aquí</span>
            <span class="f1-note" data-dataset-summary></span>
          </div>
          <div data-vars></div>
          <section class="f1-context" aria-live="polite"><span>Qué significa</span><h4 data-name></h4><p data-description></p><p data-uso hidden></p></section>
          <details class="f1-quality-details"><summary>Disponibilidad y cobertura</summary><div data-quality></div></details>
        </aside>
        <section class="f1-panel f1-exploration" data-focus-panel="2" aria-labelledby="f1-exploration-title">
          <div class="f1-exp-top">
            <span class="f1-step-dot" data-step-dot="2">2</span>
            <h3 id="f1-exploration-title" data-chart-title tabindex="-1">Gráfico</h3>
            <span class="f1-focus-pill" data-focus-pill="2">Observa aquí</span>
            <div class="f1-views" data-views></div>
          </div>
          <label class="f1-second" hidden>Segunda variable <select data-second></select></label>
          <div class="f1-chart-stage">
            <div class="f1-chart-wrap"><div class="f1-chart-panels" data-chart-panels hidden></div><svg data-chart role="img"></svg><div class="f1-tooltip" role="tooltip" hidden></div></div>
            <aside class="f1-series-legend f1-legend-right" data-series-legend aria-label="Leyenda de series"></aside>
          </div>
          <p class="f1-note" data-chart-note></p>
        </section>
        <aside class="f1-panel f1-assist-rail" data-focus-panel="assist" data-assist-rail hidden aria-label="Guía y evaluación">
          <div class="f1-assist-head">
            <strong data-assist-title>Guía</strong>
            <span class="f1-focus-pill" data-focus-pill="assist">Mira aquí</span>
            <button type="button" class="f3-btn-ghost f3-btn-sm" data-assist-close title="Ocultar panel">×</button>
          </div>
          <div class="f1-question-results">
            <div data-feedback aria-live="polite"></div>
            <div class="f1-actions" data-complete hidden><button type="button" data-continue>Continuar a Plan (Fase 2) →</button><button type="button" data-new>Otra pregunta</button><button type="button" data-verify>Verificar sin ayuda</button></div>
            <section class="f1-help" hidden aria-live="polite"><h4 data-help-title></h4><p data-help></p><ol data-help-tasks></ol><p data-example></p></section>
            <section class="f1-advanced" data-advanced hidden aria-live="polite"></section>
          </div>
        </aside>
      </div>
      <section class="f1-panel f1-question f1-question-bar" data-focus-panel="3" aria-labelledby="f1-question-title">
        <form class="f1-form f1-form-horizontal">
          <div class="f1-form-field">
            <label id="f1-question-title" class="f1-q-label"><span class="f1-step-dot" data-step-dot="3">3</span> Pregunta de investigación <span class="f1-focus-pill" data-focus-pill="3">Escribe y evalúa aquí</span></label>
            <textarea name="pregunta" rows="1" aria-labelledby="f1-question-title" aria-describedby="f1-question-hint" required maxlength="4000" placeholder="Ej. ¿Cómo varían PM2.5 y PM10 entre 2013 y 2017? (qué quieres ver, variables y periodo)"></textarea>
            <span id="f1-question-hint" hidden>Incluye qué quieres conocer, las variables y el periodo o grupo.</span>
          </div>
          <div class="f1-actions f1-bar-actions">
            <button type="submit">Evaluar pregunta</button>
            <button type="button" data-help-button>Ayuda</button>
            <button type="button" data-assist-open hidden>Ver guía</button>
          </div>
        </form>
        <p data-error role="alert"></p>
      </section>`;
    this.renderVariables(); this.renderQuality(); this.renderSession();
    this.$('.f1-form').addEventListener('submit', e => { e.preventDefault(); this.evaluate(); });
    this.host.addEventListener('input', e => {
      if (e.target.matches('textarea') && !this.busy) {
        this.startClock();
        this.setFocusStep(3);
      }
    });
    this.$('.f1-form textarea').addEventListener('focus', () => this.setFocusStep(3));
    this.host.querySelectorAll('[data-focus-panel]').forEach(panel => {
      panel.addEventListener('pointerdown', () => {
        const key = panel.dataset.focusPanel;
        this.setFocusStep(key === 'assist' ? 'assist' : Number(key));
      });
    });
    this.host.querySelectorAll('[data-goto-step]').forEach(btn => {
      btn.addEventListener('click', () => {
        const paso = Number(btn.dataset.gotoStep);
        this.setFocusStep(paso);
        if (paso === 3) this.$('.f1-form textarea')?.focus();
      });
    });
    this.$('[data-help-button]').addEventListener('click', () => { this.assistOpen = true; this.setFocusStep('assist'); this.action('ayuda'); });
    this.$('[data-assist-close]').addEventListener('click', () => { this.assistOpen = false; this.setFocusStep(3); this.syncAssistRail(); });
    this.$('[data-assist-open]').addEventListener('click', () => { this.assistOpen = true; this.setFocusStep('assist'); this.syncAssistRail(); });
    this.$('[data-new]').addEventListener('click', () => this.action('nueva'));
    this.$('[data-verify]').addEventListener('click', () => this.action('nueva', { verificacion: true }));
    this.$('[data-continue]').addEventListener('click', () => {
      if (this.session.completada) this.callbacks.onFinish(this.session.objetivo);
    });
    this.$('[data-second]').addEventListener('change', e => this.select(this.variable, this.vista, e.target.value));
    this.resize = new ResizeObserver(() => { if (this.chart) this.drawChart(); });
    this.resize.observe(this.$('[data-chart]'));
    await this.loadChart();
    this.startClock();
    await this.ensureAdvanced();
  }
  stopClock() { clearTimeout(this.clock); this.clock = null; }
  startClock(delay = 30000) {
    this.stopClock();
    if (!this.host.isConnected || this.session.completada || this.session.motor.nivel >= 4) return;
    this.clockDeadline = performance.now() + delay;
    if (document.getElementById('contexto')?.open) {
      this.pendingDelay = delay;
      return;
    }
    this.clock = setTimeout(async () => {
      this.clock = null;
      if (!this.host.isConnected) return;
      if (!(await this.action('timeout'))) this.startClock();
    }, delay);
  }
  selectedVariables() {
    const c = this.session?.contexto;
    if (c?.variables) return c.variables;
    if (this.vista === 'relaciones') return [this.variable,this.secundaria].filter(Boolean);
    if (this.vista === 'comparacion') return this.secundaria ? [this.secundaria] : [];
    return [this.variable];
  }
  context() { return { variable: this.variable, vista: this.vista, secundaria: this.secundaria }; }
  compatible(col, vista, categoria=this.variable) {
    const v=this.perfil.variables.find(v=>v.columna === col);
    if (!v) return false;
    if (vista === 'comparacion') return (this.perfil.variables.find(v=>v.columna === categoria)?.vistas.comparacion?.pares || []).includes(col);
    if (vista === 'relaciones') return v.numerica && v.vistas.relaciones?.disponible;
    return Boolean(v.vistas[vista]?.disponible);
  }
  async switchView(vista) {
    // Conservar siempre las variables seleccionadas por el usuario al cambiar de gráfico.
    const actuales = this.selectedVariables();
    if (actuales.length && this.vista !== 'frecuencias') {
      this.chosenVars = [...actuales];
    }
    const available = this.perfil.variables.filter(v => v.vistas[vista]?.disponible);
    if (!available.length) return;
    const basePool = this.chosenVars.length ? this.chosenVars : actuales;
    let variable;
    if (vista === 'comparacion' || vista === 'frecuencias') {
      variable = available.some(v => v.columna === this.variable)
        ? this.variable
        : (basePool.find(c => available.some(v => v.columna === c)) || available[0].columna);
    } else {
      variable = basePool.find(c => available.some(v => v.columna === c))
        || (available.some(v => v.columna === this.variable) ? this.variable : available[0].columna);
    }
    let columns = basePool.filter(c => this.compatible(c, vista, variable));
    if (!columns.length) {
      columns = vista === 'comparacion'
        ? [available.find(v => v.columna === variable).vistas.comparacion.pares[0]]
        : [variable];
    }
    if (vista === 'relaciones' && columns.length === 1) {
      const other = this.perfil.variables.find(v => v.columna !== columns[0] && this.compatible(v.columna, vista));
      if (other) columns.push(other.columna);
    }
    await this.select(vista === 'comparacion' ? variable : columns[0] || variable, vista, null, columns);
    this.interactedStep = Math.max(this.interactedStep, 2);
    this.setFocusStep(2);
  }
  async toggleVariable(col) {
    if (this.busy) return;
    const v = this.perfil.variables.find(v => v.columna === col);
    if (this.vista === 'comparacion' && v.rol === 'categoria') {
      const pool = this.chosenVars.length ? this.chosenVars : this.selectedVariables();
      const columns = pool.filter(c => this.compatible(c, 'comparacion', col));
      await this.select(col, 'comparacion', null, columns); this.describe(v);
      this.interactedStep = Math.max(this.interactedStep, 1);
      this.setFocusStep(1); return;
    }
    if (!this.compatible(col, this.vista)) { this.describe(v); return; }
    const columns = [...this.selectedVariables()], i = columns.indexOf(col);
    if (i >= 0) columns.splice(i, 1); else columns.push(col);
    if (this.vista !== 'frecuencias') this.chosenVars = [...columns];
    await this.select(this.vista === 'comparacion' ? this.variable : columns[0] || this.variable, this.vista, null, columns);
    this.describe(v);
    this.interactedStep = Math.max(this.interactedStep, 1);
    this.setFocusStep(1);
  }
  setFocusStep(step) {
    this.focusStep = step;
    this.syncVisualFocus();
  }
  syncVisualFocus() {
    const guideBar = this.$('[data-step-guide]');
    const panels = this.host.querySelectorAll('[data-focus-panel]');
    this.host.classList.add('f1-spotlight-on');
    if (guideBar) guideBar.hidden = false;
    const s = this.session;
    const railVisible = !this.$('[data-assist-rail]')?.hidden;
    let active = this.focusStep;
    if (s?.completada && railVisible) active = 'assist';
    const activeKey = String(active);

    // Balance Pre (paso previo) · Actual (foco) · Post (siguiente paso)
    let preKey = null;
    let postKey = null;
    let pulsePost = false;

    if (active === 1) {
      preKey = null;
      postKey = '2';
      pulsePost = this.interactedStep >= 1;
    } else if (active === 2) {
      preKey = '1';
      postKey = '3';
      pulsePost = this.interactedStep >= 2;
    } else if (active === 3) {
      preKey = '2';
      postKey = railVisible ? 'assist' : null;
      pulsePost = false;
    } else if (active === 'assist') {
      if (s?.completada) {
        preKey = '3';
        postKey = null;
      } else if (s?.motor?.nivel === 3) {
        const opcionesN3 = s.preguntas_exploradas ?? [];
        const textoActual = (this.$('.f1-form [name=pregunta]')?.value || '').trim();
        if (!opcionesN3.length) {
          preKey = '2';
          postKey = '1';
          pulsePost = true;
        } else {
          preKey = '2';
          postKey = '3';
          pulsePost = Boolean(textoActual && opcionesN3.some(op => op.pregunta.trim() === textoActual));
        }
      } else if (s?.motor?.nivel === 2) {
        const activasN2 = (s?.plan_lightva?.subtareas || []).filter(st => !st.motivo_invalidacion);
        const n2Terminada = activasN2.length > 0 && activasN2.every(st => st.estado === 'completada');
        preKey = '2';
        postKey = '3';
        pulsePost = n2Terminada;
      } else {
        preKey = '2';
        postKey = '3';
      }
    }

    panels.forEach(p => {
      const key = p.dataset.focusPanel;
      const isTarget = key === activeKey;
      const isPre = key === preKey;
      const isPost = key === postKey;
      p.classList.toggle('is-focal-target', isTarget);
      p.classList.toggle('is-focal-pre', isPre);
      p.classList.toggle('is-focal-post', isPost);
      p.classList.toggle('is-next-nudge', isPost && pulsePost);
      p.classList.toggle('is-focal-dimmed', !isTarget && !isPre && !isPost);
    });
    this.host.querySelectorAll('[data-goto-step]').forEach(btn => {
      const k = String(btn.dataset.gotoStep);
      btn.classList.toggle('is-active', activeKey === k);
      btn.classList.toggle('is-pre', preKey === k);
      btn.classList.toggle('is-post', postKey === k);
      btn.classList.toggle('is-next-nudge', postKey === k && pulsePost);
    });
    // Color-coding pista N2/N3 <-> variables en el panel izquierdo (Ozcelik et al., 2009)
    const hintVars = new Set();
    if (s?.motor?.nivel === 2 && !s?.completada && s?.plan_lightva?.subtareas) {
      const activas = s.plan_lightva.subtareas.filter(st => !st.motivo_invalidacion);
      const resueltas = new Set(activas.filter(st => st.estado === 'completada').map(st => st.id));
      const actual = activas.find(st => !resueltas.has(st.id) && st.dependencias.every(id => resueltas.has(id)));
      (actual?.variables || []).forEach(v => hintVars.add(v));
    } else if (s?.motor?.nivel === 3 && !s?.completada) {
      const textoActual = (this.$('.f1-form [name=pregunta]')?.value || '').trim();
      const elegida = (s.preguntas_exploradas ?? []).find(op => op.pregunta.trim() === textoActual);
      (elegida?.variables || []).forEach(v => hintVars.add(v));
    }
    this.host.querySelectorAll('[data-variable]').forEach(btn => {
      btn.classList.toggle('is-hint-var', hintVars.has(btn.dataset.variable));
    });
  }
  textNode(tag, text, className) {
    const node = document.createElement(tag); node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  renderVariables() {
    const host = this.$('[data-vars]'); host.replaceChildren();
    const grupos = [...new Set(this.perfil.variables.map(v => v.grupo))];
    const tiempo = grupos.indexOf('Tiempo e identificadores');
    if (tiempo !== -1) grupos.push(grupos.splice(tiempo, 1)[0]);
    grupos.forEach(grupo => {
      const section = document.createElement('section'); section.className = 'f1-var-group';
      section.append(this.textNode('h4', grupo));
      const wrap = document.createElement('div'); wrap.className = 'f1-var-list';
      this.perfil.variables.filter(v => v.grupo === grupo).forEach(v => {
        const b = this.textNode('button', v.columna); b.type = 'button'; b.dataset.variable = v.columna;
        b.setAttribute('aria-pressed', String(this.selectedVariables().includes(v.columna) || (this.vista === 'comparacion' && v.columna === this.variable)));
        const ficha = diccionarioContexto.get(v.columna);
        b.title = [ficha?.nombre || v.nombre, ficha?.significado || v.descripcion, ficha?.uso].filter(Boolean).join(' · ');
        b.addEventListener('mouseenter', () => this.describe(v));
        b.addEventListener('focus', () => this.describe(v));
        b.addEventListener('click', () => {
          this.describe(v);
          if (!this.session.completada) this.toggleVariable(v.columna);
        }); wrap.append(b);
      }); section.append(wrap); host.append(section);
    });
    this.describe(this.perfil.variables.find(v => v.columna === this.variable));
  }
  describe(v) {
    const ficha = diccionarioContexto.get(v.columna);
    this.$('[data-name]').textContent = `${v.columna} · ${ficha?.nombre || v.nombre}`;
    this.$('[data-description]').textContent = ficha?.significado || v.descripcion;
    const uso = this.$('[data-uso]');
    uso.hidden = !ficha?.uso;
    uso.textContent = ficha?.uso ? '¿Para qué sirve? ' + ficha.uso : '';
  }
  renderQuality() {
    const p = this.perfil, host = this.$('[data-quality]'); host.replaceChildren();
    host.append(this.textNode('p', `${p.filas.toLocaleString('es-PE')} registros`));
    if (p.espacial) host.append(this.textNode('p', p.espacial.nota));
    const temporal = p.temporal;
    const inicio = temporal.inicio?.slice(0, 4), fin = temporal.fin?.slice(0, 4);
    const periodo = inicio && fin ? (inicio === fin ? inicio : `${inicio}–${fin}`) : '';
    const tipo = p.variables.some(v => v.grupo === 'Contaminación') ? 'Registros de calidad del aire' : 'Registros del dataset';
    this.$('[data-dataset-summary]').textContent = periodo ? `${tipo} · ${periodo}` : tipo;
    host.append(this.textNode('p', temporal.inicio ? `${temporal.inicio.slice(0, 10)} → ${temporal.fin.slice(0, 10)}` : 'Sin fechas válidas.'));
    host.append(this.textNode('p', `Fechas inválidas: ${temporal.fechas_invalidas}; fechas repetidas: ${temporal.fechas_duplicadas}.`));
    host.append(this.textNode('p', `Intervalo más frecuente: ${temporal.intervalo_segundos == null ? 'no disponible' : temporal.intervalo_segundos / 3600 + ' horas'}. Intervalos diferentes: ${temporal.intervalos_irregulares}.`));
    p.variables.filter(v => v.numerica).forEach(v => {
      const row = document.createElement('div'); row.className = 'f1-missing';
      row.append(this.textNode('span', `${v.columna}: ${v.faltantes_porcentaje}% faltante`));
      const track = document.createElement('div'); track.className = 'f1-track';
      const fill = document.createElement('div'); fill.style.width = `${v.faltantes_porcentaje}%`;
      track.append(fill); row.append(track); host.append(row);
    });
  }
  renderSession() {
    if (!this.host.isConnected) return;
    const s = this.session, v = this.perfil.variables.find(v => v.columna === this.variable);
    const names = { evolucion: 'Evolución', ciclicidad: 'Cíclicos', distribucion: 'Distribución', variabilidad: 'Variabilidad', relaciones: 'Relaciones', frecuencias: 'Frecuencias', comparacion: 'Comparar' };
    const views = this.$('[data-views]'); views.replaceChildren();
    Object.entries(names).forEach(([key, name]) => {
      const b = this.textNode('button', name); b.type = 'button'; b.dataset.view = key;
      b.disabled = !this.perfil.variables.some(col=>col.vistas[key]?.disponible) || s.completada;
      b.title = v.vistas[key]?.motivo || 'Selecciona una variable compatible.';
      b.setAttribute('aria-pressed', String(key === this.vista));
      b.addEventListener('click', () => this.switchView(key)); views.append(b);
    });
    this.$('.f1-second').hidden = true;
    const select = this.$('[data-second]'); select.replaceChildren();
    (v.vistas[this.vista]?.pares || []).forEach(c => { const o = this.textNode('option', c); o.value = c; select.append(o); });
    select.value = this.secundaria || '';
    this.host.querySelectorAll('[data-variable]').forEach(b => b.setAttribute('aria-pressed', String(this.selectedVariables().includes(b.dataset.variable) || (this.vista === 'comparacion' && b.dataset.variable === this.variable))));
    const esControl = window.SIGAD_CONFIG?.modo === 'control';
    window.sigadTarea(1, s, esControl, this.$('.f1-task-cue'));
    this.$('.f1-help').hidden = esControl || s.completada || s.motor.nivel !== 2 || Boolean(s.plan_lightva);
    this.$('[data-help-title]').textContent = `Nivel ${s.motor.nivel} · ${s.motor.nombre_nivel}`;
    const tareas = s.guidance.tareas ?? [];
    this.$('[data-help]').textContent = tareas.length ? '' : s.guidance.mensaje;
    this.$('[data-help-tasks]').replaceChildren(...tareas.map(tarea => this.textNode('li', tarea)));
    this.$('[data-example]').textContent = s.guidance.ejemplo ? `Ejemplo: ${s.guidance.ejemplo}` : '';
    this.$('[data-complete]').hidden = !s.completada;
    const prescrita = s.objetivo?.origen === 'prescrita';
    this.$('[data-new]').hidden = prescrita;
    this.$('[data-verify]').hidden = prescrita;
    this.$('.f1-form button[type=submit]').disabled = s.completada;
    this.$('.f1-form').hidden = s.completada || (!s.lightva && s.motor.nivel >= 3);
    const helpButton = this.$('[data-help-button]');
    helpButton.hidden = esControl || s.completada || s.motor.nivel >= 4;
    helpButton.textContent = s.lightva && s.motor.nivel > 1 ? 'Más ayuda' : 'Ayuda';
    if (!s.lightva) this.renderAdvanced();
    else if (s.motor.nivel >= 3) this.renderGuidedQuestions();
    else this.renderLightVA();
    if (prescrita || s.resultado) this.renderFeedback(s.resultado);
    const hasAssistContent = Boolean(
      s.completada
      || s.resultado
      || (!esControl && s.motor.nivel >= 2)
    );
    if (hasAssistContent && this._lastAssistKey !== `${s.motor.nivel}|${s.completada}|${Boolean(s.resultado)}|${s.revision}`) {
      this._lastAssistKey = `${s.motor.nivel}|${s.completada}|${Boolean(s.resultado)}|${s.revision}`;
      if (s.completada || s.resultado || s.motor.nivel >= 2) {
        this.assistOpen = true;
        this.focusStep = 'assist';
      }
    }
    this.syncAssistRail(hasAssistContent);
    this.syncVisualFocus();
    this.callbacks.onState(s);
  }
  syncAssistRail(hasContent = null) {
    const s = this.session;
    const rail = this.$('[data-assist-rail]');
    const layout = this.$('.f1-problem-layout');
    const openBtn = this.$('[data-assist-open]');
    if (!rail || !layout) return;
    const esControl = window.SIGAD_CONFIG?.modo === 'control';
    const available = hasContent !== null ? hasContent : Boolean(
      s?.completada || s?.resultado || (!esControl && s?.motor?.nivel >= 2)
    );
    const show = available && this.assistOpen;
    rail.hidden = !show;
    layout.classList.toggle('has-assist', show);
    if (openBtn) openBtn.hidden = !available || show;
    const titleEl = this.$('[data-assist-title]');
    if (titleEl && s) {
      if (s.completada) {
        titleEl.textContent = s.objetivo?.origen === 'prescrita' ? 'Pregunta propuesta' : 'Pregunta aprobada';
      } else if (s.motor.nivel === 2) {
        titleEl.textContent = 'Sigue estos pasos';
      } else if (s.motor.nivel === 3) {
        titleEl.textContent = 'Elige una pregunta para evaluar';
      } else if (s.motor.nivel >= 4) {
        titleEl.textContent = 'Pregunta propuesta';
      } else {
        titleEl.textContent = 'Revisa tu pregunta';
      }
    }
    if (this.chart) requestAnimationFrame(() => this.drawChart());
  }
  renderGuidedQuestions() {
    const host = this.$('[data-advanced]'), s = this.session;
    host.replaceChildren();
    host.hidden = s.completada || s.motor.nivel !== 3;
    if (host.hidden) return;
    const opciones = s.preguntas_exploradas ?? [];
    const input = this.$('.f1-form [name=pregunta]');
    if (!opciones.length) {
      host.append(this.textNode('p', 'Haz clic en una o más variables a la izquierda para generar preguntas comparables.', 'f1-n3-guide'));
      return;
    }
    const yaElegida = opciones.some(op => input.value.trim() === op.pregunta.trim());
    host.append(this.textNode(
      'p',
      yaElegida
        ? '✓ Pregunta copiada abajo. Ahora pulsa «Evaluar pregunta».'
        : '1. Elige una alternativa aquí  →  2. Evalúala abajo.',
      'f1-n2-progress' + (yaElegida ? ' is-done' : '')
    ));
    const grid = document.createElement('div');
    grid.className = 'f1-option-grid f1-option-list f1-n3-grid';
    opciones.forEach((opcion, idx) => {
      const selected = input.value.trim() === opcion.pregunta.trim();
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'f1-option f1-option-card f1-n3-card' + (selected ? ' is-selected' : '');
      const top = document.createElement('div');
      top.className = 'f1-n3-card-head';
      top.append(
        this.textNode('span', `Opción ${idx + 1}`, 'f1-n3-tag'),
        this.textNode('span', selected ? '✓ Elegida' : 'Usar →', 'f1-n3-cta')
      );
      card.append(top, this.textNode('span', opcion.pregunta, 'f1-option-text'));
      if (opcion.variables?.length) {
        card.append(this.textNode('small', `Variables: ${opcion.variables.join(', ')}`, 'f1-option-meta f1-n2-vars'));
      }
      card.addEventListener('click', () => {
        grid.querySelectorAll('.f1-n3-card').forEach(el => {
          el.classList.remove('is-selected');
          const cta = el.querySelector('.f1-n3-cta');
          if (cta) cta.textContent = 'Usar →';
        });
        card.classList.add('is-selected');
        const cta = card.querySelector('.f1-n3-cta');
        if (cta) cta.textContent = '✓ Elegida';
        const prog = host.querySelector('.f1-n2-progress');
        if (prog) {
          prog.textContent = '✓ Pregunta copiada abajo. Ahora pulsa «Evaluar pregunta».';
          prog.classList.add('is-done');
        }
        input.value = opcion.pregunta;
        // Mantener foco ACTUAL en las opciones para comparar tranquilo; POST (abajo) pulsa suave
        this.setFocusStep('assist');
        this.startClock();
        // Vinculación visual (Brushing & Linking): sincronizar gráfico a la vista y variables de la pregunta elegida
        if (opcion.vista && opcion.variables?.length) {
          const sameView = this.vista === opcion.vista;
          const curVars = this.selectedVariables();
          const sameVars = curVars.length === opcion.variables.length
            && opcion.variables.every(v => curVars.includes(v));
          if (!sameView || !sameVars) {
            const principal = opcion.variables[0];
            const sec = opcion.variables[1] || null;
            this.select(principal, opcion.vista, sec, opcion.variables).then(() => {
              this.setFocusStep('assist');
            });
          } else if (this.chart) {
            this.drawChart();
          }
        }
      });
      grid.append(card);
    });
    host.append(grid);
  }
  renderLightVA() {
    const host = this.$('[data-advanced]'), s = this.session;
    host.replaceChildren();
    host.hidden = s.motor.nivel < 2 || s.completada;
    if (host.hidden) return;
    const plan = s.plan_lightva;
    if (!plan) {
      const fallo = this.revisionAyudaFallida === s.revision;
      if (fallo) {
        host.append(this.textNode('p', 'No se pudo cargar la guía. Reintenta o edita tu pregunta.'));
        const retry = this.textNode('button', 'Reintentar guía', 'f3-btn-ghost f3-btn-sm');
        retry.type = 'button';
        retry.dataset.requestHelp = '';
        retry.addEventListener('click', () => this.ensureAdvanced());
        host.append(retry);
      } else {
        host.append(this.textNode('p', 'Actualizando guía…', 'f1-note'));
      }
      return;
    }
    const activas = plan.subtareas.filter(step => !step.motivo_invalidacion);
    const completadas = activas.filter(step => step.estado === 'completada');
    const resueltas = new Set(completadas.map(step => step.id));
    const actual = activas.find(step => !resueltas.has(step.id) &&
      step.dependencias.every(id => resueltas.has(id)));
    const terminada = activas.length > 0 && completadas.length === activas.length;

    const list = document.createElement('div');
    list.className = 'f3-plan-list f1-n2-steps';
    const progreso = this.textNode(
      'p',
      terminada
        ? `✓ ${completadas.length} de ${activas.length} pasos revisados — ¡ya puedes escribir tu pregunta abajo!`
        : `Paso ${Math.min(completadas.length + 1, activas.length)} de ${activas.length} · Orientación`,
      'f1-n2-progress' + (terminada ? ' is-done' : '')
    );
    host.append(progreso);
    activas.forEach((step, idx) => {
      const done = resueltas.has(step.id);
      const isCur = actual && actual.id === step.id;
      const card = document.createElement('section');
      card.className = 'f3-plan-step f1-n2-step'
        + (done ? ' is-done' : '')
        + (isCur ? ' is-active' : '')
        + (!done && !isCur ? ' is-upcoming' : '');
      const head = document.createElement('div');
      head.className = 'f3-plan-step-head';
      head.append(
        this.textNode('span', `${idx + 1}. ${step.proposito}`),
        done ? this.textNode('span', '✓ Listo', 'f3-check-tag')
          : this.textNode('span', isCur ? 'Ahora' : 'Luego', 'f3-go-tag')
      );
      card.append(head);

      if (isCur) {
        card.append(this.textNode('p', step.intervencion, 'f1-note f1-n2-cue'));
        if (step.variables.length) {
          card.append(this.textNode('span', `Mira en el gráfico: ${step.variables.join(', ')}`, 'f3-plan-step-vars f1-n2-vars'));
        }
        const acciones = document.createElement('div');
        acciones.className = 'f1-actions f1-orientation-actions';
        acciones.style.marginTop = '6px';
        const listo = this.textNode('button', '✓ Ya lo revisé', 'f3-btn-primary f3-btn-sm f1-n2-confirm');
        listo.type = 'button';
        listo.addEventListener('click', async () => {
          await this.action('completar_subtarea', {
            subtarea: step.id,
            respuesta: `Revisado en gráfico (${step.variables.join(', ') || this.variable}).`,
          });
        });
        acciones.append(listo);
        card.append(acciones);
      } else if (step.variables.length) {
        card.append(this.textNode('span', step.variables.join(', '), 'f3-plan-step-vars'));
      }
      list.append(card);
    });
    host.append(list);

    if (terminada) {
      const escribir = this.textNode('button', 'Ir a escribir mi pregunta ↓', 'f3-btn-primary f3-btn-sm f1-n2-write');
      escribir.type = 'button';
      escribir.style.marginTop = '8px';
      escribir.dataset.writeQuestion = '';
      escribir.addEventListener('click', () => {
        this.setFocusStep(3);
        this.$('.f1-form [name=pregunta]').focus();
      });
      host.append(escribir);
    }
  }
  renderAdvanced() {
    const host = this.$('[data-advanced]'), s = this.session;
    host.replaceChildren();
    host.hidden = s.motor.nivel < 3;
    if (host.hidden) return;
    const advanced = s.avanzado;
    if (!advanced) {
      host.append(this.textNode('h4', s.motor.nivel === 3 ? 'Preparando cuatro preguntas posibles…' : 'Eligiendo una pregunta viable…'));
      host.append(this.textNode('p', 'Las recomendaciones se basan en la variable, el gráfico y la cobertura disponible.'));
      return;
    }
    if (advanced.modo === 'prescribir') {
      host.append(this.textNode('span', 'Nivel 4 · Prescribir', 'f1-advanced-label'));
      host.append(this.textNode('h4', 'Analizaremos esta pregunta'));
      host.append(this.textNode('p', advanced.opcion.pregunta, 'f1-prescribed-question'));
      host.append(this.textNode('p', advanced.explicacion));
      host.append(this.textNode('small', `Variables: ${advanced.opcion.variables.join(', ')}`));
      return;
    }
    host.append(this.textNode('span', 'Nivel 3 · Dirigir', 'f1-advanced-label'));
    host.append(this.textNode('h4', advanced.seleccion == null ? 'Escoge una pregunta para continuar' : 'Pregunta seleccionada'));
    if (advanced.seleccion != null) {
      const selected = advanced.opciones[advanced.seleccion];
      host.append(this.textNode('p', selected.pregunta, 'f1-prescribed-question'));
      return;
    }
    const grid = document.createElement('div'); grid.className = 'f1-option-grid';
    advanced.opciones.forEach((option, index) => {
      const card = document.createElement('article'); card.className = 'f1-option';
      card.append(this.textNode('h5', option.titulo));
      card.append(this.textNode('p', option.pregunta));
      card.append(this.textNode('small', option.motivo));
      const button = this.textNode('button', 'Elegir esta pregunta'); button.type = 'button';
      button.addEventListener('click', () => this.selectOption(index));
      card.append(button); grid.append(card);
    });
    host.append(grid);
  }
  async ensureAdvanced() {
    if (this.busy || this.session.completada || this.session.motor.nivel < 2) return;
    if (this.session.lightva) {
      if (this.session.motor.nivel !== 2 || this.session.plan_lightva) return;
      this.stopClock(); this.setBusy(true); this.$('[data-error]').textContent = '';
      const requestButton = this.$('[data-request-help]');
      if (requestButton) {
        const status = this.textNode('p', 'Preparando ayuda…');
        status.setAttribute('role', 'status');
        requestButton.replaceWith(status);
      }
      try {
        this.session = await this.request('apoyo', { revision: this.session.revision });
        this.revisionAyudaFallida = null;
        this.callbacks.onHistory(`Fase 1: plan de LightVA · ${this.session.motor.nombre_nivel}`);
      } catch (e) {
        if (e.status === 409) await this.handleError(e);
        else this.revisionAyudaFallida = this.session.revision;
      }
      finally {
        if (this.host.isConnected) { this.setBusy(false); this.renderSession(); this.startClock(); }
      }
      return;
    }
    if (this.session.motor.nivel === 2) {
      this.stopClock(); this.setBusy(true);
      try {
        this.session = await this.request('apoyo', { revision: this.session.revision });
      } catch (e) { await this.handleError(e); }
      finally {
        if (this.host.isConnected) { this.setBusy(false); this.renderSession(); }
        this.startClock();
      }
      return;
    }
    if (this.session.avanzado && (this.session.motor.nivel === 3 || this.session.avanzado.modo === 'prescribir')) return;
    this.stopClock(); this.setBusy(true); this.$('[data-error]').textContent = '';
    try {
      this.session = await this.request('apoyo-avanzado', { revision: this.session.revision });
      this.callbacks.onHistory(this.session.motor.nivel === 3 ? 'Fase 1: cuatro preguntas recomendadas' : 'Fase 1: pregunta prescrita');
    } catch (e) { await this.handleError(e); }
    finally {
      if (this.host.isConnected) { this.setBusy(false); this.renderSession(); }
      if (!this.session.completada && this.session.motor.nivel === 3) this.startClock();
    }
  }
  async selectOption(index) {
    if (this.busy) return;
    this.stopClock(); this.setBusy(true); this.$('[data-error]').textContent = '';
    try {
      this.session = await this.request('seleccionar-opcion', { indice: index, revision: this.session.revision });
      this.callbacks.onHistory('Fase 1: pregunta elegida con apoyo; BKT sin cambio');
    } catch (e) { await this.handleError(e); }
    finally { if (this.host.isConnected) { this.setBusy(false); this.renderSession(); } }
  }
  renderFeedback(result) {
    const host = this.$('[data-feedback]'); host.replaceChildren();
    if (this.session.objetivo?.origen === 'prescrita') {
      this.$('.f1-form [name=pregunta]').value = this.session.objetivo.pregunta;
      host.append(this.textNode('h4', 'Trabajaremos esta pregunta'),
                  this.textNode('p', this.session.objetivo.pregunta, 'f1-prescribed-question'));
      return;
    }
    host.append(this.textNode('h4', this.session.completada ? '¡Genial!' : 'Esta pregunta necesita otro enfoque'));
    if (this.session.completada) {
      host.append(this.textNode('p', `Entonces analizaremos: ${this.session.objetivo.pregunta}`, 'f1-prescribed-question'));
    } else {
      host.append(this.textNode('p', result.feedback));
      if (result.pregunta_sugerida) {
        host.append(this.textNode('p', result.pregunta_sugerida, 'f1-prescribed-question'));
        const useSuggestion = this.textNode('button', 'Usar y editar esta pregunta');
        useSuggestion.type = 'button';
        useSuggestion.addEventListener('click', () => {
          const input = this.$('.f1-form [name=pregunta]');
          input.value = result.pregunta_sugerida;
          input.focus();
          this.startClock();
        });
        host.append(useSuggestion);
      }
    }
  }
  setBusy(value) {
    this.busy = value;
    this.host.setAttribute('aria-busy', String(value));
    this.host.querySelectorAll('button, select').forEach(b => {
      if (value) { b.dataset.wasDisabled = String(b.disabled); b.disabled = true; }
      else { b.disabled = b.dataset.wasDisabled === 'true'; }
    });
  }
  async action(accion, extra = {}) {
    if (this.busy) return false;
    let success = false;
    this.setBusy(true); this.$('[data-error]').textContent = '';
    if (accion === 'ayuda') {
      const ayuda = this.$('[data-help-button]');
      ayuda.textContent = 'Preparando ayuda…';
    }
    try {
      this.session = await this.request('accion', { accion, revision: this.session.revision, incluir_apoyo: true, ...extra });
      if (accion === 'nueva') {
        this.$('.f1-form').reset();
        this.$('[data-feedback]').replaceChildren();
      }
      this.callbacks.onHistory(`Fase 1: ${accion}; nivel ${this.session.motor.nombre_nivel}`);
      if (['ayuda', 'timeout', 'nueva', 'contexto', 'completar_subtarea'].includes(accion)) this.startClock();
      success = true;
    } catch (e) { await this.handleError(e); }
    finally {
      if (this.host.isConnected) {
        this.setBusy(false);
        if (accion === 'ayuda') this.$('[data-help-button]').textContent = 'Ayuda';
        this.renderSession();
      }
    }
    if (success && (!this.session.lightva || this.session.motor.nivel === 2)) {
      await this.ensureAdvanced();
    }
    return success;
  }
  async select(variable, vista, secundaria, variables) {
    if (variables === undefined) variables = vista === 'comparacion' ? [secundaria].filter(Boolean) : vista === 'relaciones' ? [variable,secundaria].filter(Boolean) : [variable];
    if (await this.action('contexto', { variable, vista, secundaria, variables })) {
      this.variable = this.session.contexto.variable; this.vista = this.session.contexto.vista;
      this.secundaria = this.session.contexto.secundaria;
      this.describe(this.perfil.variables.find(v => v.columna === this.variable));
      this.renderSession(); await this.loadChart();
    }
  }
  async handleError(e) {
    if (e.status === 409) {
      try {
        this.session = await this.request('estado');
        this.variable = this.session.contexto.variable; this.vista = this.session.contexto.vista;
        this.secundaria = this.session.contexto.secundaria;
        await this.loadChart();
      } catch (_) { /* Conservar el mensaje y permitir reintentar. */ }
    }
    if (this.host.isConnected) this.$('[data-error]').textContent = e.message;
  }
  async evaluate() {
    if (this.busy) return;
    const form = this.$('.f1-form'), respuesta = Object.fromEntries(new FormData(form));
    // Reutilizar el id si se reintenta el mismo envío tras un error de red.
    const serialized = JSON.stringify(respuesta);
    if (this.pending?.serialized !== serialized || this.pending?.tarea !== this.session.tarea) {
      this.pending = { serialized, tarea: this.session.tarea, intento: crypto.randomUUID() };
    }
    this.stopClock(); this.setBusy(true); this.$('[data-error]').textContent = '';
    try {
      const variablesPrevias = this.session.contexto.variables;
      this.session = await this.request('evaluar', { ...respuesta, revision: this.session.revision, intento: this.pending.intento });
      const cambioContexto = this.variable !== this.session.contexto.variable ||
        this.vista !== this.session.contexto.vista || this.secundaria !== this.session.contexto.secundaria ||
        JSON.stringify(variablesPrevias) !== JSON.stringify(this.session.contexto.variables);
      this.variable = this.session.contexto.variable; this.vista = this.session.contexto.vista;
      this.secundaria = this.session.contexto.secundaria;
      this.pending = null;
      this.callbacks.onHistory(`Fase 1: ${this.session.completada ? 'pregunta justificada' : 'respuesta por mejorar'}; BKT actualizado por habilidad`);
      if (cambioContexto) await this.loadChart();
    } catch (e) { await this.handleError(e); }
    finally { if (this.host.isConnected) { this.setBusy(false); this.renderSession(); this.startClock(); } }
    if (!this.session.lightva || this.session.motor.nivel === 2) {
      await this.ensureAdvanced();
    }
  }
  async loadChart() {
    const id = ++this.chartRequest;
    try {
      const params = new URLSearchParams({ variable: this.variable, vista: this.vista });
      if (this.secundaria) params.set('secundaria', this.secundaria);
      {
        const variables = this.selectedVariables();
        if (!variables.length) params.append('variables','');
        else variables.forEach(col=>params.append('variables',col));
      }
      const chart = await this.request(`grafico?${params}`);
      if (id !== this.chartRequest || !this.host.isConnected) return;
      this.chartPage = 0; this.chart = chart; this.drawChart();
    } catch (e) { if (this.host.isConnected) this.$('[data-error]').textContent = e.message; }
  }
  drawPanels(chart) {
    const host=this.$('[data-chart-panels]'); host.replaceChildren();
    if (chart.paneles.length === 1) {
      // Con 1 solo panel (ej. 1 pareja en Relaciones), dibujarlo directo en el gráfico principal a pantalla completa.
      const p = chart.paneles[0];
      host.hidden = true;
      this.$('[data-chart]').removeAttribute('hidden');
      this.drawChart({ ...p, vista: chart.vista, nota: p.nota || chart.nota });
      return;
    }
    host.hidden=false;
    this.$('[data-chart]').setAttribute('hidden',''); this.$('[data-series-legend]').replaceChildren();
    const labels={ciclicidad:'Patrones cíclicos',distribucion:'Distribución',variabilidad:'Variabilidad',relaciones:'Relaciones por parejas',frecuencias:'Frecuencias',comparacion:'Comparar categorías'};
    this.$('[data-chart-title]').textContent=labels[chart.vista]; this.$('[data-chart-note]').textContent=chart.nota;
    if(!chart.paneles.length) {
      host.append(this.textNode('p',chart.vista === 'relaciones' ? 'Selecciona dos o más medidas para comparar sus relaciones.' : 'Selecciona variables compatibles para ver sus gráficos.','f1-note'));return;
    }
    const count=12, start=this.chartPage*count;
    const grid=document.createElement('div'); grid.className='f1-panel-grid';
    host.append(grid);
    chart.paneles.slice(start,start+count).forEach(p=>{
      const card=document.createElement('section'); card.className='f1-small-chart';
      const title=p.secundaria ? `${p.variable} · ${p.secundaria}` : p.variable;
      card.append(this.textNode('h4',title));
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('role','img');
      const legend=document.createElement('div');
      card.append(svg,this.textNode('p',p.nota,'f1-note'));grid.append(card);
      this.drawChart(p,svg,legend,true);
    });
    if(chart.paneles.length>count) {
      const pager=document.createElement('div');pager.className='f1-actions';
      const prev=this.textNode('button','Anteriores');prev.type='button';prev.disabled=this.chartPage===0;
      const next=this.textNode('button','Siguientes');next.type='button';next.disabled=start+count>=chart.paneles.length;
      prev.addEventListener('click',()=>{this.chartPage--;this.drawChart();});
      next.addEventListener('click',()=>{this.chartPage++;this.drawChart();});
      pager.append(prev,this.textNode('span',`${start+1}–${Math.min(start+count,chart.paneles.length)} de ${chart.paneles.length}`),next);host.append(pager);
    }
  }
  drawChart(chart=this.chart, node=this.$('[data-chart]'), legend=this.$('[data-series-legend]'), panel=false) {
    if (!this.host.isConnected || !chart) { this.resize?.disconnect(); return; }
    if (!panel && chart.paneles) { this.drawPanels(chart); return; }
    if (!panel) { this.$('[data-chart-panels]').hidden=true; node.removeAttribute('hidden'); }
    if (!window.d3) { this.$('[data-error]').textContent = 'No se pudo cargar la librería de gráficos. Comprueba tu conexión y recarga.'; return; }
    const bounds = node.getBoundingClientRect();
    const d3 = window.d3, svg = d3.select(node), w = Math.max(280, bounds.width), h = Math.max(panel ? 190 : 220, bounds.height);
    const margin = { left: 48, right: 12, top: 22, bottom: 34 };
    const x0 = margin.left, x1 = w-margin.right, y0 = h-margin.bottom, y1 = margin.top;
    svg.attr('viewBox', `0 0 ${w} ${h}`).selectAll('*').remove();
    const labels = { evolucion: 'Media mensual', ciclicidad: 'Media por mes y hora', distribucion: 'Distribución', variabilidad: 'Cajas por mes del año', relaciones: 'Dispersión', frecuencias: 'Frecuencias por categoría', comparacion: `Media de ${chart.secundaria} por categoría` };
    const title = chart.vista === 'relaciones' && chart.secundaria
      ? `${chart.variable} vs ${chart.secundaria} · Dispersión`
      : `${chart.vista === 'evolucion' ? (chart.variables || [chart.variable]).join(' · ') || 'Selecciona variables' : chart.variable} · ${labels[chart.vista]}`;
    if (!panel) { this.$('[data-chart-title]').textContent = title; this.$('[data-chart-note]').textContent = chart.nota; }
    node.setAttribute('aria-label', title); svg.append('title').text(title);
    legend.replaceChildren();
    if (!chart.puntos.length) {
      svg.append('text').attr('x',w/2).attr('y',h/2).attr('text-anchor','middle').text(panel ? 'Sin observaciones suficientes para esta pareja.' : 'Selecciona variables compatibles con esta vista.');
      return;
    }
    const puntos = chart.puntos;
    const mark = '#137c87';
    const padded = values => { const [a,b] = d3.extent(values); const p = (b-a || Math.abs(a) || 1)*.05; return [a-p,b+p]; };
    let x, y, xlabel, ylabel = chart.variable;
    const tooltip = this.$('.f1-tooltip'); tooltip.hidden = true;
    const show = (event, text) => {
      tooltip.textContent = text; tooltip.hidden = false;
      const bounds = event.currentTarget.getBoundingClientRect();
      const px = Number.isFinite(event.clientX) ? event.clientX : bounds.left + bounds.width / 2;
      const py = Number.isFinite(event.clientY) ? event.clientY : bounds.top;
      const box = tooltip.getBoundingClientRect(), pad = 10, offset = 14;
      let left = px + offset, top = py + offset;
      if (left + box.width > window.innerWidth - pad) left = px - box.width - offset;
      if (top + box.height > window.innerHeight - pad) top = py - box.height - offset;
      tooltip.style.left = `${Math.max(pad, Math.min(left, window.innerWidth - box.width - pad))}px`;
      tooltip.style.top = `${Math.max(pad, Math.min(top, window.innerHeight - box.height - pad))}px`;
    };
    const hide = () => { tooltip.hidden = true; };
    node.closest('.f1-panel').onscroll = hide;
    const tip = (selection, text) => selection.attr('tabindex',0)
      .on('pointerenter pointermove focus', (event,d) => show(event,text(d)))
      .on('pointerleave blur',hide).on('keydown',event=>{if(event.key === 'Escape') hide();});
    if (['frecuencias', 'comparacion'].includes(chart.vista)) {
      const counts = chart.vista === 'frecuencias';
      const value = d => counts ? d.n : d.valor;
      x = d3.scaleBand().domain(puntos.map(d => d.categoria)).range([x0,x1]).padding(.2);
      const values = puntos.map(value);
      y = d3.scaleLinear().domain([Math.min(0, d3.min(values)), Math.max(0, d3.max(values)) || 1]).nice().range([y0,y1]);
      tip(svg.selectAll('rect').data(puntos).join('rect').attr('x',d=>x(d.categoria))
        .attr('y',d=>y(Math.max(0,value(d)))).attr('width',x.bandwidth())
        .attr('height',d=>Math.abs(y(value(d))-y(0))).attr('fill',mark),
        d=>`${d.categoria}: ${counts ? d.n + ' registros' : d.valor.toFixed(2) + ' · ' + d.n + ' registros'}`);
      xlabel = chart.variable; ylabel = counts ? 'Registros' : `Media de ${chart.secundaria}`;
    } else if (chart.vista === 'evolucion') {
      const series = (chart.series || [{variable:chart.variable,puntos}]).map(s=>({...s,
        values:s.puntos.map(p=>({...p,date:new Date(p.fecha)}))}));
      const normalized = series.length > 1;
      if (normalized) series.forEach(serie=>{
        const valid=serie.values.filter(p=>p.valor!==null).map(p=>p.valor);
        const low=d3.min(valid), high=d3.max(valid);
        serie.values=serie.values.map(p=>({...p,original:p.valor,
          valor:p.valor===null?null:high===low?0:(p.valor-low)/(high-low)}));
      });
      const all = series.flatMap(s=>s.values);
      x = d3.scaleTime().domain(d3.extent(all,p=>p.date)).range([x0,x1]);
      y = d3.scaleLinear().domain(padded(all.filter(p=>p.valor!==null).map(p=>p.valor))).nice().range([y0,y1]);
      const colors = d3.scaleOrdinal(d3.schemeTableau10).domain(series.map(s=>s.variable));
      series.forEach((serie,i)=>{
        const color = colors(serie.variable);
        const line = d3.line().defined(p=>p.valor!==null).x(p=>x(p.date)).y(p=>y(p.valor));
        svg.append('path').datum(serie.values).attr('d',line).attr('fill','none').attr('stroke',color)
          .attr('stroke-width',2).attr('stroke-dasharray',i >= 10 ? '5,3' : null);
        tip(svg.append('g').selectAll('circle').data(serie.values.filter(p=>p.valor!==null)).join('circle')
          .attr('cx',p=>x(p.date)).attr('cy',p=>y(p.valor)).attr('r',3.5).attr('fill',color).attr('tabindex',0),
          p=>`${serie.variable} · ${p.fecha.slice(0,7)}: ${normalized ? p.original.toFixed(2)+' original · '+p.valor.toFixed(3)+' normalizado' : p.valor.toFixed(2)} · ${p.n} registros`);
        const item=this.textNode('span',serie.variable); const swatch=document.createElement('i');
        swatch.style.backgroundColor=color;item.prepend(swatch);legend.append(item);
      });
      xlabel = 'Fecha · medias mensuales'; ylabel = series.length > 1 ? 'Escala normalizada 0–1' : chart.variable;
    } else if (chart.vista === 'ciclicidad') {
      x = d3.scaleLinear().domain([-.5,23.5]).range([x0,x1]); y = d3.scaleLinear().domain([12.5,.5]).range([y0,y1]);
      const opacity = d3.scaleLinear().domain(d3.extent(puntos,d=>d.valor)).range([.15,1]);
      tip(svg.selectAll('rect').data(puntos).join('rect').attr('x',d=>x(d.hora-.5)).attr('y',d=>y(d.mes-.5)).attr('width',(x1-x0)/24-.5).attr('height',(y0-y1)/12-.5).attr('fill',mark).attr('opacity',d=>opacity(d.valor)),d=>`Mes ${d.mes}, ${d.hora}:00 · media ${d.valor.toFixed(2)} · ${d.n} registros`);
      xlabel = 'Hora · más intensidad = mayor media'; ylabel = 'Mes';
    } else if (chart.vista === 'distribucion') {
      x = d3.scaleLinear().domain([puntos[0].desde,puntos.at(-1).hasta]).range([x0,x1]);
      y = d3.scaleLinear().domain([0,d3.max(puntos,d=>d.n)*1.05]).nice().range([y0,y1]);
      tip(svg.selectAll('rect').data(puntos).join('rect').attr('x',d=>x(d.desde)+1).attr('y',d=>y(d.n)).attr('width',d=>Math.max(1,x(d.hasta)-x(d.desde)-2)).attr('height',d=>y0-y(d.n)).attr('fill',mark),d=>`${d.desde.toFixed(1)}–${d.hasta.toFixed(1)}: ${d.n} registros`);
      xlabel = chart.variable; ylabel = 'Registros';
    } else if (chart.vista === 'variabilidad') {
      x = d3.scaleLinear().domain([.4,12.6]).range([x0,x1]);
      y = d3.scaleLinear().domain(padded(puntos.flatMap(d=>[d.min,d.max]))).nice().range([y0,y1]);
      const bw = (x1-x0)/12*.55;
      const group = svg.selectAll('.box').data(puntos).join('g');
      group.append('line').attr('x1',d=>x(d.mes)).attr('x2',d=>x(d.mes)).attr('y1',d=>y(d.min)).attr('y2',d=>y(d.max)).attr('stroke',mark).attr('stroke-width',2);
      group.append('rect').attr('x',d=>x(d.mes)-bw/2).attr('y',d=>y(d.q3)).attr('width',bw).attr('height',d=>Math.max(1,y(d.q1)-y(d.q3))).attr('fill',mark).attr('opacity',.5);
      group.append('line').attr('x1',d=>x(d.mes)-bw/2).attr('x2',d=>x(d.mes)+bw/2).attr('y1',d=>y(d.mediana)).attr('y2',d=>y(d.mediana)).attr('stroke','currentColor').attr('stroke-width',2);
      tip(group,d=>`Mes ${d.mes} · mediana ${d.mediana.toFixed(2)} · ${d.n} registros · ${d.extremos} valores fuera de bigotes`);
      xlabel = 'Mes del año';
    } else {
      x = d3.scaleLinear().domain(padded(puntos.map(d=>d.x))).nice().range([x0,x1]);
      y = d3.scaleLinear().domain(padded(puntos.map(d=>d.y))).nice().range([y0,y1]);
      tip(svg.selectAll('circle').data(puntos).join('circle').attr('cx',d=>x(d.x)).attr('cy',d=>y(d.y)).attr('r',3).attr('fill',mark).attr('opacity',.4),d=>`${chart.secundaria}: ${d.x.toFixed(2)} · ${chart.variable}: ${d.y.toFixed(2)}`);
      xlabel = chart.secundaria;
    }
    const ticks = w<480?3:5;
    const axis = d3.axisBottom(x);
    if (x.bandwidth) {
      const step = Math.max(1, Math.ceil(puntos.length / ticks));
      axis.tickValues(puntos.filter((_,i)=>i % step === 0).map(d=>d.categoria))
        .tickFormat(d=>d.length > 14 ? d.slice(0,12) + '…' : d);
    } else axis.ticks(ticks);
    svg.append('g').attr('transform',`translate(0,${y0})`).call(axis);
    svg.append('g').attr('transform',`translate(${x0},0)`).call(d3.axisLeft(y).ticks(4));
    svg.append('text').attr('x',x0).attr('y',13).text(['evolucion','ciclicidad','distribucion','frecuencias','comparacion'].includes(chart.vista) ? ylabel : `${ylabel} · unidades del dataset`);
    svg.append('text').attr('x',(x0+x1)/2).attr('y',h-4).attr('text-anchor','middle').text(xlabel);

    // Anotaciones visuales en el gráfico (puntos y zonas clave) solo en guiado N3/N4 (Brushing & Linking)
    const esControl = window.SIGAD_CONFIG?.modo === 'control' || this.session?.modo_sesion === 'control';
    const nivelActual = this.session?.motor?.nivel ?? 1;
    if (!panel && !esControl && nivelActual >= 3) {
      this.drawGuidedAnnotations(svg, chart, { x, y, x0, x1, y0, y1, d3 });
    }
  }
  drawGuidedAnnotations(svg, chart, { x, y, x0, x1, y0, y1, d3 }) {
    const puntos = chart.puntos || [];
    if (!puntos.length) return;
    const g = svg.append('g').attr('class', 'f1-visual-cues').attr('pointer-events', 'none');
    const focal = '#ea580c';
    const preCol = '#0f766e';
    const badge = (cx, cy, texto, color = focal) => {
      const tx = Math.max(x0 + 48, Math.min(x1 - 54, cx));
      const ty = Math.max(y1 + 14, cy - 12);
      const pill = g.append('g');
      const t = pill.append('text')
        .attr('x', tx).attr('y', ty)
        .attr('text-anchor', 'middle')
        .attr('fill', '#ffffff')
        .attr('font-size', '11px')
        .attr('font-weight', '700')
        .text(texto);
      const bb = t.node().getBBox();
      pill.insert('rect', 'text')
        .attr('x', bb.x - 6).attr('y', bb.y - 2)
        .attr('width', bb.width + 12).attr('height', bb.height + 4)
        .attr('rx', 5).attr('fill', color).attr('opacity', 0.94);
    };

    if (chart.vista === 'evolucion') {
      const series = (chart.series || [{ variable: chart.variable, puntos }]).map(s => ({
        ...s, values: s.puntos.filter(p => p.valor !== null).map(p => ({ ...p, date: new Date(p.fecha) })),
      }));
      const s0 = series[0];
      if (!s0?.values?.length) return;
      const normalized = series.length > 1;
      const vals = s0.values;
      const valNum = p => {
        if (!normalized) return p.valor;
        const arr = vals.map(v => v.valor);
        const lo = d3.min(arr), hi = d3.max(arr);
        return hi === lo ? 0 : (p.valor - lo) / (hi - lo);
      };
      const maxP = vals.reduce((a, b) => (b.valor > a.valor ? b : a));
      const minP = vals.reduce((a, b) => (b.valor < a.valor ? b : a));
      const avg = d3.mean(vals, valNum);
      // Línea de referencia promedio
      g.append('line')
        .attr('x1', x0).attr('x2', x1).attr('y1', y(avg)).attr('y2', y(avg))
        .attr('stroke', focal).attr('stroke-width', 1.4).attr('stroke-dasharray', '5,4').attr('opacity', 0.75);
      // Pico máximo (naranja focal)
      const mx = x(maxP.date), my = y(valNum(maxP));
      g.append('circle').attr('cx', mx).attr('cy', my).attr('r', 9).attr('fill', focal).attr('opacity', 0.22);
      g.append('circle').attr('cx', mx).attr('cy', my).attr('r', 4.5).attr('fill', focal).attr('stroke', '#fff').attr('stroke-width', 1.5);
      badge(mx, my, `Pico máx: ${maxP.valor.toFixed(1)} (${maxP.fecha.slice(0, 7)})`, focal);
      // Mínimo (verde petróleo)
      const nx = x(minP.date), ny = y(valNum(minP));
      g.append('circle').attr('cx', nx).attr('cy', ny).attr('r', 8).attr('fill', preCol).attr('opacity', 0.2);
      g.append('circle').attr('cx', nx).attr('cy', ny).attr('r', 4).attr('fill', preCol).attr('stroke', '#fff').attr('stroke-width', 1.5);
      badge(nx, Math.min(y0 - 6, ny + 24), `Mín: ${minP.valor.toFixed(1)}`, preCol);
    } else if (chart.vista === 'distribucion') {
      const top = puntos.reduce((a, b) => (b.n > a.n ? b : a));
      const bx = x(top.desde) + 1, bw = Math.max(4, x(top.hasta) - x(top.desde) - 2), by = y(top.n);
      g.append('rect').attr('x', bx).attr('y', by).attr('width', bw).attr('height', y0 - by)
        .attr('fill', focal).attr('opacity', 0.85).attr('stroke', '#9a3412').attr('stroke-width', 1.5);
      badge(bx + bw / 2, by, `Zona mayor: ${top.desde.toFixed(0)}–${top.hasta.toFixed(0)} (${top.n} reg.)`, focal);
    } else if (chart.vista === 'ciclicidad') {
      const top = puntos.reduce((a, b) => (b.valor > a.valor ? b : a));
      const cw = (x1 - x0) / 24, ch = (y0 - y1) / 12;
      const rx = x(top.hora - 0.5), ry = y(top.mes - 0.5);
      g.append('rect').attr('x', rx - 1).attr('y', ry - 1).attr('width', cw + 1.5).attr('height', ch + 1.5)
        .attr('fill', 'none').attr('stroke', focal).attr('stroke-width', 2.5).attr('rx', 2);
      badge(rx + cw / 2, ry, `Pico: Mes ${top.mes}, ${top.hora}:00 (${top.valor.toFixed(1)})`, focal);
    } else if (chart.vista === 'variabilidad') {
      const top = puntos.reduce((a, b) => (b.mediana > a.mediana ? b : a));
      const bw = (x1 - x0) / 12 * 0.65;
      g.append('rect').attr('x', x(top.mes) - bw / 2).attr('y', y(top.q3)).attr('width', bw)
        .attr('height', Math.max(2, y(top.q1) - y(top.q3)))
        .attr('fill', focal).attr('opacity', 0.72).attr('stroke', '#9a3412').attr('stroke-width', 1.5);
      badge(x(top.mes), y(top.q3), `Mayor mediana: Mes ${top.mes} (${top.mediana.toFixed(1)})`, focal);
    } else if (['frecuencias', 'comparacion'].includes(chart.vista)) {
      const counts = chart.vista === 'frecuencias';
      const val = d => (counts ? d.n : d.valor);
      const top = puntos.reduce((a, b) => (val(b) > val(a) ? b : a));
      const bx = x(top.categoria), by = y(Math.max(0, val(top)));
      g.append('rect').attr('x', bx).attr('y', by).attr('width', x.bandwidth())
        .attr('height', Math.abs(y(val(top)) - y(0)))
        .attr('fill', focal).attr('opacity', 0.88).attr('stroke', '#9a3412').attr('stroke-width', 1.5);
      badge(bx + x.bandwidth() / 2, by, `Mayor: ${top.categoria} (${counts ? top.n : val(top).toFixed(1)})`, focal);
    } else if (chart.vista === 'relaciones') {
      // Tendencia visual lineal exploratoria (OLS simple) sobre la nube de puntos
      const mx = d3.mean(puntos, d => d.x), my = d3.mean(puntos, d => d.y);
      const num = d3.sum(puntos, d => (d.x - mx) * (d.y - my));
      const den = d3.sum(puntos, d => (d.x - mx) ** 2);
      if (den > 0) {
        const slope = num / den, intercept = my - slope * mx;
        const [xMin, xMax] = x.domain();
        g.append('line')
          .attr('x1', x(xMin)).attr('y1', y(slope * xMin + intercept))
          .attr('x2', x(xMax)).attr('y2', y(slope * xMax + intercept))
          .attr('stroke', focal).attr('stroke-width', 2.4).attr('stroke-dasharray', '6,4');
        badge((x0 + x1) / 2, y1 + 18, slope >= 0 ? 'Tendencia creciente' : 'Tendencia decreciente', focal);
      }
    }
  }
};
