'use strict';
const el = id => document.getElementById(id);
const formulario = form => Object.fromEntries(new FormData(form));
function nodo(tag, texto) {
  const n = document.createElement(tag);
  if (texto != null) n.textContent = texto;
  return n;
}
function mensaje(texto, error=false) {
  el('mensaje').classList.toggle('error', error);
  el('mensaje').textContent = texto;
}
async function api(ruta, datos) {
  const r = await fetch('/api/' + ruta, datos ? {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(datos)
  } : {});
  if (r.status === 403 && ruta.startsWith('admin/')) location.reload();
  const resultado = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(resultado.error || 'No se pudo guardar. Revisa el estado del servidor.');
  return resultado;
}
function ejecutar(control, tarea) {
  const boton = control.tagName === 'FORM' ? control.querySelector('button') : control;
  control[control.tagName === 'FORM' ? 'onsubmit' : 'onclick'] = async e => {
    e.preventDefault();
    if (boton.disabled) return;
    boton.disabled = true;
    mensaje('');
    try { await tarea(); }
    catch (err) { mensaje(err.message, true); }
    finally { boton.disabled = false; }
  };
}
if (el('ingreso')) {
  const admin = location.pathname === '/investigador';
  if (admin) {
    document.querySelector('h1').textContent = 'Panel del investigador';
    el('orientacion').textContent = 'Ingresa con la clave privada del estudio.';
    el('participante').hidden = true;
    el('participante').style.display = 'none';
    el('ingreso').elements.codigo.value = 'ADMIN';
    el('cambiar').href = '/';
    el('cambiar').textContent = 'Acceso de participantes';
  }
  ejecutar(el('ingreso'), async () => {
    const r = await api('ingreso', formulario(el('ingreso')));
    sessionStorage.clear();
    location.replace(r.destino);
  });
} else {
  const nombres = {perfil:'Perfil', mini_vlat:'Mini-VLAT', quiz1:'Quiz 1', quiz2:'Quiz 2', pretest:'Pretest', postest:'Postest',
    transferencia:'Transferencia', sus:'SUS', nasa_tlx:'NASA-TLX', guiado:'Calidad del guiado', entrevista:'Entrevista'};
  const fecha = new Date();
  el('prueba').elements.fecha.value = new Date(+fecha-fecha.getTimezoneOffset()*60000).toISOString().slice(0,16);
  const mostrarClaves = lista => {
    el('claves').hidden = false;
    el('claves').querySelector('pre').textContent = 'codigo,clave,secuencia\n' +
      lista.map(p => [p.codigo,p.clave,p.secuencia].join(',')).join('\n');
  };
  el('ocultar').onclick = () => {
    el('claves').hidden = true;
    el('claves').querySelector('pre').textContent = '';
  };
  el('guardar').onclick = () => {
    const a = nodo('a');
    a.href = URL.createObjectURL(new Blob([el('claves').querySelector('pre').textContent],{type:'text/csv'}));
    a.download = 'accesos-privados.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  async function cambiar(p,campo,valor) {
    try {
      const r = await api('admin/cambiar',{codigo:p.codigo,campo,valor});
      if (r.clave) mostrarClaves([{...p,clave:r.clave}]);
      mensaje(p.codigo + ' actualizado.');
    } finally { await cargar(); }
  }
  function selector(p,campo,valores) {
    const s = nodo('select');
    s.setAttribute('aria-label',campo+' '+p.codigo);
    for (const [k,v] of Object.entries(valores)) s.add(new Option(v,k));
    s.value = p[campo];
    s.disabled = campo === 'grupo' && p.fase > 0;
    s.onchange = async () => {
      s.disabled = true;
      try { await cambiar(p,campo,campo==='jornada'?Number(s.value):s.value); }
      catch(e) { mensaje(e.message,true); }
    };
    return s;
  }
  async function cargar() {
    const {personas,instrumentos} = await api('admin/panel');
    el('resumen').textContent = personas.length+' códigos · ' +
      personas.filter(p=>p.grupo==='entrenamiento').length+' con ayuda adaptativa · ' +
      personas.filter(p=>p.grupo==='control').length+' sin ayuda (L1) · ' +
      personas.filter(p=>p.grupo==='pendiente').length+' pendientes';
    for(const s of document.querySelectorAll('select[name=instrumento]')) {
      if(!s.length) for(const k of instrumentos) s.add(new Option(nombres[k],k));
    }
    const codigos = el('prueba').elements.codigo;
    const anterior = codigos.value;
    codigos.replaceChildren(new Option('Elegir',''));
    el('personas').replaceChildren();
    for (const p of personas) {
      codigos.add(new Option(p.codigo,p.codigo));
      const tr = nodo('tr');
      const agregar = valor => {const td=nodo('td');td.append(valor);tr.append(td);};
      agregar(p.codigo);
      agregar(p.secuencia);
      agregar(selector(p,'grupo',{pendiente:'Pendiente',entrenamiento:'SiGAD con ayuda',control:'SiGAD sin ayuda · L1'}));
      agregar(selector(p,'jornada',{1:'J1',2:'J2'}));
      const progreso = nodo('details');
      progreso.append(nodo('summary',p.fase ? 'Fase '+p.fase : 'Sin iniciar'));
      progreso.append(nodo('div','Tiempo activo estimado: '+Math.floor(p.segundos_activos/60)+' min '+(p.segundos_activos%60)+' s'));
      for(const a of p.avances) progreso.append(nodo('div','F'+a.fase+' · N'+a.nivel+(a.completa?' · Completada':'')));
      const trazas = nodo('a','Descargar trazas');
      trazas.href = '/api/admin/exportar/trazas?codigo='+encodeURIComponent(p.codigo);
      progreso.append(trazas);
      agregar(progreso);
      agregar(p.ultimo ? new Date(p.ultimo).toLocaleString('es-PE') : '—');
      const pruebas = nodo('details');
      pruebas.append(nodo('summary',p.pruebas.length+' registros'));
      for (const r of p.pruebas) pruebas.append(nodo('div',nombres[r.instrumento]+' '+r.forma+' · '+r.fecha.replace('T',' ')+(r.puntaje==null?'':' · '+r.puntaje+'/'+r.maximo)));
      agregar(pruebas);
      const acciones=nodo('div');
      const estado=nodo('button',p.activa?'Pausar':'Activar');
      const reset=nodo('button','Nueva clave');
      estado.className=reset.className='sec';
      ejecutar(estado,()=>cambiar(p,'activa',p.activa?0:1));
      ejecutar(reset,()=>confirm('¿Invalidar la clave anterior de '+p.codigo+'?') && cambiar(p,'clave','nueva'));
      acciones.append(estado,reset);
      agregar(acciones);
      el('personas').append(tr);
    }
    codigos.value=anterior;
  }
  ejecutar(el('crear'), async () => {
    const cantidad = Number(el('crear').elements.cantidad.value);
    if (!confirm('¿Generar '+cantidad+' accesos nuevos?')) return;
    mostrarClaves((await api('admin/crear',{cantidad})).credenciales);
    await cargar();
  });
  ejecutar(el('actualizar'),cargar);
  ejecutar(el('salir'), async () => {
    await api('salir',{});
    location.replace('/investigador');
  });
  for(const id of ['prueba','importar']) ejecutar(el(id),async ()=>{
    const datos = formulario(el(id));
    const lote = id==='prueba' ? {filas:[datos]} : {...datos,csv:await el('archivo').files[0].text()};
    const r = await api('admin/pruebas',lote);
    mensaje('Registros guardados: '+r.total);
    await cargar();
  });
  cargar().catch(e=>mensaje(e.message,true));
}
window.addEventListener('pageshow',e=>{if(e.persisted) location.reload();});
