'use strict';
const campo = id => document.getElementById(id);
for (const ruta of ['con-ayuda','sin-ayuda']) {
  campo(ruta).value = location.origin + '/' + ruta;
  campo(ruta).onclick = e => e.target.select();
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
      for (const valor of [p.alias_test || 'Sin vincular',modo,p.secuencia,p.fase ? 'F'+p.fase : 'Sin iniciar',
                           Math.floor(p.segundos_activos/60)+' min']) tr.insertCell().textContent=valor;
      const a=document.createElement('a');
      a.href='/api/admin/exportar/trazas?codigo='+encodeURIComponent(p.codigo);
      a.textContent='Descargar trazas';
      tr.insertCell().append(a);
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
