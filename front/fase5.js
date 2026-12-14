/* Fase 5 · Conclusión: Panel paralelo F1+F3+F4, 4 bloques estructurados, verificador cifras/causalidad y reporte. */
window.SigadPhase5 = class {
  constructor(host, api, originF4, callbacks) {
    Object.assign(this, {
      host,
      api,
      originF4,
      callbacks: typeof callbacks === 'function' ? { onState: callbacks } : (callbacks || {}),
      session: null,
      bloques: {
        respuesta_directa: '',
        respaldo_evidencia: '',
        limitaciones: '',
        alcance_no_causal: '',
      },
      railTab: 'guiado',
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

  headers() {
    return {
      'Content-Type': 'application/json',
      'X-SiGAD-Phase4': this.originF4 || '',
      'X-SiGAD-Mode': this.isControlMode() ? 'control' : 'entrenamiento',
      ...(this.session ? { 'X-SiGAD-Phase5': this.session.sesion } : {}),
    };
  }

  async mount() {
    this.session = await this.api('/api/fase5/sesion', {
      method: 'POST',
      headers: this.headers(),
      body: '{}',
    });
    if (this.session.borrador) {
      this.bloques = { ...this.bloques, ...this.session.borrador };
    }
    if (this.isControlMode()) this.railTab = 'evaluacion';
    this.render();
  }

  async requestHelp(accion) {
    if (this.busy || this.isControlMode()) return;
    this.busy = true;
    this.error = '';
    this.render();
    try {
      const r = await this.api('/api/fase5/accion', {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ revision: this.session.revision, accion, borrador: this.bloques }),
      });
      this.session = r.estado;
      if (this.session.nivel > 1 && !this.session.completada) {
        const sup = await this.api('/api/fase5/apoyo', {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({ revision: this.session.revision }),
        });
        if (sup.estado) this.session = sup.estado;
      }
      this.callbacks.onHistory?.(`Fase 5: ${accion} · L${this.session.nivel}; BKT sin cambio`);
    } catch (e) {
      this.error = e.message;
    } finally {
      this.busy = false;
      this.render();
    }
  }

  async evaluateConclusion() {
    if (this.busy) return;
    const limpios = {};
    for (const [k, v] of Object.entries(this.bloques)) {
      limpios[k] = (v || '').trim();
      if (!limpios[k]) {
        this.error = 'Completa los cuatro bloques de la conclusión antes de evaluar.';
        this.render();
        return;
      }
    }
    this.busy = true;
    this.error = '';
    this.notice = '';
    this.render();
    try {
      const clave = JSON.stringify(limpios);
      if (this.pendingEval?.clave !== clave) {
        this.pendingEval = { clave, intento: crypto.randomUUID(), ...limpios };
      }
      const estado = await this.api('/api/fase5/evaluar', {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          revision: this.session.revision,
          intento: this.pendingEval.intento,
          ...limpios,
        }),
      });
      this.session = estado;
      this.pendingEval = null;
      this.railTab = 'evaluacion';
      this.callbacks.onHistory?.(`Fase 5: conclusión ${estado.completada ? 'aprobada' : 'evaluada'}; BKT actualizado`);
      if (estado.completada) {
        this.notice = '¡Ciclo PPDAC completado! Ya puedes exportar el reporte completo.';
      } else if (estado.nivel > 1 && !this.isControlMode()) {
        const sup = await this.api('/api/fase5/apoyo', {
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

  async downloadReport() {
    try {
      const base = window.SIGAD_API_BASE ?? '';
      const r = await fetch(`${base}/api/fase5/reporte`, {
        headers: { 'X-SiGAD-Practica': location.pathname, 'X-SiGAD-Phase5': this.session.sesion },
      });
      if (!r.ok) throw Error('No se pudo generar el reporte.');
      const url = URL.createObjectURL(await r.blob());
      const a = this.node('a');
      a.href = url;
      a.download = 'reporte_sigad_ppdac.html';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      this.error = e.message;
      this.render();
    }
  }

  mostrarHallazgo(ev) {
    const n = this.node.bind(this);
    const card = n('article');
    card.append(n('strong', ev.titulo));
    if (ev.nota) card.append(n('p', ev.nota));
    const lista = n('dl');
    const agregar = (nombre, valor) => {
      if (valor != null && valor !== '') lista.append(n('dt', nombre), n('dd', String(valor)));
    };
    const c = ev.cifras || {};
    if (c.inicio && c.fin) agregar('Periodo', c.inicio + ' a ' + c.fin);
    agregar('Media más alta · ' + (c.pico_periodo || c.mayor_media_grupo || ''), c.pico_valor ?? c.mayor_media_valor);
    agregar('Media más baja · ' + (c.min_periodo || c.menor_media_grupo || ''), c.min_valor ?? c.menor_media_valor);
    agregar('Cambio neto', c.cambio_neto);
    agregar('Media', c.media);
    agregar('Mediana', c.mediana);
    agregar('Pearson (r)', c.pearson_r);
    agregar('Spearman (ρ)', c.spearman_rho);
    agregar('Pares de datos', c.pares_validos);
    if (lista.children.length) card.append(lista);
    const puntos = ev.grafico?.puntos?.filter(p => p.periodo && p.media != null);
    const grupos = ev.grafico?.grupos || ev.grupos;
    const intervalos = ev.grafico?.histograma;
    if (puntos?.length || grupos?.length || intervalos?.length) {
      const detalle = n('details');
      detalle.append(n('summary', puntos?.length ? 'Consultar medias por periodo' :
        grupos?.length ? 'Consultar datos por grupo' : 'Consultar registros por intervalo'));
      const tabla = n('table');
      const otra = ev.serie_secundaria;
      const medias = new Map((otra?.grafico?.puntos || []).map(p => [p.periodo, p.media]));
      const fila = (tipo, valores) => {
        const tr = n('tr');
        for (const v of valores) tr.append(n(tipo, v ?? '—'));
        tabla.append(tr);
      };
      if (puntos?.length) {
        fila('th', ['Periodo', ev.variable, ...(medias.size ? [otra.variable] : [])]);
        for (const p of puntos) fila('td', [p.periodo, p.media, ...(medias.size ? [medias.get(p.periodo)] : [])]);
      } else if (grupos?.length) {
        fila('th', ['Grupo', 'Media', 'Registros']);
        for (const g of grupos) fila('td', [g.categoria, g.media, g.n]);
      } else {
        fila('th', ['Desde', 'Hasta', 'Registros']);
        for (const i of intervalos) fila('td', [i.desde, i.hasta, i.n]);
      }
      detalle.append(tabla);
      card.append(detalle);
    }
    return card;
  }

  guiaConclusion(evidencias, pregunta = '') {
    const ev = evidencias[0] || {};
    const tipo = evidencias.every(e => e.tipo === ev.tipo && e.variable === ev.variable &&
      e.secundaria === ev.secundaria && e.cifras?.frecuencia === ev.cifras?.frecuencia) ? ev.tipo : '';
    const variable = ev.variable || 'la variable';
    const mencionada = nombre => nombre && String(pregunta).toLowerCase().includes(nombre.toLowerCase());
    const ambas = mencionada(variable) && mencionada(ev.secundaria);
    const principal = mencionada(ev.secundaria) && !ambas ? ev.secundaria : variable;
    const unidad = { anual: 'años', mensual: 'meses', diaria: 'días', horaria: 'horas' }[ev.cifras?.frecuencia] || 'periodos';
    const guias = {
      temporal: [
        ambas ? '¿Cómo cambiaron ' + variable + ' y ' + ev.secundaria + ' durante esos ' + unidad + '?' :
          '¿Cómo varió ' + principal + ' entre los ' + unidad + ' que comparaste?',
        '¿Qué valores de los ' + unidad + ' que comparaste respaldan lo que escribiste en la parte 1?',
        '¿Qué te falta para saber si ese comportamiento se repite en otros ' + unidad + '?',
        '¿Qué datos analizaste y de qué fechas son?',
      ],
      relacion: [
        'Cuando aumenta ' + variable + ', ¿qué suele pasar con ' + (ev.secundaria || 'la otra variable') + '?',
        '¿Qué cifra del gráfico muestra si las dos variables tienden a cambiar juntas?',
        '¿Qué queda sin saber al observar solo cómo cambian juntas estas dos variables?',
        '¿En qué conjunto de datos observaste esa relación?',
      ],
      comparacion: [
        '¿En qué se parecen o se diferencian los grupos que comparaste?',
        '¿Cuál fue el promedio de cada grupo?',
        'Revisa cuántos datos tiene cada grupo. ¿Qué dificultad encontraste al compararlos?',
        '¿A qué grupos se aplica tu respuesta?',
      ],
      distribucion: [
        '¿En qué parte del gráfico se concentran los valores de ' + variable + '?',
        '¿Cuántos registros hay en el intervalo que elegiste?',
        'Al agrupar los valores en intervalos, ¿qué detalle se pierde?',
        '¿Qué conjunto de registros describe tu respuesta?',
      ],
    };
    const preguntas = guias[tipo] || [
      '¿Qué respuesta dan tus hallazgos a la pregunta inicial?',
      '¿Qué cifras respaldan tu respuesta?',
      '¿Qué parte de tu pregunta quedó sin aclarar con los datos disponibles?',
      '¿Para qué grupos o fechas es válida tu respuesta?',
    ];
    return [
      ['respuesta_directa', '1. Respuesta', 'Resume lo que descubriste en una frase.', preguntas[0],
        'Observé que…', 'La biblioteca prestó más libros en mayo que en abril.'],
      ['respaldo_evidencia', '2. Cifras', 'Une cada valor con lo que representa en una misma frase.', preguntas[1],
        'Los datos muestran que…', 'En abril prestó 80 libros y en mayo prestó 110.'],
      ['limitaciones', '3. Límite', 'Explica qué falta en tus datos y qué te impide saber.', preguntas[2],
        'Solo tengo datos de…, por eso no puedo saber si…', 'Solo tenemos dos meses de registros, así que no sabemos si el aumento continuó.'],
      ['alcance_no_causal', '4. Alcance', 'Indica qué casos describe tu conclusión. Evita suponer causas.', preguntas[3],
        'Mi conclusión se aplica a…', 'La comparación se aplica a los préstamos de esta biblioteca durante abril y mayo.'],
    ];
  }

  conclusionCompleta(s) {
    const n = this.node.bind(this);
    const vista = n('div', null, 'f5-escritura f5-completa');
    const cabecera = n('header');
    cabecera.append(n('strong', 'Tu pregunta inicial'), n('h2', s.objetivo?.pregunta));
    const editor = n('section');
    const leer = b => [b.respuesta_directa, b.respaldo_evidencia, b.limitaciones, b.alcance_no_causal].join(' ');
    const final = s.conclusion_sustentada;
    const guia = s.apoyo?.guias?.conclusion;
    if (final) {
      editor.append(n('h2', 'Conclusión final'), n('p', leer(final), 'f5-parrafo'));
      if (final.origen === 'seleccion_guiada') {
        editor.append(n('p', 'Elegiste la conclusión correcta. ' + (guia?.intentos.at(-1)?.pista || ''), 'f5-inicio'));
      }
      const acciones = n('footer');
      acciones.append(this.button('Descargar informe', () => this.downloadReport(), 'f3-btn-primary'));
      if (this.callbacks.onRestart) acciones.append(this.button('Nuevo análisis', () => this.callbacks.onRestart(), 'f3-btn-ghost'));
      editor.append(acciones);
    } else if (guia) {
      editor.append(n('h2', '¿Qué conclusión responde mejor a tu pregunta?'),
        n('p', 'Elige una opción. Revisa si las cifras respaldan la respuesta, qué queda por saber y a qué registros se aplica.'));
      const grupo = n('div', null, 'f5-opciones-completas');
      const aviso = n('p', guia.intentos.at(-1)?.pista || '', 'f5-pista');
      aviso.setAttribute('role', 'status');
      let indice = null;
      const confirmar = this.button('Confirmar selección', async () => {
        if (this.busy || indice === null) return;
        this.busy = true;
        this.error = '';
        try {
          this.render();
          const r = await this.api('/api/fase5/seleccionar', {
            method: 'POST', headers: this.headers(),
            body: JSON.stringify({ revision: s.revision, id: guia.id, indice }),
          });
          this.session = r.estado;
        } catch (e) {
          this.error = e.message;
        } finally {
          this.busy = false;
          this.render();
        }
      }, 'f3-btn-primary');
      confirmar.disabled = true;
      guia.opciones.forEach((bloques, i) => {
        const b = this.button('', () => {
          indice = i;
          for (const boton of grupo.children) boton.setAttribute('aria-pressed', String(boton === b));
          confirmar.disabled = false;
        }, 'f5-alternativa');
        b.append(n('strong', 'Opción ' + 'ABCD'[i]), n('span', leer(bloques)));
        b.setAttribute('aria-pressed', 'false');
        if (guia.intentos.some(v => v.indice === i)) {
          b.disabled = true;
          b.classList.add('descartada');
        }
        grupo.append(b);
      });
      const acciones = n('footer');
      acciones.append(this.button('Ver la conclusión final', () => this.requestHelp('ayuda'), 'f3-btn-ghost'), confirmar);
      editor.append(aviso, grupo, acciones);
    } else {
      editor.append(n('p', this.busy ? 'Preparando la conclusión…' : 'La ayuda aún no está disponible.'));
      if (!this.busy) editor.append(this.button('Reintentar', async () => {
        this.busy = true;
        this.error = '';
        this.render();
        try {
          const r = await this.api('/api/fase5/apoyo', {method:'POST', headers:this.headers(),
            body:JSON.stringify({revision:s.revision})});
          this.session = r.estado;
        } catch (e) { this.error = e.message; }
        finally { this.busy = false; this.render(); }
      }, 'f3-btn-ghost'));
    }
    if (this.error) editor.append(n('p', this.error, 'f3-banner err'));
    const fuentes = n('aside');
    fuentes.append(n('h3', 'Tus hallazgos'));
    for (const ev of s.evidencias) fuentes.append(this.mostrarHallazgo(ev));
    cabecera.prepend(window.sigadTarea(5, s));
    vista.append(cabecera, fuentes, editor);
    this.host.append(vista);
  }

  revisionCampo(s, clave, campo) {
    const n = this.node.bind(this);
    const guia = s.apoyo?.guias?.[clave];
    const revision = s.apoyo?.revision_campos?.[clave] || {
      estado: 'sin-revisar', original: s.borrador?.[clave] || '', mensaje: '',
    };
    const caja = n('div', null, 'f5-revision');
    caja.id = 'revision-' + clave;
    campo.setAttribute('aria-describedby', caja.id);
    const estado = n('strong');
    estado.setAttribute('role', 'status');
    const comentario = n('p', revision.mensaje);
    caja.append(estado, comentario);
    const titulos = {
      logrado: 'Bien sustentado', incompleto: 'Falta completar',
      contradiccion: 'Revisa esta contradicción', 'sin-revisar': 'Sin evaluar',
      pendiente: 'Pendiente de revisión',
    };
    const pistas = n('div');
    if (guia && revision.estado !== 'logrado') {
      campo.placeholder = guia.inicio;
      if (guia.pista !== revision.mensaje) pistas.append(n('p', guia.pista));
      pistas.append(n('p', guia.ayuda, 'f5-pista'), n('p', 'Puedes empezar así'), n('em', guia.inicio));
      caja.append(pistas);
    }
    let ultimo;
    const refrescar = () => {
      const tipo = campo.value.trim() === revision.original.trim() ? revision.estado : 'pendiente';
      if (tipo === ultimo) return;
      ultimo = tipo;
      caja.dataset.estado = tipo;
      estado.textContent = titulos[tipo];
      comentario.hidden = !revision.mensaje || tipo === 'pendiente' ||
        (s.apoyo?.origen === 'lightva_groq' && guia && tipo !== 'logrado');
      campo.classList.toggle('f5-revisar', tipo === 'incompleto' || tipo === 'contradiccion');
    };
    return { caja, refrescar };
  }

  conclusionGuiada(s) {
    const n = this.node.bind(this);
    const vista = n('div', null, 'f5-escritura');
    const cabecera = n('header');
    cabecera.append(n('strong', 'Tu pregunta inicial'), n('h2', s.objetivo?.pregunta));
    if (this.callbacks.onBack) cabecera.append(this.button('Volver al análisis', () => this.callbacks.onBack(), 'f3-btn-ghost'));
    const fuentes = n('aside');
    fuentes.append(n('h3', 'Tus hallazgos'));
    for (const ev of s.evidencias) fuentes.append(this.mostrarHallazgo(ev));
    const datos = s.comparativa_f3;
    if (datos) {
      const resumen = n('details');
      resumen.append(n('summary', 'Preparación de los datos'), n('p', 'Registros iniciales · ' + datos.inicial.filas),
        n('p', 'Registros analizados · ' + datos.actual.filas));
      fuentes.append(resumen);
    }
    const editor = n('section');
    const partes = this.guiaConclusion(s.evidencias, s.objetivo?.pregunta);
    editor.append(n('h2', s.completada ? 'Conclusión confirmada' : 'Escribe tu conclusión'));
    if (!this.isControlMode() && !s.completada && s.nivel === 1) {
      const guia = n('div', null, 'f5-aprender');
      guia.append(n('strong', '¿Qué hace que una conclusión esté bien sustentada?'),
        n('p', 'Escribe una frase por parte. Primero responde tu pregunta y apóyate en cifras. El límite explica qué queda sin saber. El alcance indica qué casos sí puedes describir.'));
      const ejemplo = n('details');
      ejemplo.append(n('summary', 'Ver un ejemplo con otros datos'),
        n('p', '¿Cómo cambiaron los préstamos de libros en la biblioteca?'));
      for (const [, titulo, , , , frase] of partes) {
        const linea = n('p');
        linea.append(n('strong', titulo + ' · '), frase);
        ejemplo.append(linea);
      }
      guia.append(ejemplo);
      editor.append(guia);
    }
    const campos = n('div', null, 'f5-campos');
    const lectura = n('article');
    const avance = n('span');
    const pendientes = new Set();
    const terminar = async accion => {
      if (this.busy) return;
      this.busy = true;
      for (const el of vista.querySelectorAll('button, textarea')) el.disabled = true;
      if (pendientes.size) avance.textContent = 'Revisando la redacción…';
      await Promise.all(pendientes);
      this.busy = false;
      return accion();
    };
    const revisiones = [];
    const actualizar = () => {
      for (const actualizarEstado of revisiones) actualizarEstado();
      const textos = partes.map(([k]) => this.bloques[k].trim()).filter(Boolean);
      avance.textContent = textos.length + ' de 4 partes escritas';
      lectura.replaceChildren(n('h3', 'Así se lee tu conclusión'));
      lectura.hidden = !textos.length;
      for (const texto of textos) lectura.append(n('p', texto));
    };
    if (!s.completada) {
      for (const [clave, titulo, pista, pregunta, inicio] of partes) {
        const label = n('label');
        const campo = n('textarea');
        campo.value = this.bloques[clave];
        campo.name = clave;
        campo.placeholder = this.isControlMode() ? '' : inicio;
        campo.lang = 'es';
        campo.maxLength = 2500;
        campo.disabled = this.busy;
        let revisado = campo.value;
        campo.onblur = () => {
          if (this.isControlMode()) return;
          const texto = campo.value;
          if (texto === revisado || !texto.trim() || this.busy) return;
          const tarea = this.api('/api/fase5/redaccion', {
            method: 'POST', headers: this.headers(), body: JSON.stringify({ campo: clave, texto }),
          }).then(({ propuesta }) => {
            if (!propuesta || !campo.isConnected || campo.value !== texto || document.activeElement === campo) return;
            revisado = campo.value = this.bloques[clave] = propuesta;
            actualizar();
          }).catch(() => { /* Conservar el texto original si falla la corrección. */ })
            .finally(() => pendientes.delete(tarea));
          pendientes.add(tarea);
        };
        campo.oninput = () => {
          this.bloques[clave] = campo.value;
          actualizar();
        };
        label.append(n('strong', titulo));
        if (!this.isControlMode()) {
          label.append(n('span', pista));
          if (s.nivel === 1) label.append(n('b', pregunta));
        }
        label.append(campo);
        if (s.nivel === 2) {
          const bloque = n('div', null, 'f5-campo-revisado');
          const { caja, refrescar } = this.revisionCampo(s, clave, campo);
          revisiones.push(refrescar);
          bloque.append(label, caja);
          campos.append(bloque);
        } else campos.append(label);
      }
      editor.append(campos);
    }
    actualizar();
    editor.append(lectura);
    if (this.error) {
      const alerta = n('p', this.error, 'f3-banner err');
      alerta.setAttribute('role', 'alert');
      editor.append(alerta);
    }
    const acciones = n('footer');
    if (s.completada) {
      acciones.append(this.button('Descargar informe', () => this.downloadReport(), 'f3-btn-primary'));
      if (this.callbacks.onRestart) acciones.append(this.button('Nuevo análisis', () => this.callbacks.onRestart(), 'f3-btn-ghost'));
    } else {
      acciones.append(avance);
      const ayuda = ['Necesito orientación', 'Practicar con tarjetas', 'Ver un modelo explicado'][s.nivel - 1];
      if (!this.isControlMode() && ayuda) acciones.append(this.button(ayuda, () => terminar(() => this.requestHelp('ayuda')), 'f3-btn-ghost'));
      acciones.append(this.button(this.busy ? 'Procesando…' : 'Evaluar y confirmar conclusión', () => terminar(() => this.evaluateConclusion()), 'f3-btn-primary'));
    }
    editor.append(acciones);
    cabecera.prepend(window.sigadTarea(5, s));
    vista.append(cabecera, fuentes, editor);
    this.host.append(vista);
  }

  render() {
    const s = this.session;
    if (!s) return;
    this.callbacks.onState?.(s);
    this.host.replaceChildren();
    this.host.classList.add('phase1-host', 'f3-host', 'f5-host');

    const names = ['Autónomo', 'Orientar', 'Dirigir', 'Prescribir'];
    const control = this.isControlMode();
    if (!control && s.nivel >= 3) return this.conclusionCompleta(s);
    if (!control || s.nivel === 1) return this.conclusionGuiada(s);


    /* ── TOPBAR ── */
    const topbar = this.node('header', null, 'f3-topbar');
    const tbLeft = this.node('div', null, 'f3-topbar-left');
    const strip = this.node('nav', null, 'f1-phase-strip');
    strip.setAttribute('aria-label', 'Fases del ciclo PPDAC');
    ['Problema', 'Plan', 'Datos', 'Análisis', 'Conclusión'].forEach((label, i) => {
      const item = this.node('span');
      item.append(this.node('b', String(i + 1) + ' '), document.createTextNode(label));
      if (i === 4) item.setAttribute('aria-current', 'step');
      strip.append(item);
    });
    const vPill = this.node(
      'span',
      s.completada ? '✓ Ciclo PPDAC completado' : `Evidencias F4: ${s.evidencias.length}`,
      'f3-version-pill' + (s.completada ? ' is-done' : '')
    );
    tbLeft.append(strip, vPill, window.sigadTarea(5, s, control));

    const tbRight = this.node('div', null, 'f3-topbar-right');
    if (this.callbacks.onBack) {
      tbRight.append(this.button('← Volver a Análisis', () => this.callbacks.onBack(), 'f3-btn-ghost f3-btn-sm'));
    }
    tbRight.append(
      this.button('Exportar reporte HTML', () => this.downloadReport(), 'f3-btn-ghost f3-btn-sm'),

    );
    if (s.completada && this.callbacks.onRestart) {
      tbRight.append(this.button('Nuevo ciclo PPDAC', () => this.callbacks.onRestart(), 'f3-btn-primary f3-btn-sm'));
    }
    topbar.append(tbLeft, tbRight);

    /* BARRA NATURAL "¿QUÉ HACER AHORA?" */
    const llenos = Object.values(this.bloques).filter(v => (v || '').trim().length > 0).length;
    const nextBar = this.node('div', null, 'sg-next-bar');
    const nextMain = this.node('div', null, 'sg-next-main');
    if (s.completada) {
      nextMain.append(
        this.node('span', '✓ Completado', 'sg-next-step'),
        this.node('strong', '¡Terminaste todo el ciclo PPDAC!'),
        this.node('span', 'Exporta tu reporte HTML (imprimible a PDF).', 'sg-next-sub')
      );
      nextBar.append(nextMain, this.button('Descargar reporte HTML', () => this.downloadReport(), 'f3-btn-teal f3-btn-sm'));
    } else if (llenos < 4) {
      nextMain.append(
        this.node('span', `${llenos}/4 bloques`, 'sg-next-step'),
        this.node('strong', 'Elige 1 tarjeta en cada bloque (sin tener que escribir).'),
        this.node('span', 'Si quieres personalizar alguna frase, abre «Editar texto».', 'sg-next-sub')
      );
      nextBar.append(nextMain);
    } else {
      nextMain.append(
        this.node('span', '4/4 listos', 'sg-next-step'),
        this.node('strong', 'Ya armaste los 4 bloques de tu conclusión.'),
        this.node('span', 'Pulsa «Evaluar y confirmar conclusión» para verificar cifras y rigor.', 'sg-next-sub')
      );
      nextBar.append(nextMain, this.button(this.busy ? 'Evaluando…' : 'Evaluar y confirmar conclusión', () => this.evaluateConclusion(), 'f3-btn-primary f3-btn-sm'));
    }

    /* ── WORKBENCH 3 COLUMNAS ── */
    const bench = this.node('div', null, 'f3-workbench');

    /* COL 1: PANEL PARALELO UNIFICADO (F1 + F3 + F4) */
    const col1 = this.node('aside', null, 'f3-col');
    const col1Scroll = this.node('div', null, 'f3-col-scroll');

    if (s.objetivo?.pregunta) {
      const gBox = this.node('div', null, 'f4-goal-mini');
      gBox.append(this.node('span', 'Goal confirmado (F1)'), this.node('p', s.objetivo.pregunta));
      col1Scroll.append(gBox);
    }

    col1Scroll.append(this.node('p', `Resumen Datos F3 (v${s.dataset_version})`, 'f3-section-label'));
    const f3Box = this.node('div', null, 'f4-ev-item');
    if (s.comparativa_f3) {
      const ini = s.comparativa_f3.inicial, act = s.comparativa_f3.actual;
      f3Box.append(
        this.node('strong', `Filas: ${ini.filas.toLocaleString('es-PE')} → ${act.filas.toLocaleString('es-PE')}`),
        this.node('small', `${(s.historial_f3 || []).length} operación(es) aplicada(s) sobre copia reversible.`)
      );
    } else {
      f3Box.append(this.node('small', 'Datos preparados desde la copia reversible de Fase 3.'));
    }
    col1Scroll.append(f3Box, this.node('div', null, 'f3-divider'), this.node('p', `Evidencias fijadas F4 (${s.evidencias.length})`, 'f3-section-label'));

    const evList = this.node('div', null, 'f4-ev-list');
    (s.evidencias || []).forEach(ev => {
      const card = this.node('div', null, 'f4-ev-item');
      card.append(this.node('strong', `${ev.id} · ${ev.titulo}`));
      const chips = this.node('div', null, 'f5-ev-chips');
      Object.entries(ev.cifras || {}).slice(0, 6).forEach(([k, v]) => {
        chips.append(this.node('span', `${k}: ${v}`, 'f5-ev-chip'));
      });
      card.append(chips);
      if (ev.nota) card.append(this.node('small', ev.nota));
      evList.append(card);
    });
    col1Scroll.append(evList);
    col1.append(col1Scroll);

    /* COL 2: EDITOR DE CONCLUSIÓN EN 4 BLOQUES */
    const col2 = this.node('section', null, 'f3-col');
    const labHead = this.node('div', null, 'f3-lab-head');
    const labTop = this.node('div', null, 'f3-lab-top');
    const title = this.node('h2', 'Redacta tu conclusión sustentada', 'f3-lab-title');
    title.append(this.node('span', '4 BLOQUES · K17–K20', 'f3-var-tag'));
    labTop.append(title);
    if (!s.completada) {
      labTop.append(this.button(this.busy ? 'Evaluando…' : 'Evaluar y confirmar conclusión', () => this.evaluateConclusion(), 'f3-btn-primary'));
    } else {
      labTop.append(this.button('Descargar reporte PPDAC', () => this.downloadReport(), 'f3-btn-teal'));
    }
    labHead.append(labTop);
    col2.append(labHead);

    const stage = this.node('div', null, 'f3-stage');
    if (this.notice) stage.append(this.node('p', this.notice, 'f3-banner ok'));
    if (this.error) stage.append(this.node('p', this.error, 'f3-banner err'));

    if (s.completada) {
      const done = this.node('div', null, 'f5-done-card');
      done.append(
        this.node('h3', '✓ Conclusión sustentada confirmada'),
        this.node('p', 'Has completado las 5 fases del ciclo PPDAC en SiGAD. Puedes exportar el reporte completo (imprimible a PDF).')
      );
      stage.append(done);
    }

    const objTxt = s.objetivo?.pregunta || 'la pregunta confirmada en F1';
    const ev0 = s.evidencias?.[0];
    const cifrasReales = ev0
      ? Object.entries(ev0.cifras || {}).slice(0, 4).map(([k, v]) => `${k}=${v}`).join(', ')
      : 'las cifras calculadas en F4';
    const filasIni = s.comparativa_f3?.inicial?.filas;
    const filasAct = s.comparativa_f3?.actual?.filas;
    const f3Txt = (filasIni != null && filasAct != null)
      ? `de ${filasIni} a ${filasAct} filas tras la preparación en F3`
      : 'la cobertura disponible del CSV secundario';

    const defs = [
      [
        'respuesta_directa',
        '1. Respuesta directa al Goal',
        'K17',
        'Elige la conclusión que mejor responde tu pregunta:',
        [
          `Respecto a «${objTxt}», el análisis muestra patrones y variaciones claras en ${ev0?.titulo || 'los datos analizados'}.`,
          `Respecto a «${objTxt}», los datos sugieren diferencias moderadas que requieren interpretarse con cautela por la variabilidad observada.`,
          `Los datos analizados no permiten responder todavía a «${objTxt}» sin incorporar nuevas variables.`,
        ],
      ],
      [
        'respaldo_evidencia',
        '2. Respaldo con evidencia F4',
        'K18',
        'Selecciona cómo respaldas tu respuesta con las cifras reales:',
        [
          `Según ${ev0?.id || 'EV1'} (${ev0?.titulo || 'Fase 4'}), las métricas reales obtenidas fueron: ${cifrasReales}.`,
          `El análisis visual y numérico (${ev0?.id || 'EV1'}) confirma los valores ${cifrasReales} sobre la copia preparada (v${s.dataset_version}).`,
          'Las tendencias observadas visualmente respaldan la conclusión de forma general sin necesidad de citar cifras exactas.',
        ],
      ],
      [
        'limitaciones',
        '3. Limitaciones reales',
        'K19',
        'Declara qué limita el alcance de tus hallazgos:',
        [
          `El estudio usa datos secundarios (${f3Txt}) y la presencia de valores extremos o huecos puede afectar medidas sensibles como la media.`,
          'Las decisiones de limpieza (imputación o exclusión de nulos/extremos) y la agregación temporal acotan la precisión y generalización del hallazgo.',
          'El conjunto de datos no presenta limitaciones relevantes y los resultados son generalizables a cualquier contexto.',
        ],
      ],
      [
        'alcance_no_causal',
        '4. Alcance y rigor',
        'K20',
        'Define el alcance metodológico correcto:',
        [
          'Al ser un análisis exploratorio sobre datos observacionales secundarios, los hallazgos son descriptivos/asociativos y no implican causalidad.',
          'Las asociaciones encontradas orientan nuevas hipótesis, pero no demuestran relación causa–efecto sin un diseño experimental controlado.',
          'Los resultados confirman que una variable causa directamente los cambios observados en la otra.',
        ],
      ],
    ];
    const grid = this.node('div', null, 'f5-blocks');
    defs.forEach(([key, lbl, skill, help, opciones]) => {
      const blk = this.node('div', null, 'f5-block');
      const head = this.node('div', null, 'f5-block-head');
      head.append(this.node('strong', lbl), this.node('span', skill));
      blk.append(head, this.node('small', help));

      const optStack = this.node('div', null, 'sg-opt-stack');
      opciones.forEach(txt => {
        const b = this.button(txt, () => {
          this.bloques[key] = txt;
          this.error = '';
          this.render();
        }, 'sg-choice');
        b.disabled = this.busy || s.completada;
        b.setAttribute('aria-pressed', String((this.bloques[key] || '').trim() === txt.trim()));
        optStack.append(b);
      });
      blk.append(optStack);

      const editDetails = document.createElement('details');
      editDetails.className = 'sg-opt-note';
      editDetails.open = Boolean(this.bloques[key]);
      editDetails.append(this.node('summary', 'Editar texto (opcional)'));
      const ta = document.createElement('textarea');
      ta.maxLength = 2500;
      ta.value = this.bloques[key] || '';
      ta.disabled = this.busy || s.completada;
      ta.placeholder = 'Si prefieres, ajusta el texto aquí…';
      ta.oninput = () => { this.bloques[key] = ta.value; };
      editDetails.append(ta);
      blk.append(editDetails);
      grid.append(blk);
    });
    stage.append(grid);
    col2.append(stage);

    /* COL 3: RAIL DERECHO (GUIADO | EVALUACIÓN) */
    const col3 = this.node('aside', null, 'f3-col');
    const railTabs = this.node('div', null, 'f3-rail-tabs');
    if (!control) {
      const tG = this.button('', () => { this.railTab = 'guiado'; this.render(); });
      tG.setAttribute('aria-pressed', String(this.railTab === 'guiado'));
      tG.append(document.createTextNode('Guiado '), this.node('span', `L${s.nivel}`, 'f3-pill-count'));
      railTabs.append(tG);
    }
    const tE = this.button('', () => { this.railTab = 'evaluacion'; this.render(); });
    tE.setAttribute('aria-pressed', String(this.railTab === 'evaluacion' || control));
    tE.append(document.createTextNode('Verificación '), this.node('span', s.completada ? '✓' : 'K17–20', 'f3-pill-count' + (s.completada ? ' ready' : '')));
    railTabs.append(tE);
    col3.append(railTabs);

    const railBody = this.node('div', null, 'f3-col-scroll');
    if (!control && this.railTab === 'guiado') {
      const lvCard = this.node('div', null, 'f3-level-card');
      const lvHead = this.node('div', null, 'f3-level-head');
      lvHead.append(
        this.node('span', 'Nivel activo', 'f3-section-label'),
        this.node('span', `L${s.nivel} · ${names[s.nivel - 1]}`, 'f3-level-badge l' + s.nivel)
      );
      lvCard.append(lvHead);
      if (s.nivel < 4 && !s.completada) {
        const acts = this.node('div', null, 'f3-level-actions');
        acts.append(
          this.button('Necesito apoyo', () => this.requestHelp('ayuda'), 'f3-btn-ghost f3-btn-sm'),
        );
        lvCard.append(acts);
      }
      railBody.append(lvCard);

      if (s.nivel > 1 && s.apoyo) {
        const gBox = this.node('div', null, 'f3-guide-box');
        gBox.append(
          this.node('h4', `Apoyo L${s.apoyo.grado} · ${s.apoyo.origen === 'local' ? 'Guía contextual' : 'LightVA'}`),
          this.node('p', s.apoyo.mensaje)
        );
        if (s.apoyo.grado === 3 && Array.isArray(s.apoyo.guias_evidencia)) {
          s.apoyo.guias_evidencia.forEach(txt => {
            const c = this.node('div', null, 'f3-guide-opt');
            c.append(this.node('p', txt));
            gBox.append(c);
          });
        } else if (s.apoyo.grado === 4 && s.apoyo.borrador_modelo) {
          const c = this.node('div', null, 'f3-guide-opt');
          c.append(this.node('strong', 'Conclusión modelo explicada (L4)'), this.node('p', 'Puedes cargarla en los 4 bloques, revisarla y adaptarla con tus propias palabras.'));
          c.append(this.button('Cargar borrador modelo en los 4 bloques', () => {
            this.bloques = { ...s.apoyo.borrador_modelo };
            this.render();
          }, 'f3-btn-primary f3-btn-sm'));
          gBox.append(c);
        }
        railBody.append(gBox);
      } else {
        railBody.append(this.node('p', 'Modo autónomo (L1): redacta los 4 bloques consultando tu Goal (F1) y tus evidencias (F4) en el panel izquierdo.', 'f3-action-desc'));
      }
    } else {
      /* Tab Verificación + Rúbrica K17–K20 */
      if (s.verificacion_automatica && (!control && s.nivel > 1 || s.resultado)) {
        const v = s.verificacion_automatica;
        const cCard = this.node('div', null, 'f5-verif-card');
        cCard.append(
          this.node('strong', 'Verificador de cifras (K18)'),
          this.node('p', v.cifras.tiene_respaldo_numerico
            ? `✓ ${v.cifras.cifras_verificadas.length} cifra(s) contrastada(s) con F3/F4.`
            : '⚠ Aún no se detectan cifras coincidentes con F4.'),
          ...(v.cifras.cifras_no_respaldadas.length
            ? [this.node('p', `Revisar cifras sin respaldo directo: ${v.cifras.cifras_no_respaldadas.join(', ')}`)]
            : [])
        );
        const kCard = this.node('div', null, 'f5-verif-card');
        kCard.append(
          this.node('strong', 'Verificador de lenguaje causal (K20)'),
          this.node('p', v.causalidad.alerta_causal
            ? `⚠ Lenguaje causal detectado: ${v.causalidad.expresiones.join(', ')}. Reformula en términos descriptivos o de asociación.`
            : '✓ Sin afirmaciones causales injustificadas.')
        );
        railBody.append(cCard, kCard);
      }

      if (s.resultado) {
        railBody.append(this.node('p', s.resultado.feedback, 'f3-banner ' + (s.resultado.completa ? 'ok' : 'err')));
        const rGrid = this.node('div', null, 'f3-rubric-grid');
        Object.entries(s.resultado.criterios || {}).forEach(([k, v]) => {
          const sc = v.puntuacion;
          const cls = sc === null ? 'sna' : sc === 2 ? 's2' : sc === 1 ? 's1' : 's0';
          const pill = this.node('div', null, 'f3-rubric-pill ' + cls);
          pill.append(this.node('span', k), this.node('strong', sc === null ? 'N/A' : `${sc}/2`));
          rGrid.append(pill);
        });
        railBody.append(rGrid);
      } else {
        railBody.append(this.node('p', 'Completa los 4 bloques y pulsa «Evaluar y confirmar conclusión» para verificar cifras, rigor no causal y rúbrica K17–K20.', 'f3-action-desc'));
      }
    }

    col3.append(railBody);
    bench.append(col1, col2, col3);
    this.host.append(topbar, nextBar, bench);
  }
};
