'use strict';
const form=document.querySelector('#encuesta'), aviso=document.querySelector('#aviso');
form.onchange=()=>{document.querySelector('#avance').textContent=form.querySelectorAll(':checked').length+' de 14';};
form.onsubmit=async e=>{
  e.preventDefault();
  const boton=form.querySelector('button'), dni=document.querySelector('#dni');
  if(boton.disabled)return;
  boton.disabled=true;
  aviso.textContent='Guardando…';
  const respuestas=Object.fromEntries([...new FormData(form)].map(([k,v])=>[k,Number(v)]));
  try{
    const r=await fetch('/api/oe1',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dni:dni.value,respuestas})});
    const data=await r.json();
    if(!r.ok || !data.ok){aviso.textContent=data.error||'Revisa tus respuestas.';return;}
    form.reset();form.hidden=true;
    const fin=document.querySelector('#fin');fin.hidden=false;fin.focus();
  }catch{aviso.textContent='No se pudo confirmar el envío. Revisa tu conexión y vuelve a intentarlo.';}
  finally{boton.disabled=false;}
};