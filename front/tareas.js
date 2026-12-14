// Una instrucción por grado de guiado, en orden de autónomo a prescribir.
(() => {
  const tareas = {
    1: [
      'elige variables, explora los gráficos y formula tu pregunta abajo.',
      'revisa las pistas y ajusta tu pregunta a las variables disponibles.',
      'compara las preguntas propuestas y elige la que quieras investigar.',
      'revisa la pregunta propuesta e identifica qué variables relaciona.',
    ],
    2: [
      'arma tu plan con las decisiones de la derecha y observa cómo cambia el gráfico.',
      'usa las pistas de cada paso para decidir cómo preparar y analizar los datos.',
      'compara los efectos de las alternativas y elige una para cada paso del plan.',
      'revisa el plan propuesto y qué aporta cada paso a tu investigación.',
    ],
    3: [
      'ejecuta tu plan en el borrador y compara el gráfico antes y después.',
      'revisa las alertas y comprueba el efecto de cada cambio antes de aplicarlo.',
      'compara los tratamientos disponibles y elige cuál aplicar a la variable.',
      'revisa los cambios propuestos y su efecto en los datos.',
    ],
    4: [
      'explora los gráficos y registra un hallazgo con una cifra que lo respalde.',
      'usa las pistas para revisar tu interpretación y susténtala con una cifra.',
      'compara las interpretaciones con el gráfico y confirma un hallazgo.',
      'contrasta cada hallazgo del análisis resuelto con su gráfico.',
    ],
    5: [
      'responde tu pregunta con cifras e indica los límites y el alcance de tu conclusión.',
      'usa las preguntas guía para revisar la evidencia y los límites de tu conclusión.',
      'compara las opciones y elige la conclusión que respaldan tus hallazgos.',
      'revisa cómo la conclusión modelo usa las cifras y delimita el alcance del estudio.',
    ],
  };
  const cierre = {
    1: 'revisa tu pregunta antes de pasar al plan.',
    2: 'revisa tu plan antes de preparar los datos.',
    3: 'revisa los datos preparados antes de pasar al análisis.',
    4: 'revisa los hallazgos guardados antes de redactar tu conclusión.',
    5: 'revisa tu conclusión final y descarga el informe.',
  };

  window.sigadTarea = (fase, estado, control = false, aviso = document.createElement('p')) => {
    const sinAyuda = control || estado.modo_sesion === 'control' || window.SIGAD_CONFIG?.modo === 'control';
    const nivel = sinAyuda ? 1 : (estado.motor?.nivel ?? estado.nivel ?? 1);
    let texto = tareas[fase][nivel - 1];
    if (estado.completada && nivel !== 4) texto = cierre[fase];
    else if (fase === 1 && nivel === 3 && estado.lightva && !estado.preguntas_exploradas?.length) {
      texto = 'elige variables en el gráfico para ver las preguntas disponibles.';
    }
    aviso.className = 'f1-task-cue';
    aviso.setAttribute('role', 'status');
    if (aviso.textContent !== 'Tu tarea: ' + texto) {
      const etiqueta = document.createElement('strong');
      etiqueta.textContent = 'Tu tarea: ';
      aviso.replaceChildren(etiqueta, texto);
    }
    return aviso;
  };
})();
