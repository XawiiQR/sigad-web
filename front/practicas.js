'use strict';
const campo = id => document.getElementById(id);
for (const ruta of ['con-ayuda','sin-ayuda']) {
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
async function cargarPracticas() {
  try {
    const r = await fetch('/api/admin/panel');
    if (r.status === 403) return location.reload();
    if (!r.ok) throw Error();
    const {personas} = await r.json();
    const filas = campo('sesiones');
    filas.replaceChildren();
    const vinculadas = personas.filter(p=>p.alias_test && !['P0','PRUEBA'].includes(p.alias_test));
    const contar = grupo => vinculadas.filter(p=>p.grupo_estudio===grupo).length;
    campo('estado').textContent = 'Prácticas vinculadas sin ensayos · Experimental: '+contar('experimental')+' · Control: '+contar('control');
    for (const p of personas) {
      const tr = filas.insertRow();
      const modo = {control:'Control · solo L1',experimental:'Experimental · ayuda adaptativa'}[p.grupo_estudio]
        || (p.grupo==='control' ? 'En curso · sin ayuda' : 'En curso · con ayuda');
      for (const valor of [p.alias_test || 'Sesión '+p.codigo.slice(-8),modo,p.secuencia,p.fase ? 'F'+p.fase : 'Sin iniciar',
                           Math.floor(p.segundos_activos/60)+' min']) tr.insertCell().textContent=valor;
      const a=document.createElement('a');
      a.href='/api/admin/exportar/trazas?codigo='+encodeURIComponent(p.codigo);
      a.textContent='Descargar trazas';
      const boton=document.createElement('button');
      boton.textContent='Ver seguimiento';
      boton.onclick=()=>{
        verSeguimiento(p);
        campo('detalle').scrollIntoView({block:'start'});
      };
      tr.insertCell().append(boton,document.createTextNode(' '),a);
      if (seleccion===p.codigo) verSeguimiento(p);
    }
  } catch {
    campo('estado').textContent='No se pudo consultar el registro. Vuelve a intentar.';
  }
}
campo('actualizar').onclick=cargarPracticas;
campo('salir').onclick=async()=>{
  await fetch('/api/salir',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  location.replace('/investigador');
};
cargarPracticas();
