const diccionarioContexto = new Map();

function prepararContexto(ficha) {
  const dialogo = document.getElementById('contexto');
  const boton = document.getElementById('ver-datos');
  const campo = id => document.getElementById('ctx-' + id);
  for (const id of ['titulo', 'descripcion', 'unidad', 'importancia', 'factores']) {
    campo(id).textContent = ficha[id];
  }
  if (ficha.fuente) {
    campo('fuente').hidden = false;
    campo('fuente').textContent = 'Fuente · ' + ficha.fuente;
  }
  function agregar(padre, etiqueta, texto) {
    const nodo = document.createElement(etiqueta);
    nodo.textContent = texto;
    padre.append(nodo);
    return nodo;
  }
  for (const [nombre, valor] of [['Registros', ficha.filas], ['Columnas', ficha.campos],
      ['Periodo', ficha.periodo], ['Estaciones', ficha.estaciones]]) {
    if (valor == null) continue;
    const item = agregar(campo('cifras'), 'div', '');
    agregar(item, 'dt', nombre);
    agregar(item, 'dd', valor.toLocaleString('es-PE'));
  }
  function opciones(id, items, etiqueta, elegir) {
    const contenedor = campo(id);
    contenedor.replaceChildren();
    const botones = items.map(item => {
      const b = agregar(contenedor, 'button', etiqueta(item));
      b.type = 'button';
      b.onclick = () => {
        botones.forEach(otro => otro.setAttribute('aria-pressed', String(otro === b)));
        elegir(item);
      };
      return b;
    });
    botones[0]?.click();
  }
  for (const grupo of ficha.grupos) {
    for (const [clave, nombre, significado, uso] of grupo.variables) {
      diccionarioContexto.set(clave, {nombre, significado, uso});
    }
  }
  opciones('grupos', ficha.grupos, grupo => grupo.nombre, grupo => {
    opciones('variables', grupo.variables, ([clave]) => clave, ([clave, nombre, significado, uso]) => {
      campo('nombre').textContent = nombre ? clave + ' · ' + nombre : clave;
      campo('significado').textContent = significado || (nombre ? '' : 'Consulta el diccionario de datos para confirmar el significado de este campo.');
      campo('aplicacion').hidden = !uso;
      campo('uso').textContent = uso || '';
    });
  });
  function abrir(inicial) {
    campo('continuar').textContent = inicial ? 'Comenzar la exploración →' : 'Volver a la práctica';
    dialogo.oncancel = inicial ? e => e.preventDefault() : null;
    const reloj = faseActual === 1 && window.phase1Controller;
    if (reloj?.clock) {
      reloj.pendingDelay = Math.max(0, reloj.clockDeadline - performance.now());
      reloj.stopClock();
    }
    guardarTiempo();
    ultimaActividad = Date.now();
    dialogo.showModal();
    dialogo.querySelector('.ctx-scroll').scrollTop = 0;
    return new Promise(resolve => {
      dialogo.onclose = () => {
        guardarTiempo(0);
        if (reloj?.pendingDelay != null && faseActual === 1) {
          const restante = reloj.pendingDelay;
          reloj.pendingDelay = null;
          reloj.startClock(restante);
        }
        resolve();
      };
    });
  }
  campo('continuar').onclick = () => dialogo.close();
  boton.hidden = false;
  boton.onclick = () => abrir(false);
  return () => abrir(true);
}
