function configurarEntrega(dialogo, registrar) {
  const form = dialogo.querySelector('form');
  const boton = form.querySelector('[type=submit]');
  const volver = form.querySelector('#volver-conclusion');
  const aviso = form.querySelector('[role=status]');
  volver.onclick = () => dialogo.close();
  dialogo.oncancel = e => { if (boton.disabled) e.preventDefault(); };
  dialogo.onclose = () => { form.reset(); aviso.textContent = ''; };
  form.onsubmit = async e => {
    e.preventDefault();
    if (boton.disabled) return;
    boton.disabled = volver.disabled = true;
    form.elements.dni.readOnly = true;
    aviso.textContent = 'Preparando el informe y registrando tu práctica…';
    let informe;
    try {
      informe = await registrar(form.elements.dni.value);
    } catch (err) {
      aviso.textContent = err.status ? err.message : 'No se confirmó la entrega. Revisa tu conexión y vuelve a intentarlo.';
      boton.disabled = volver.disabled = form.elements.dni.readOnly = false;
      return;
    }
    form.reset();
    const titulo = document.createElement('h2');
    titulo.id = 'titulo-vinculo';
    titulo.textContent = 'Práctica registrada';
    const mensaje = document.createElement('p');
    mensaje.textContent = 'Tu informe se descarga automáticamente. Si la descarga no comienza, usa el enlace.';
    const enlace = document.createElement('a');
    enlace.href = URL.createObjectURL(informe);
    enlace.download = 'reporte_sigad_ppdac.html';
    enlace.textContent = 'Descargar mi informe';
    form.replaceChildren(titulo, mensaje, enlace);
    enlace.focus();
    enlace.click();
  };
}
