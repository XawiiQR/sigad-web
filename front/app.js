const API_BASE = '';
const PRACTICA = location.pathname;
let APP_MODE, PARTICIPANT_ID;
window.SIGAD_API_BASE = '';
let apiBase = API_BASE;
const state = { level: 1, history: [], phase1Objective: '', phase2Plan: null };
const $ = (selector) => document.querySelector(selector);
const conversation = $('#conversation');
const interaction = $('#interaction');
let faseActual = 0, segundos = 0, ultimaActividad = Date.now();
const leyendoContexto = () => $('#contexto').open;
function guardarTiempo(fase = leyendoContexto() ? 0 : faseActual) {
  if (!segundos) return;
  const body = JSON.stringify({codigo: PARTICIPANT_ID, fase, segundos});
  segundos = 0;
  return fetch('/api/actividad', {method:'POST', headers:{'Content-Type':'application/json','X-SiGAD-Practica':PRACTICA}, body, keepalive:true});
}

function entrar(fase) {
  guardarTiempo();
  faseActual = fase;
  ultimaActividad = Date.now();
}
for (const evento of ['pointerdown','keydown','wheel','touchstart']) {
  window.addEventListener(evento, () => { ultimaActividad = Date.now(); }, {passive:true});
}
setInterval(() => {
  if ((faseActual || leyendoContexto()) && document.hasFocus() && !document.hidden && Date.now()-ultimaActividad < 60000) {
    if (++segundos >= 30) guardarTiempo();
  }
}, 1000);
document.addEventListener('visibilitychange', () => { if (document.hidden) guardarTiempo(); });

async function api(path, options = {}) {
  const mergedHeaders = {
    'Content-Type': 'application/json',
    'X-SiGAD-Mode': APP_MODE,
    'X-SiGAD-Participant': PARTICIPANT_ID,
    ...(options.headers || {}),
    'X-SiGAD-Practica': PRACTICA,
  };
  const requestOptions = { ...options, headers: mergedHeaders };
  let response = await fetch(`${apiBase}${path}`, requestOptions);
  if (response.status === 401) throw Error('La sesión caducó. Consulta al investigador antes de recargar.');
  const data = await response.json();
  if (!response.ok) { const error = new Error(data.error || 'No se pudo completar la solicitud.'); error.status = response.status; throw error; }
  return data;
}

function addMessage(title, text, kind = 'system') {
  const card = document.createElement('article');
  card.className = `message ${kind}`;
  card.innerHTML = `<h3>${title}</h3><p></p>`;
  card.querySelector('p').textContent = text;
  conversation.append(card);
  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function addHistory(label) {
  state.history.push({ time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), label });
  const item = document.createElement('li');
  item.textContent = state.history.at(-1).time + ' — ' + label;
  $('#history').append(item);
}

function setLevel(level) {
  state.level = level;
  document.querySelectorAll('.levels li').forEach((item) => item.classList.toggle('active', Number(item.dataset.level) === level));
}

function setScreen(title, sectionTitle, description) {
  window.phase2Controller?.destroy();
  window.phase1Controller?.resize?.disconnect();
  window.phase1Controller?.stopClock?.();
  conversation.classList.remove('phase1-host','f3-host','f4-host','f5-host','f4-nivel-autonomo');
  $('#timer').hidden = false;
  conversation.innerHTML = '';
  interaction.innerHTML = '';
  $('.sidebar h1').textContent = sectionTitle;
  $('.sidebar-copy').textContent = description;
  $('.topbar h2').textContent = title;
  document.title = `${sectionTitle} | Data Tutor`;
}

async function startPhase2() {
  setScreen('Planifica tu investigación', 'Plan', 'Revisa y confirma las tareas de Datos, Análisis y Conclusión.');
  entrar(2);
  $('#timer').hidden = true;
  $('#session-status').textContent = 'Cargando plan…';
  window.phase2Controller = new SigadPhase2(conversation, interaction, api, {
    onState: session => {
      setLevel(session.motor.nivel);
      $('#session-status').textContent = session.completada ? 'Plan confirmado' : session.motor.nombre_nivel;
    },
    onHistory: addHistory,
    onData: startPhase3,
    onFinish: plan => {
      state.phase2Plan = plan;
      sessionStorage.setItem('sigad_fase2_plan', JSON.stringify(plan));
    },
    onBack: () => restartPhase1().catch(error => addMessage('No se pudo abrir la fase 1', error.message, 'warning')),
  });
  try { await window.phase2Controller.mount(); }
  catch (error) {
    addMessage('No se pudo iniciar la fase 2', error.message, 'warning');
    const retry = document.createElement('button'); retry.textContent = 'Reintentar';
    retry.addEventListener('click', startPhase2); interaction.append(retry);
    const back = document.createElement('button'); back.textContent = 'Volver a la fase 1';
    back.addEventListener('click', restartPhase1); interaction.append(back);
  }
}

async function startPhase3(origin) {
  sessionStorage.setItem('sigad_fase2_sesion', origin);
  setScreen('Prepara tus datos para el análisis', 'Datos', 'Decide, comprueba y aplica la preparación de tus datos.');
  entrar(3);
  $('#timer').hidden = true;
  window.phase3Controller = new SigadPhase3(conversation, api, origin, s => {
    setLevel(s.motor?.nivel ?? s.nivel);
    $('#session-status').textContent = s.completada
      ? 'Dataset preparado · v' + s.dataset_version
      : (s.motor?.nombre_nivel || 'Preparación') + ' · ' + s.historial.length + ' tratamientos';
  }, startPhase4, APP_MODE);
  try { await window.phase3Controller.mount(); }
  catch (error) {
    addMessage('No se pudo abrir la fase 3', error.message, 'warning');
    interaction.append(Object.assign(document.createElement('button'), { textContent: 'Volver al plan', onclick: startPhase2 }));
  }
}

async function startPhase4(originF3) {
  sessionStorage.setItem('sigad_fase3_sesion', originF3);
  setScreen('Analiza tus datos preparados', 'Análisis', 'Explora los gráficos y registra hallazgos que respondan a tu pregunta.');
  entrar(4);
  $('#timer').hidden = true;
  window.phase4Controller = new SigadPhase4(conversation, api, originF3, {
    mode: APP_MODE,
    onState: s => {
      setLevel(s.motor?.nivel ?? s.nivel);
      $('#session-status').textContent = s.completada
        ? 'Evidencia confirmada · v' + s.analysis_version
        : (s.motor?.nombre_nivel || 'Análisis') + ' · ' + (s.evidencias?.length || 0) + ' evidencias';
    },
    onConclusion: startPhase5,
    onHistory: addHistory,
    onBack: () => startPhase3(window.phase3Controller?.origin || sessionStorage.getItem('sigad_fase2_sesion'))
  });
  try { await window.phase4Controller.mount(); }
  catch (error) {
    addMessage('No se pudo abrir la fase 4', error.message, 'warning');
    interaction.append(Object.assign(document.createElement('button'), { textContent: 'Volver a Datos', onclick: () => startPhase3(window.phase3Controller?.origin || sessionStorage.getItem('sigad_fase2_sesion')) }));
  }
}

async function startPhase5(originF4) {
  setScreen('Construye tu conclusión', 'Conclusión', 'Responde tu pregunta, muestra tus cifras y explica hasta dónde llega tu respuesta.');
  entrar(5);
  $('#timer').hidden = true;
  window.phase5Controller = new SigadPhase5(conversation, api, originF4, {
    mode: APP_MODE,
    onState: s => {
      setLevel(s.motor?.nivel ?? s.nivel);
      $('#session-status').textContent = s.completada
        ? 'Ciclo PPDAC completado'
        : (s.motor?.nombre_nivel || 'Conclusión');
    },
    onHistory: addHistory,
    onFinish: () => $('#vinculo').showModal(),
    onBack: () => startPhase4(window.phase4Controller?.originF3 || sessionStorage.getItem('sigad_fase3_sesion'))
  });
  try { await window.phase5Controller.mount(); }
  catch (error) {
    addMessage('No se pudo abrir la fase 5', error.message, 'warning');
    interaction.append(Object.assign(document.createElement('button'), { textContent: 'Volver a Análisis', onclick: () => startPhase4(window.phase4Controller?.originF3 || sessionStorage.getItem('sigad_fase3_sesion')) }));
  }
}

async function restartPhase1() {
  state.phase1Objective = '';
  state.phase2Plan = null;
  sessionStorage.removeItem('sigad_fase2_plan');
  setScreen('Explora tus datos y define una pregunta', 'Problema', 'Observa los datos, descubre un patrón y formula una pregunta que puedas analizar.');
  entrar(1);
  $('#timer').hidden = true;
  $('#session-status').textContent = 'Cargando exploración…';
  window.phase1Controller = new SigadPhase1(conversation, api, {
    perfilInicial: state.perfilInicial,
    onState: (session) => {
      setLevel(session.motor.nivel);
      $('#session-status').textContent = session.completada ? 'Pregunta justificada' : session.motor.nombre_nivel;
    },
    onHistory: addHistory,
    onFinish: (objetivo) => {
      state.phase1Objective = objetivo.pregunta;
      state.phase1Context = objetivo;
      sessionStorage.setItem('sigad_fase1_objetivo', JSON.stringify(objetivo));
      startPhase2();
    },
  });
  state.perfilInicial = null;
  await window.phase1Controller.mount();
}

async function init() {
  configurarEntrega($('#vinculo'), async dni => {
    await guardarTiempo();
    const informe = await window.phase5Controller.prepararInforme();
    await api('/api/vincular', {method:'POST', body:JSON.stringify({codigo:PARTICIPANT_ID, dni})});
    faseActual = 0;
    segundos = 0;
    sessionStorage.clear();
    return informe;
  });
  const params = new URLSearchParams(location.search);
  const pedirNueva = params.get('nueva') === '1';
  if (pedirNueva) {
    sessionStorage.clear();
    history.replaceState(null, '', PRACTICA);
  }
  await api('/api/iniciar',{method:'POST',body:JSON.stringify({ruta:PRACTICA, ...(pedirNueva ? {nueva: true} : {})})});
  const info = await api('/api/mi-sesion');
  if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') {
    let btnNueva = $('#btn-nueva-local');
    if (!btnNueva) {
      btnNueva = document.createElement('button');
      btnNueva.id = 'btn-nueva-local';
      btnNueva.type = 'button';
      btnNueva.textContent = '↻ Nueva sesión local';
      btnNueva.title = 'Reinicia desde Fase 1 Nivel 1 sin borrar cookies manualmente';
      Object.assign(btnNueva.style, {
        padding: '5px 10px', fontSize: '12px', fontWeight: '700',
        background: '#ffffff', color: '#0f766e', border: '1px solid #99f6e4',
        borderRadius: '8px', cursor: 'pointer', boxShadow: '0 1px 3px rgba(0,0,0,.08)',
      });
      btnNueva.onclick = () => { location.href = `${PRACTICA}?nueva=1`; };
      $('#barra-datos').append(btnNueva);
    }
  }
  PARTICIPANT_ID = info.codigo;
  APP_MODE = info.modo;
  window.SIGAD_CONFIG = {modo: APP_MODE, participant_id: PARTICIPANT_ID};
  if (APP_MODE === 'control') document.querySelectorAll('.levels li:not([data-level="1"])').forEach(el=>el.remove());
  if (sessionStorage.getItem('sigad_participant_id') !== info.codigo) sessionStorage.clear();
  sessionStorage.setItem('sigad_participant_id', info.codigo);
  for (let i=1; i<=5; i++) {
    const key = 'sigad_fase' + i + '_sesion';
    if (info.tokens[i]) sessionStorage.setItem(key, info.tokens[i]);
    else sessionStorage.removeItem(key);
  }
  $('#history-toggle').addEventListener('click', () => $('#history').classList.toggle('is-hidden'));
  if (info.contexto) {
    const presentar = prepararContexto(info.contexto);
    if (!Object.keys(info.tokens).length) {
      // Solo datos del CSV. La sesión de F1 comienza cuando termina la lectura.
      state.perfilInicial = api('/api/fase1/perfil').catch(() => null);
      await presentar();
    }
  }
  if (info.fase === 5) return startPhase5(info.tokens[4]);
  if (info.fase === 4) return startPhase4(info.tokens[3]);
  if (info.fase === 3) return startPhase3(info.tokens[2]);
  if (info.fase === 2) return startPhase2();
  return restartPhase1();
}

init().catch(error => addMessage('No se pudo iniciar', error.message, 'warning'));
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
