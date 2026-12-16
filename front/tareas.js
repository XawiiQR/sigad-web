// Una instrucción por grado de guiado, en orden de autónomo a prescribir.
(() => {
  const tareas = {
    1: [
      'Elige variables a la izquierda, explora el gráfico y escribe tu pregunta abajo.',
      'Revisa la pista de la derecha y ajusta tu pregunta a las variables disponibles.',
      'Compara las preguntas propuestas a la derecha y elige la que quieras investigar.',
      'Revisa la pregunta modelo de la derecha e identifica qué variables relaciona.',
    ],
    2: [
      'Elige tus decisiones en los pasos de la derecha y observa cómo cambia el gráfico.',
      'Usa las pistas de cada paso para decidir cómo preparar y analizar los datos.',
      'Compara los efectos de cada alternativa y elige una opción por paso.',
      'Revisa el plan propuesto y qué aporta cada paso a tu investigación.',
    ],
    3: [
      'Aplica los pasos de tu plan a la izquierda y compara el gráfico antes y después.',
      'Revisa las alertas y verifica el efecto de cada cambio antes de aplicarlo.',
      'Compara los tratamientos sugeridos y elige cuál aplicar a la variable.',
      'Revisa los cambios propuestos y comprueba su efecto en los datos.',
    ],
    4: [
      'Explora el gráfico y guarda un hallazgo con una cifra exacta que lo respalde.',
      'Usa las pistas de la derecha para afinar tu lectura y respaldarla con cifras.',
      'Compara las interpretaciones con el gráfico y confirma el hallazgo correcto.',
      'Contrasta cada hallazgo del análisis resuelto con los datos del gráfico.',
    ],
    5: [
      'Cuenta lo que descubriste, una frase a la vez.',
      'Revisa cada parte con las preguntas de apoyo. Distingue lo que observaste de sus posibles causas.',
      'Compara las opciones y elige la conclusión mejor respaldada por tus hallazgos.',
      'Revisa cómo la conclusión modelo usa cifras y delimita el alcance del estudio.',
    ],
  };
  const cierre = {
    1: 'Pregunta lista: revísala y pulsa «Continuar a Plan (Fase 2)».',
    2: 'Plan listo: revísalo y pasa a preparar los datos (Fase 3).',
    3: 'Datos preparados: revísalos y continúa al análisis (Fase 4).',
    4: 'Hallazgos guardados: revísalos y pasa a redactar tu conclusión (Fase 5).',
    5: 'Ciclo PPDAC completado: revisa tu conclusión final y descarga tu informe.',
  };

  window.sigadTarea = (fase, estado, control = false, aviso = document.createElement('p')) => {
    const sinAyuda = control || estado.modo_sesion === 'control' || window.SIGAD_CONFIG?.modo === 'control';
    const nivel = sinAyuda ? 1 : (estado.motor?.nivel ?? estado.nivel ?? 1);
    let texto = tareas[fase][nivel - 1];
    if (estado.completada && nivel !== 4) texto = cierre[fase];
    else if (fase === 1 && nivel === 3 && estado.lightva && !estado.preguntas_exploradas?.length) {
      texto = 'Elige variables en el panel izquierdo para ver las preguntas disponibles.';
    }
    aviso.className = 'f1-task-cue';
    aviso.setAttribute('role', 'status');
    const prefijo = estado.completada && nivel !== 4 ? 'Siguiente paso: ' : 'Qué hacer ahora: ';
    if (aviso.textContent !== prefijo + texto) {
      const etiqueta = document.createElement('strong');
      etiqueta.textContent = prefijo;
      aviso.replaceChildren(etiqueta, texto);
    }
    return aviso;
  };
})();
