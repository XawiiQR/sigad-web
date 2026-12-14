const FASES_SEGUIMIENTO = ['Problema', 'Plan', 'Datos', 'Análisis', 'Conclusión'];
const NIVELES_SEGUIMIENTO = ['Autónomo', 'Orientar', 'Dirigir', 'Prescribir'];

window.SigadSeguimiento = class {
  constructor(enlace) {
    if (!window.BroadcastChannel) return;
    const guardado = sessionStorage.getItem('sigad_canal_seguimiento');
    const canal = guardado || Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
    sessionStorage.setItem('sigad_canal_seguimiento', canal);
    const inicio = Number(sessionStorage.getItem('sigad_inicio_seguimiento')) || Date.now();
    sessionStorage.setItem('sigad_inicio_seguimiento', String(inicio));
    this.datos = { inicio, fase: null, desde: inicio, fases: {}, eventos: [] };
    this.canal = new BroadcastChannel(`sigad-seguimiento-${canal}`);
    this.canal.onmessage = ({ data }) => {
      if (data?.tipo === 'solicitar') this.publicar();
    };
    window.addEventListener('pagehide', () => this.canal.postMessage({ tipo: 'desconexion' }));
    window.addEventListener('pageshow', () => this.publicar());
    enlace.href = `/front/seguimiento.html?canal=${encodeURIComponent(canal)}`;
    enlace.hidden = false;
  }
  publicar() {
    this.canal?.postMessage({ tipo: 'estado', datos: this.datos });
  }
  entrar(fase) {
    if (!this.datos || fase === this.datos.fase) return;
    this.datos.fase = fase;
    this.datos.desde = Date.now();
    this.evento(`Fase activa: ${FASES_SEGUIMIENTO[fase - 1]}`);
  }
  evento(texto) {
    if (!this.datos) return;
    this.datos.eventos = [...this.datos.eventos.slice(-11), { texto, instante: Date.now() }];
    this.publicar();
  }
  observar(fase, sesion, perfil) {
    if (!this.datos || this.datos.fase !== fase) return;
    if (perfil) {
      this.datos.dataset = {
        filas: perfil.filas,
        temporal: perfil.temporal,
        variables: perfil.variables.map(({ columna, nombre, faltantes }) => ({ columna, nombre, faltantes })),
      };
    }
    const goalDetectado = sesion.objetivo || sesion.contexto?.objetivo || null;
    if (goalDetectado?.pregunta) this.datos.goal = goalDetectado;
    if (sesion.plan_referencia) this.datos.plan_referencia = sesion.plan_referencia;
    if (fase === 2 && sesion.seleccion_en_vivo) {
      this.datos.seleccion_f2 = sesion.seleccion_en_vivo;
    } else if (fase === 2 && sesion.borrador?.decisiones) {
      this.datos.seleccion_f2 = {
        variables: sesion.borrador.variables || [],
        ...sesion.borrador.decisiones,
      };
    }
    if (fase === 3 && Array.isArray(sesion.historial)) {
      this.datos.historial_f3 = sesion.historial;
    }
    if (fase === 3 && sesion.diagnostico_optimo) {
      this.datos.diagnostico_optimo_f3 = sesion.diagnostico_optimo;
    }
    if (fase === 4 && Array.isArray(sesion.evidencias)) {
      this.datos.evidencias_f4 = sesion.evidencias;
    }
    if (fase === 5 && sesion.completada) {
      this.datos.f5_completada = true;
    }
    const fasesLightVA = sesion.recomendacion ?? sesion.plan?.contenido?.fases ?? sesion.plan?.fases ?? null;
    if (Array.isArray(fasesLightVA)) {
      fasesLightVA.forEach(f => {
        const num = Number(f.numero);
        if (!Number.isInteger(num) || num < 1 || num > 5) return;
        const existente = this.datos.fases[num] || {};
        this.datos.fases[num] = {
          ...existente,
          tareas_lightva: (f.tareas || []).map((t, i) => ({
            id: t.id || `F${num}T${i + 1}`,
            proposito: t.accion || t.proposito || 'Tarea planificada',
            justificacion: t.justificacion || '',
            variables: t.variables || [],
            estado: existente.completada ? 'completada' : (sesion.completada && fase === 2 ? 'confirmada' : 'planificada'),
            subtareas: (t.subtareas || []).map((st, j) => ({
              id: st.id || `${t.id || `F${num}T${i + 1}`}_ST${j + 1}`,
              proposito: st.proposito || st.accion || st.objective || String(st),
              estado: st.estado || 'pendiente',
              dependencias: st.dependencias || [],
              habilidad: st.habilidad || st.target_skill || '',
              motivo_invalidacion: st.motivo_invalidacion,
            })),
          })),
        };
      });
    }

    const subtareasF1 = sesion.plan_lightva?.subtareas ??
      (fase === 1 && sesion.motor?.nivel === 2 && !sesion.completada
        ? sesion.guidance?.tareas?.map((proposito, i) => ({
          id: `F1_ST${i + 1}`, proposito, estado: 'pendiente', dependencias: [],
        })) : null);

    const subtareasF3 = sesion.apoyo?.subtareas ?? sesion.subtareas_lightva ?? null;

    const tareasActuales = fase === 2
      ? (sesion.plan?.contenido?.pasos?.map((paso, i) => ({
        id: paso.id || `F2_T${i + 1}`,
        proposito: paso.accion,
        variables: paso.variables || [],
        estado: sesion.completada ? 'confirmada' : 'pendiente',
      })) ?? [])
      : fase === 3
        ? (sesion.plan?.pasos?.map((paso, i) => ({
          id: paso.id || `F3_T${i + 1}`,
          proposito: paso.accion,
          variables: paso.variables || [],
          estado: sesion.completada ? 'completada' : (sesion.historial?.length ? 'en_progreso' : 'confirmada'),
        })) ?? [])
        : fase === 4
          ? (sesion.evidencias?.map((ev, i) => ({
            id: ev.id || `F4_EV${i + 1}`,
            proposito: ev.titulo,
            variables: ev.variables || [ev.variable, ev.secundaria].filter(Boolean),
            estado: sesion.completada ? 'completada' : (ev.nota ? 'hallazgo registrado' : 'fijada'),
          })) ?? [])
          : fase === 5
            ? [['respuesta', 'respuesta_directa'], ['evidencia', 'respaldo_evidencia'], ['limitaciones', 'limitaciones'], ['rigor', 'alcance_no_causal']].map(([k, k2], i) => ({
              id: `F5_B${i + 1}`,
              proposito: k,
              variables: [],
              estado: sesion.completada ? 'completada' : ((sesion.bloques?.[k] || sesion.borrador?.[k2] || '').trim() ? 'en_progreso' : 'pendiente'),
            }))
            : [];

    const pasos = subtareasF1 ??
      (fase >= 3 && subtareasF3?.length ? subtareasF3 : null) ??
      (fase === 3 && sesion.historial?.length ? sesion.historial.map((paso, i) => ({
        id: `OP${i + 1}`, proposito: `${paso.columna} · ${paso.accion}`, estado: 'aplicado', dependencias: [],
      })) : null) ??
      (tareasActuales.length ? tareasActuales : []);

    const prevFase = this.datos.fases[fase] || {};
    this.datos.fases[fase] = {
      ...prevFase,
      completada: Boolean(sesion.completada),
      motor: sesion.motor,
      nivel: sesion.motor?.nivel ?? sesion.nivel,
      resultado: sesion.resultado,
      version_rubrica: sesion.version_rubrica,
      seleccion: sesion.contexto,
      variables: sesion.variables,
      tratamientos: sesion.historial?.length,
      tareas_lightva: tareasActuales.length ? tareasActuales : prevFase.tareas_lightva,
      lightva: {
        activo: Boolean(sesion.plan_lightva || sesion.recomendacion || sesion.apoyo || subtareasF3?.length),
        origen: sesion.plan_lightva?.origen || sesion.origen_recomendacion || sesion.apoyo?.origen || null,
        nivel: sesion.plan_lightva?.nivel ?? sesion.apoyo?.grado ?? sesion.motor?.nivel ?? sesion.nivel ?? 1,
        intervencion: sesion.plan_lightva?.intervencion || sesion.apoyo?.mensaje || '',
        selecciones: fase === 5 ? (sesion.selecciones || []) : [],
        fases: Array.isArray(fasesLightVA) ? fasesLightVA : null,
        subtareas: (subtareasF1 || subtareasF3 || []).map(st => ({
          id: st.id,
          proposito: st.proposito,
          estado: st.estado || 'pendiente',
          dependencias: st.dependencias || [],
          habilidad: st.habilidad || (Array.isArray(st.criterios) ? st.criterios.join(', ') : ''),
          motivo_invalidacion: st.motivo_invalidacion,
          opportunity_id: st.opportunity_id || sesion.tarea || '',
        })),
        alternativas: sesion.plan_lightva?.alternativas || sesion.apoyo?.opciones || [],
        propuesta: sesion.plan_lightva?.propuesta || sesion.apoyo?.operacion || sesion.apoyo?.plan || null,
      },
      subtareas: pasos.map(({ id, proposito, estado, dependencias, motivo_invalidacion, habilidad }) =>
        ({ id, proposito, estado, dependencias: dependencias || [], motivo_invalidacion, habilidad })),
    };
    this.publicar();
  }
};

function iniciarVistaSeguimiento(vista) {
  const buscar = selector => vista.querySelector(selector);
  const mensaje = buscar('[data-conexion]');
  const id = new URLSearchParams(location.search).get('canal');
  if (!window.BroadcastChannel || !/^[0-9a-f]{32}$/.test(id || '')) {
    mensaje.textContent = 'Abre Seguimiento desde la pestaña donde estás usando SiGAD.';
    return;
  }
  const canal = new BroadcastChannel(`sigad-seguimiento-${id}`);
  const crear = (tag, texto) => {
    const nodo = document.createElement(tag);
    if (texto !== undefined) nodo.textContent = texto;
    return nodo;
  };
  const duracion = (inicio, hasta) => {
    const segundos = Math.max(0, Math.floor(((hasta ?? Date.now()) - inicio) / 1000));
    return [Math.floor(segundos / 3600), Math.floor(segundos / 60) % 60, segundos % 60]
      .map(n => String(n).padStart(2, '0')).join(':');
  };
  const porcentaje = new Intl.NumberFormat('es', { style: 'percent', maximumFractionDigits: 1 });
  const hora = new Intl.DateTimeFormat('es-CO', { timeStyle: 'medium', timeZone: 'America/Bogota' });
  const etiqueta = texto => texto.replaceAll('_', ' ').replace(/^./, letra => letra.toUpperCase());
  let datos, faseAnterior, desconectadoEn;
  function fila(lista, nombre, valor) {
    lista.append(crear('dt', nombre), crear('dd', valor));
  }
  function actualizarTiempo() {
    if (!datos) return;
    buscar('[data-tiempo-total]').textContent = duracion(datos.inicio, desconectadoEn);
    buscar('[data-tiempo-fase]').textContent = duracion(datos.desde, desconectadoEn);
  }
  function render() {
    const fase = datos.fase;
    const actual = datos.fases[fase] || {};
    const motor = actual.motor;
    const arbol = buscar('[data-ruta]');
    const anteriores = new Map(Array.from(arbol.querySelectorAll('details'), detalle => [detalle.dataset.fase, detalle.open]));
    arbol.replaceChildren();
    FASES_SEGUIMIENTO.forEach((nombre, indice) => {
      const numero = indice + 1, estado = datos.fases[numero];
      const detalle = crear('details');
      detalle.dataset.fase = String(numero);
      detalle.open = (numero === fase && fase !== faseAnterior) || (anteriores.get(String(numero)) ?? (numero === fase));
      const estadoTexto = numero === fase ? (estado?.completada ? 'Activa · completada' : 'Activa') :
        estado?.completada ? 'Completada' : estado ? 'Visitada' : 'Pendiente';
      const encabezado = crear('summary', nombre);
      encabezado.append(crear('small', estadoTexto));
      if (numero === fase) encabezado.setAttribute('aria-current', 'step');
      detalle.append(encabezado);
      if (estado?.tareas_lightva?.length || estado?.subtareas?.length) {
        const lista = crear('ol');
        const tareas = estado.tareas_lightva?.length ? estado.tareas_lightva : [];
        const subtareas = estado.subtareas || [];
        if (tareas.length) {
          tareas.forEach(t => {
            const item = crear('li');
            const vars = t.variables?.length ? ` · ${t.variables.join(', ')}` : '';
            item.append(crear('strong', `${t.id ? t.id + ' · ' : ''}${t.proposito}`), crear('small', `${etiqueta(t.estado || 'planificada')}${vars}`));
            const hijas = (t.subtareas?.length ? t.subtareas : (numero === 3 ? subtareas : []));
            if (hijas.length) {
              const subUl = crear('ul');
              subUl.className = 'lva-sublist';
              hijas.forEach(st => {
                const subLi = crear('li');
                const avance = st.motivo_invalidacion ? 'Invalidada' : etiqueta(st.estado || 'pendiente');
                subLi.append(crear('strong', `${st.id ? st.id + ' · ' : ''}${st.proposito}`), crear('small', `${avance}${st.habilidad ? ' · ' + st.habilidad : ''}`));
                subUl.append(subLi);
              });
              item.append(subUl);
            }
            lista.append(item);
          });
        } else {
          const nombres = new Map(subtareas.map(p => [p.id, p.proposito]));
          subtareas.forEach(paso => {
            const item = crear('li');
            const avance = paso.motivo_invalidacion ? 'Invalidada' : etiqueta(paso.estado || 'pendiente');
            item.append(crear('strong', paso.proposito), crear('small', `${avance}${paso.habilidad ? ' · ' + paso.habilidad : ''}`));
            if (paso.dependencias?.length) item.append(crear('p', `Depende de: ${paso.dependencias.map(id => nombres.get(id) || id).join(', ')}`));
            lista.append(item);
          });
        }
        detalle.append(lista);
      } else {
        detalle.append(crear('p', estado?.tratamientos != null ? `${estado.tratamientos} tratamientos registrados.` :
          estado ? 'Todavía no hay un plan de subtareas en esta fase.' : 'Todavía no se ha registrado actividad.'));
      }
      const nodo = crear('li');
      nodo.append(detalle);
      arbol.append(nodo);
    });
    faseAnterior = fase;

    const sesion = buscar('[data-sesion]');
    sesion.replaceChildren();
    fila(sesion, 'Fase', FASES_SEGUIMIENTO[fase - 1] || 'Preparando sesión');
    fila(sesion, 'Nivel de ayuda', NIVELES_SEGUIMIENTO[actual.nivel - 1] || 'Por definir');
    if (actual.completada) {
      const siguiente = NIVELES_SEGUIMIENTO[(motor?.siguiente_nivel ?? 0) - 1];
      if (siguiente) fila(sesion, 'Apoyo en la próxima tarea', siguiente);
    }
    fila(sesion, 'Tiempo transcurrido', '');
    sesion.lastElementChild.dataset.tiempoTotal = '';
    fila(sesion, 'Tiempo en esta fase', '');
    sesion.lastElementChild.dataset.tiempoFase = '';
    actualizarTiempo();
    if (actual.seleccion?.vista) fila(sesion, 'Vista', etiqueta(actual.seleccion.vista));
    const variables = actual.seleccion?.variables ?? actual.variables ?? [actual.seleccion?.variable, actual.seleccion?.secundaria].filter(Boolean);
    const nombresVars = Array.isArray(variables) ? variables.map(v => typeof v === 'string' ? v : v?.columna).filter(Boolean) : [];
    if (nombresVars.length) fila(sesion, 'Variables', nombresVars.join(', '));

    const lightvaBox = buscar('[data-lightva]');
    if (lightvaBox) {
      lightvaBox.replaceChildren();
      const lva = actual.lightva;
      const planRef = datos.plan_referencia || null;
      const goal = datos.goal || null;

      // 1. Primero: Goal confirmado + Plan objetivo de LightVA según el Goal
      const goalBlock = crear('div');
      goalBlock.className = 'lva-block';
      const goalTexto = planRef?.objetivo || goal?.pregunta || '';
      if (goalTexto) {
        goalBlock.append(crear('h3', 'Goal confirmado'), crear('p', goalTexto));
        const varsGoal = planRef?.variables_objetivo?.length ? planRef.variables_objetivo : (goal?.variables || []);
        const metaGoal = crear('div');
        metaGoal.className = 'lva-meta';
        if (varsGoal.length) {
          const bVars = crear('span', `Variables: ${varsGoal.join(', ')}`);
          bVars.className = 'lva-badge';
          metaGoal.append(bVars);
        }
        const nombresEnfoque = {
          evolucion: 'Evolución temporal', ciclicidad: 'Ciclos (Mes × Hora)', estacional: 'Estacionalidad',
          dispersion: 'Dispersión y correlación', comparacion: 'Comparar categorías',
          distribucion: 'Distribución e IQR', descriptivo: 'Descriptivo',
        };
        if (planRef?.enfoques_validos?.length) {
          const bEnf = crear('span', `Análisis válidos: ${planRef.enfoques_validos.map(e => nombresEnfoque[e] || etiqueta(e)).join(' · ')}`);
          bEnf.className = 'lva-badge ok';
          metaGoal.append(bEnf);
        }
        if (planRef?.requiere_fecha) {
          const bFecha = crear('span', 'Requiere unir fecha (datetime)');
          bFecha.className = 'lva-badge warn';
          metaGoal.append(bFecha);
        }
        if (metaGoal.childElementCount) goalBlock.append(metaGoal);
        lightvaBox.append(goalBlock);
      } else {
        goalBlock.append(crear('p', 'Aún no hay Goal confirmado en Fase 1. Al confirmarlo aparecerá aquí el plan objetivo de LightVA.'));
        lightvaBox.append(goalBlock);
      }

      const todasFases = lva?.fases || datos.fases[2]?.lightva?.fases || planRef?.fases_lightva || null;
      const evaluarTareaObjetivo = tarea => {
        const sel = datos.seleccion_f2 || {};
        const anSel = Array.isArray(sel.analisis) ? sel.analisis : [];
        const hist3 = datos.historial_f3 || [];
        const ev4 = datos.evidencias_f4 || [];
        const esTrampa = val => typeof val === 'string' && (val === 'causal' || val.startsWith('trampa_'));

        if (tarea.categoria === 'Analisis') {
          if (anSel.includes('causal')) return { estado: 'error', texto: '✕ Causalidad' };
          const enF4 = ev4.some(ev => {
            const v = (ev.vista || ev.tipo || '').toLowerCase();
            return v === tarea.clave
              || (tarea.clave === 'dispersion' && (v === 'relaciones' || v === 'relacion'))
              || ((tarea.clave === 'evolucion' || tarea.clave === 'estacional') && v === 'temporal');
          });
          if (enF4) return { estado: 'done', texto: '✓ Ejecutado F4' };
          if (anSel.includes(tarea.clave)) return { estado: 'done', texto: '✓ Correcto' };
          return { estado: 'pending', texto: 'Pendiente' };
        }
        const diagF3 = datos.diagnostico_optimo_f3 || {};
        if (tarea.clave === 'faltantes') {
          if (esTrampa(sel.faltantes)) return { estado: 'error', texto: '✕ Incorrecto' };
          const opNul = hist3.filter(h => ['mediana', 'media', 'moda', 'excluir_nulos', 'conservar'].includes(h.accion));
          if (opNul.length) {
            const ult = opNul[opNul.length - 1];
            const optN = diagF3[ult.columna]?.nulos_optimo;
            if (optN === 'mediana' && ult.accion === 'media') {
              return { estado: 'error', texto: '⚠ Media sesgada' };
            }
            return { estado: 'done', texto: optN && ult.accion === optN ? '✓ Óptimo F3' : '✓ Aplicado F3' };
          }
          if (sel.faltantes && (!tarea.esperado || sel.faltantes === tarea.esperado)) {
            return { estado: 'done', texto: '✓ Correcto' };
          }
          return { estado: 'pending', texto: 'Pendiente' };
        }
        if (tarea.clave === 'atipicos') {
          if (esTrampa(sel.atipicos)) return { estado: 'error', texto: '✕ Incorrecto' };
          const opAt = hist3.filter(h => ['conservar', 'limitar_iqr', 'winsorizar', 'log1p', 'excluir_atipicos'].includes(h.accion));
          if (opAt.length) {
            const ult = opAt[opAt.length - 1];
            const infoA = diagF3[ult.columna];
            if (ult.accion === 'excluir_atipicos' && (infoA?.pct_en_secuencia ?? 0) >= 50) {
              return { estado: 'error', texto: '✕ Borra episodios' };
            }
            return { estado: 'done', texto: infoA?.atipicos_optimo === ult.accion ? '✓ Óptimo F3' : '✓ Aplicado F3' };
          }
          if (sel.atipicos && (!tarea.esperado || sel.atipicos === tarea.esperado)) {
            return { estado: 'done', texto: '✓ Correcto' };
          }
          return { estado: 'pending', texto: 'Pendiente' };
        }
        if (tarea.clave === 'fecha') {
          if (esTrampa(sel.escalas)) return { estado: 'error', texto: '✕ Incorrecto' };
          if (hist3.some(h => h.accion === 'construir_fecha')) return { estado: 'done', texto: '✓ Aplicado F3' };
          if (sel.escalas && (!tarea.esperado || sel.escalas === tarea.esperado)) {
            return { estado: 'done', texto: '✓ Correcto' };
          }
          return { estado: 'pending', texto: 'Pendiente' };
        }
        if (tarea.clave === 'escalas') {
          if (esTrampa(sel.escalas)) return { estado: 'error', texto: '✕ Incorrecto' };
          if (hist3.some(h => ['normalizar', 'estandarizar', 'log1p', 'conservar_unidades'].includes(h.accion))) {
            return { estado: 'done', texto: '✓ Aplicado F3' };
          }
          if (sel.escalas && (!tarea.esperado || sel.escalas === tarea.esperado)) {
            return { estado: 'done', texto: '✓ Correcto' };
          }
          return { estado: 'pending', texto: 'Pendiente' };
        }
        return { estado: 'pending', texto: 'Pendiente' };
      };

      if (planRef?.tareas_objetivo?.length) {
        const blk = crear('div');
        blk.className = 'lva-block';
        const estados = planRef.tareas_objetivo.map(t => ({ tarea: t, res: evaluarTareaObjetivo(t) }));
        const cumplidas = estados.filter(x => x.res.estado === 'done').length;
        const headRow = crear('div');
        headRow.className = 'lva-task-header';
        headRow.append(crear('h3', 'Checklist del mejor plan LightVA (en vivo)'));
        const score = crear('span', `${cumplidas} / ${estados.length} cumplidas`);
        score.className = 'lva-badge ' + (cumplidas === estados.length ? 'ok' : '');
        headRow.append(score);
        blk.append(headRow);

        const grid = crear('div');
        grid.className = 'lva-task-grid';
        estados.forEach(({ tarea, res }) => {
          const card = crear('div');
          card.className = 'lva-task-card' + (res.estado === 'done' ? ' is-done' : res.estado === 'error' ? ' is-error' : '');
          const top = crear('div');
          top.className = 'lva-task-card-top';
          const tagCat = crear('span', tarea.categoria);
          tagCat.className = 'lva-task-cat';
          const tagEst = crear('span', res.texto);
          tagEst.className = 'lva-task-state';
          top.append(tagCat, tagEst);
          card.append(top, crear('strong', tarea.titulo));
          if (tarea.variables?.length) {
            card.append(crear('small', tarea.variables.join(', ')));
          }
          grid.append(card);
        });
        blk.append(grid);
        if (datos.diagnostico_optimo_f3 && Object.keys(datos.diagnostico_optimo_f3).length) {
          const optBox = crear('div');
          optBox.className = 'lva-meta';
          Object.entries(datos.diagnostico_optimo_f3).forEach(([col, info]) => {
            const partes = [];
            if (info.nulos_optimo) partes.push(`Nulos óptimo: ${info.nulos_optimo}`);
            if (info.atipicos_optimo) {
              const sec = info.pct_en_secuencia != null ? ` (${info.pct_en_secuencia}% secuencia)` : '';
              partes.push(`Atípicos óptimo: ${info.atipicos_optimo}${sec}`);
            }
            if (partes.length) {
              const bOpt = crear('span', `${col} → ${partes.join(' · ')}`);
              bOpt.className = 'lva-badge ok';
              optBox.append(bOpt);
            }
          });
          if (optBox.childElementCount) blk.append(optBox);
        }
        lightvaBox.append(blk);
      } else if (Array.isArray(todasFases) && todasFases.length) {
        const blk = crear('div');
        blk.className = 'lva-block';
        blk.append(crear('h3', 'Plan completo LightVA (F3–F5)'));
        const ol = crear('ol');
        ol.className = 'lva-list';
        todasFases.forEach(f => {
          (f.tareas || []).forEach(t => {
            const li = crear('li');
            const vars = t.variables?.length ? ` · Variables: ${t.variables.join(', ')}` : '';
            li.append(crear('strong', `[F${f.numero} · ${f.nombre || ''}] ${t.id || ''} — ${t.accion || ''}`),
              crear('small', `${t.justificacion || ''}${vars}`));
            ol.append(li);
          });
        });
        blk.append(ol);
        lightvaBox.append(blk);
      }

      const meta = crear('div');
      meta.className = 'lva-meta';
      const nivelActual = lva?.nivel ?? actual.nivel ?? 1;
      const badgeNivel = crear('span', `Nivel actual L${nivelActual} · ${NIVELES_SEGUIMIENTO[nivelActual - 1] || 'Autónomo'}`);
      badgeNivel.className = 'lva-badge';
      meta.append(badgeNivel);
      if (lva?.origen) {
        const badgeOrigen = crear('span', lva.origen === 'local' ? 'Respaldo local' : 'LightVA (LLM)');
        badgeOrigen.className = 'lva-badge ok';
        meta.append(badgeOrigen);
      }
      lightvaBox.append(meta);
      if (lva?.intervencion) lightvaBox.append(crear('p', lva.intervencion));
      if (fase === 5 && lva?.selecciones?.length) {
        const nombres = {conclusion: 'Conclusión completa', respuesta_directa: 'Respuesta', respaldo_evidencia: 'Cifras',
          limitaciones: 'Límite', alcance_no_causal: 'Alcance'};
        lightvaBox.append(crear('h3', 'Selecciones de tarjetas'));
        for (const intento of lva.selecciones) {
          const detalle = crear('details');
          detalle.append(crear('summary', nombres[intento.bloque] + ' · intento ' + intento.intento +
            ' · ' + 'ABCD'[intento.indice] + ' · ' + (intento.acierto ? 'Correcta' : intento.error)));
          intento.opciones.forEach((texto, i) => detalle.append(crear('p',
            (i === intento.indice ? 'Elegida · ' : '') + (i === intento.correcta ? 'Correcta · ' : '') +
            'ABCD'[i] + ' · ' + (typeof texto === 'string' ? texto : Object.values(texto).join(' ')))));
          lightvaBox.append(detalle);
        }
      }

      if (lva?.subtareas?.length) {
        const blk = crear('div');
        blk.className = 'lva-block';
        blk.append(crear('h3', `Subtareas activas en ${FASES_SEGUIMIENTO[fase - 1] || 'esta fase'} (heredan opportunity_id)`));
        const ol = crear('ol');
        ol.className = 'lva-list';
        lva.subtareas.forEach(st => {
          const li = crear('li');
          const estadoTxt = st.motivo_invalidacion ? 'Invalidada' : etiqueta(st.estado || 'pendiente');
          const badge = crear('span', estadoTxt);
          badge.className = 'lva-badge ' + (st.estado === 'completada' ? 'ok' : st.motivo_invalidacion ? 'warn' : '');
          li.append(crear('strong', `${st.id ? st.id + ' · ' : ''}${st.proposito}`), badge);
          const extra = [st.habilidad ? `Habilidad: ${st.habilidad}` : '', st.dependencias?.length ? `Depende de: ${st.dependencias.join(', ')}` : ''].filter(Boolean).join(' · ');
          if (extra) li.append(crear('small', extra));
          ol.append(li);
        });
        blk.append(ol);
        lightvaBox.append(blk);
      }

      if (lva?.alternativas?.length) {
        const blk = crear('div');
        blk.className = 'lva-block';
        blk.append(crear('h3', 'Alternativas generadas (L3 · Dirigir)'));
        const ol = crear('ol');
        ol.className = 'lva-list';
        lva.alternativas.forEach((op, idx) => {
          const li = crear('li');
          const titulo = op.titulo || op.texto || `Alternativa ${idx + 1}`;
          const detalleTxt = op.riesgo || op.explicacion || (op.pasos ? op.pasos.map(p => p.accion || `${p.columna}: ${p.accion}`).join(' → ') : '');
          li.append(crear('strong', titulo));
          if (detalleTxt) li.append(crear('small', detalleTxt));
          ol.append(li);
        });
        blk.append(ol);
        lightvaBox.append(blk);
      }

      if (lva?.propuesta) {
        const blk = crear('div');
        blk.className = 'lva-block';
        blk.append(crear('h3', 'Propuesta prescrita (L4 · Prescribir)'));
        const p = lva.propuesta;
        if (p.columna && p.accion) {
          blk.append(crear('p', `${p.columna} · ${p.accion} — ${p.justificacion || ''}`));
        } else if (p.texto) {
          blk.append(crear('p', `${p.texto} — ${p.explicacion || ''}`));
        } else if (p.pasos) {
          const ol = crear('ol');
          ol.className = 'lva-list';
          p.pasos.forEach(paso => {
            const li = crear('li');
            li.append(crear('strong', paso.accion), crear('small', (paso.variables || []).join(', ')));
            ol.append(li);
          });
          blk.append(ol);
        }
        lightvaBox.append(blk);
      }

      if (!lva?.activo && !todasFases?.length && !planRef?.tareas_objetivo?.length) {
        lightvaBox.append(crear('p', 'Al confirmar tu Goal en Fase 1, aquí aparecerá en vivo el plan de LightVA con cada tarea.'));
      }
    }

    const nombreCriterio = clave => ['fase4-v2-hallazgos', 'fase4-v3-hallazgos'].includes(actual.version_rubrica)
      ? ({ seleccion: 'Pertinencia analítica', supuestos: 'Identificación de patrones',
          lectura: 'Sustento cuantitativo', coherencia: 'Interpretación crítica' }[clave] || etiqueta(clave))
      : etiqueta(clave);
    const dominio = buscar('[data-dominio]');
    dominio.replaceChildren();
    if (motor?.habilidades) {
      Object.entries(motor.habilidades).forEach(([habilidad, dato]) => {
        const fila = crear('div');
        const barra = crear('progress');
        barra.max = 1;
        barra.value = dato.probabilidad;
        barra.setAttribute('aria-label', nombreCriterio(habilidad));
        fila.append(crear('span', nombreCriterio(habilidad)), barra,
          crear('strong', porcentaje.format(dato.probabilidad)),
          crear('small', `${dato.tareas_correctas} tareas correctas`));
        dominio.append(fila);
      });
      dominio.append(crear('p', `Umbral del motor: ${porcentaje.format(motor.umbral)} · mínimo ${motor.evidencia_minima} tareas distintas.`));
    } else {
      dominio.append(crear('p', 'Esta fase todavía no reporta estimaciones BKT.'));
    }
    const evaluacion = buscar('[data-evaluacion]');
    evaluacion.replaceChildren();
    const resultado = actual.resultado;
    if (resultado?.feedback) evaluacion.append(crear('p', resultado.feedback));
    if (resultado?.criterios) {
      const criterios = crear('dl');
      Object.entries(resultado.criterios).forEach(([nombre, criterio]) => {
        const nota = criterio.puntuacion === null ? 'N/A' : `${criterio.puntuacion}/2`;
        fila(criterios, nombreCriterio(nombre), `${nota} · ${criterio.explicacion}`);
      });
      evaluacion.append(criterios);
    } else if (!resultado?.feedback) {
      evaluacion.append(crear('p', 'Aún no hay una evaluación registrada en esta fase.'));
    }

    const dataset = buscar('[data-dataset]');
    const abierto = dataset.querySelector('details')?.open || false;
    dataset.replaceChildren();
    if (datos.dataset) {
      const p = datos.dataset;
      const resumen = crear('dl');
      fila(resumen, 'Filas', p.filas.toLocaleString('es-CO'));
      if (p.temporal?.inicio && p.temporal?.fin) fila(resumen, 'Cobertura', `${p.temporal.inicio.slice(0, 10)} a ${p.temporal.fin.slice(0, 10)}`);
      const columnas = crear('details');
      columnas.open = abierto;
      columnas.append(crear('summary', `Ver ${p.variables.length} columnas y sus faltantes`));
      const lista = crear('dl');
      p.variables.forEach(v => fila(lista, v.columna, `${v.nombre} · ${v.faltantes} faltantes`));
      columnas.append(lista);
      dataset.append(resumen, columnas);
    } else dataset.append(crear('p', 'Los metadatos estarán disponibles al cargar el dataset.'));
    const actividad = buscar('[data-actividad]');
    actividad.replaceChildren(...[...datos.eventos].reverse().map(({ texto, instante }) =>
      crear('li', `${hora.format(instante)} · ${texto}`)));
  }
  canal.onmessage = ({ data }) => {
    if (data?.tipo === 'estado') {
      datos = data.datos;
      desconectadoEn = undefined;
      mensaje.textContent = 'Conectado a la actividad de SiGAD';
      render();
    } else if (data?.tipo === 'desconexion') {
      desconectadoEn = Date.now();
      mensaje.textContent = 'Actividad desconectada. Se muestra el último estado recibido.';
    }
  };
  canal.postMessage({ tipo: 'solicitar' });
  setInterval(actualizarTiempo, 1000);
}

const vistaSeguimiento = document.querySelector('[data-seguimiento]');
if (vistaSeguimiento) iniciarVistaSeguimiento(vistaSeguimiento);
