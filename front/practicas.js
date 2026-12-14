'use strict';
const campo = id => document.getElementById(id);
for (const ruta of ['con-ayuda','sin-ayuda','oe1']) {
  campo(ruta).value = location.origin + '/' + ruta;
  campo(ruta).onclick = e => e.target.select();
}
let seleccion = null;
let consulta = 0;
const nombres = ['Problema','Plan','Datos','Análisis','Conclusión'];
async function verSeguimiento(p) {
  seleccion = p.codigo;
  const turno = ++consulta;
  const detalle = campo('detalle');
  detalle.hidden = false;
  detalle.replaceChildren();
  function escribir(tag, texto) {
    const el = document.createElement(tag);
    el.textContent = texto;
    detalle.append(el);
    return el;
  }
  escribir('h2', 'Seguimiento · '+(p.alias_test || p.codigo));
  escribir('p', p.ultimo ? 'Último registro · '+new Date(p.ultimo).toLocaleString('es-PE') : 'Sin actividad registrada');
  const lista = escribir('ol','');
  nombres.forEach((nombre,i)=>{
    const fase=p.avances.find(a=>a.fase===i+1);
    const item=document.createElement('li');
    item.textContent=nombre+' · '+(fase ? (fase.completa?'Completada':'En curso')+' · L'+fase.nivel : 'Sin iniciar');
    lista.append(item);
  });
  const estado=escribir('p','Consultando trazas…');
  try {
    const r=await fetch('/api/admin/exportar/trazas?codigo='+encodeURIComponent(p.codigo));
    if(r.status===403) return location.reload();
    if(!r.ok) throw Error();
    const trazas=await r.json();
    if(turno!==consulta) return;
    const ultimas=new Map();
    for(const t of trazas) if(t.event_type==='response_evaluated' && t.skill_id) ultimas.set(t.skill_id,t);
    estado.textContent=trazas.length+' eventos de trazabilidad · '+ultimas.size+' habilidades evaluadas';
    if(!ultimas.size) return;
    escribir('h3','Última evaluación por habilidad');
    const tabla=escribir('div','').appendChild(document.createElement('table'));
    tabla.parentElement.className='tabla';
    const cabecera=tabla.createTHead().insertRow();
    for(const titulo of ['Habilidad','Fase','Puntos','Ayuda','Dominio BKT posterior']) {
      cabecera.appendChild(document.createElement('th')).textContent=titulo;
    }
    const cuerpo=tabla.createTBody();
    for(const k of [...ultimas.keys()].sort()) {
      const t=ultimas.get(k), fila=cuerpo.insertRow();
      const dominio=t.bkt_eligible && Number.isFinite(t.p_after) ? (100*t.p_after).toFixed(1)+' %' : 'Sin actualización';
      for(const valor of [k,t.phase,t.rubric_score==null?'—':t.rubric_score+'/2','L'+t.assistance_received,dominio]) fila.insertCell().textContent=valor;
    }
  } catch {
    estado.textContent='No se pudieron consultar las trazas. Pulsa Actualizar.';
  }
}
let carga=0;
async function cargarPracticas() {
  const turno=++carga;
  const vista=campo('vista').value;
  campo('estado').textContent='Consultando prácticas…';
  consulta++;
  campo('detalle').hidden=true;
  campo('sesiones').replaceChildren();
  try {
    const r = await fetch('/api/admin/panel?vista='+encodeURIComponent(vista));
    if (r.status === 403) return location.reload();
    if (!r.ok) throw Error();
    const {personas} = await r.json();
    if (turno!==carga) return;
    const filas = campo('sesiones');
    filas.replaceChildren();
    const contar = grupo => personas.filter(p=>p.grupo_estudio===grupo).length;
    const piloto=vista.startsWith('simuladas');
    document.querySelectorAll('nav a[href^="/api/admin/exportar/"]').forEach(a=>{
      a.search='?vista='+(piloto?vista:'finalizadas');
    });
    campo('notaDescarga').textContent=piloto?'Descargas de simulación · Sin DNI ni tiempos reales.':'Descargas de prácticas finalizadas y vinculadas, sin ensayos ni simulaciones.';
    campo('estado').textContent = piloto ? 'Simuladas: '+personas.length+' · F5 confirmada: '+personas.filter(p=>p.alias_test).length : vista==='finalizadas'
      ? 'Finalizadas: '+personas.length+' · Experimental: '+contar('experimental')+' · Control: '+contar('control')
      : (vista==='ensayos'?'Ensayos vinculados: ':'Sin vincular: ')+personas.length;
    if (!personas.length) {
      const celda=filas.insertRow().insertCell();
      celda.colSpan=6;
      celda.textContent=vista==='finalizadas'?'Aquí aparecerán quienes completen F5 y vinculen su DNI al pretest.':'No hay prácticas en esta vista.';
    }
    for (const p of personas) {
      const tr = filas.insertRow();
      const modo = {control:'Control · solo L1',experimental:'Experimental · ayuda adaptativa'}[p.grupo_estudio]
        || (p.grupo==='control' ? 'Sin ayuda · L1' : 'Con ayuda');
      for (const valor of [p.alias_test || (piloto?p.codigo+' · incompleta':'Sesión '+p.codigo.slice(-8)),modo,p.secuencia,p.fase ? 'F'+p.fase : 'Sin iniciar',
                           piloto?'—':Math.floor(p.segundos_activos/60)+' min']) tr.insertCell().textContent=valor;
      const a=document.createElement('a');
      a.href='/api/admin/exportar/trazas?codigo='+encodeURIComponent(p.codigo);
      a.textContent='Descargar trazas';
      const boton=document.createElement('button');
      boton.textContent='Ver seguimiento';
      boton.onclick=()=>{
        verSeguimiento(p);
        campo('detalle').scrollIntoView({block:'start'});
      };
      const acciones=tr.insertCell();
      acciones.append(boton,document.createTextNode(' '),a);
      if(vista==='finalizadas' && /^P0*[1-9][0-9]*$/.test(p.alias_test)){
        const archivo=document.createElement('a');
        archivo.href='/api/admin/participante/'+encodeURIComponent(p.alias_test)+'.json';
        archivo.textContent='Descargar JSON';
        archivo.title='OE1, OE2 y OE3 de '+p.alias_test;
        acciones.append(document.createTextNode(' · '),archivo);
      }
      if (seleccion===p.codigo) verSeguimiento(p);
    }
  } catch {
    if (turno!==carga) return;
    campo('estado').textContent='No se pudo consultar el registro. Vuelve a intentar.';
  }
}
campo('vista').value='finalizadas';
campo('vista').onchange=()=>{seleccion=null; cargarPracticas();};
campo('actualizar').onclick=cargarPracticas;
campo('salir').onclick=async()=>{
  await fetch('/api/salir',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  location.replace('/investigador');
};
cargarPracticas();
