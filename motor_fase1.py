"""BKT condicionado al grado de ayuda y política adaptativa (Fases 1–5).

Implementa las reglas formalizadas del Algoritmo 1 y los ajustes acordados:
- Probabilidad de adivinación condicionada al grado de ayuda:
  Autónomo (1) = 0.25, Orientar (2) = 0.40, Dirigir (3) = 0.60, Prescribir (4) = excluido.
- Recálculo secuencial desde P(L0) ante invalidación en cascada de artefactos.
- Regla única de retiro (fading) sin doble sustracción.
- Recuperación post-prescripción acotada por habilidad con brecha (r_k <= r_max).
- Separación entre brechas operativas (sin impacto en BKT) y brechas metodológicas.
"""
from dataclasses import dataclass, field

NIVELES = {1: "Autónomo", 2: "Orientar", 3: "Dirigir", 4: "Prescribir"}
GUESS_POR_GRADO_DEFECTO = {1: 0.25, 2: 0.40, 3: 0.60}

HABILIDADES = ("proposito", "alcance", "variables", "viabilidad")
IDS_HABILIDADES = {
    "proposito": "K01",
    "alcance": "K02",
    "variables": "K03",
    "viabilidad": "K04",
}
NOMBRES_HABILIDADES = {
    "proposito": "Propósito",
    "alcance": "Alcance",
    "variables": "Variables",
    "viabilidad": "Naturaleza estadística y viabilidad",
}
RUBRICA = {
    "proposito": "Indica el tipo de propósito (describir, comparar, relacionar o ver evolución) y su objeto concreto.",
    "alcance": "Delimita la unidad de observación y la cobertura (periodo, lugar o subgrupo).",
    "variables": "Nombra todas las columnas necesarias, existentes en el CSV y sin columnas ajenas.",
    "viabilidad": "Anticipa variabilidad y puede responderse con las columnas, registros y periodos del CSV.",
}


@dataclass
class Habilidad:
    probabilidad: float = 0.5
    tareas_correctas: set = field(default_factory=set)
    recuperaciones_post_l4: int = 0
    competencia_no_consolidada: bool = False
    autonomia_demostrada: bool = False
    grado_siguiente: int = 1


class MotorFase1:
    habilidades_definidas = HABILIDADES

    def __init__(self, inicial=0.5, slip=0.15, guess=0.25, aprendizaje=0.15,
                 umbral=0.85, evidencia_minima=2, max_recuperaciones=2,
                 guess_por_grado=None):
        if not all(0 < x < 1 for x in (inicial, slip, guess, aprendizaje, umbral)):
            raise ValueError("Los parámetros BKT deben estar entre 0 y 1.")
        if evidencia_minima < 2:
            raise ValueError("Se requieren al menos dos tareas distintas para fading.")
        mapa_guess = dict(GUESS_POR_GRADO_DEFECTO)
        mapa_guess[1] = guess
        if guess_por_grado is not None:
            for g_clave, g_val in guess_por_grado.items():
                if g_clave not in (1, 2, 3) or not (0 < g_val < 1):
                    raise ValueError("guess_por_grado debe mapear grados 1..3 a valores en (0, 1).")
                mapa_guess[int(g_clave)] = float(g_val)
        self.inicial = inicial
        self.slip = slip
        self.guess = mapa_guess[1]
        self.guess_por_grado = mapa_guess
        self.aprendizaje = aprendizaje
        self.umbral = umbral
        self.evidencia_minima = evidencia_minima
        self.max_recuperaciones = max_recuperaciones

        self.habilidades = {k: Habilidad(inicial) for k in self.habilidades_definidas}
        self.nivel = self.siguiente_nivel = 1
        self.base_verificacion = None
        self.intentos = set()
        self.oportunidades_bkt = set()
        self.prescripcion_por_oportunidad = set()
        self.ayuda_por_oportunidad = set()
        self.brechas_por_oportunidad = {}
        self.historial_evidencias = []
        self.timeouts = set()
        self.exposicion_prescripcion = False
        self.recuperaciones_post_l4 = 0
        self.competencia_no_consolidada = False
        self.completado_autonomo = False
        self.modo = "entrenamiento"
        self.decision = {"regla": "inicio_autonomo", "anterior": 1, "seleccionado": 1}
        self.ultima_prediccion = {}
        self.ultima_evaluacion_bkt = {}

    def guess_para_grado(self, grado=None):
        """Devuelve P(G | g) para grados 1..3; usa grado 1 por defecto si no aplica."""
        g = self.nivel if grado is None else int(grado)
        return self.guess_por_grado.get(g, self.guess)

    def predecir_acierto(self, habilidad, grado=None):
        """Probabilidad predicha de acierto P(C_{j+1} | g) antes de observar el intento."""
        p = self.habilidades[habilidad].probabilidad
        g_val = self.guess_para_grado(grado)
        return p * (1 - self.slip) + (1 - p) * g_val

    def _actualizar_probabilidad(self, p_antes, correcta, g_val):
        num = p_antes * (1 - self.slip if correcta else self.slip)
        den = num + (1 - p_antes) * (g_val if correcta else 1 - g_val)
        posterior = num / den
        return posterior + (1 - posterior) * self.aprendizaje

    def ayuda(self, regla="solicitud_ayuda", oportunidad=None):
        if self.modo == "evaluacion_independiente":
            self.nivel = 1
            self.decision = {"regla": "evaluacion_independiente", "anterior": 1, "seleccionado": 1}
            return
        anterior = self.nivel
        self.nivel = min(4, self.nivel + 1)
        if oportunidad is not None:
            self.ayuda_por_oportunidad.add(oportunidad)
        self.decision = {"regla": regla, "anterior": anterior, "seleccionado": self.nivel}

    def registrar_brecha_operativa(self, motivo="ayuda_interfaz"):
        """Brecha operativa (uso de interfaz/validación técnica): no altera BKT ni escala."""
        self.decision = {
            "regla": "brecha_operativa",
            "anterior": self.nivel,
            "seleccionado": self.nivel,
            "motivo": str(motivo or "ayuda_interfaz"),
        }
        return dict(self.decision)

    def prescribir(self, oportunidad=None):
        if self.modo == "evaluacion_independiente":
            self.nivel = 1
            self.decision = {"regla": "evaluacion_independiente", "anterior": 1, "seleccionado": 1}
            return
        anterior = self.nivel
        self.nivel = 4
        if oportunidad is not None:
            self.ayuda_por_oportunidad.add(oportunidad)
        self.decision = {"regla": "salto_solicitado_a_prescribir", "anterior": anterior, "seleccionado": 4}

    def registrar_timeout(self, tarea):
        """La inactividad activa ayuda, pero no acredita error de conocimiento."""
        if self.modo == "evaluacion_independiente":
            return False
        clave = (tarea, self.nivel)
        if clave in self.timeouts or self.nivel >= 4:
            return False
        self.timeouts.add(clave)
        self.ayuda("inactividad_sin_evidencia", oportunidad=tarea)
        return True

    def registrar(self, tarea, intento, puntuaciones, oportunidad=None,
                  es_tarea_principal=True, artifact_version=1):
        """Una observación BKT por oportunidad principal; P(G|g) según grado; excluye Prescribir."""
        if intento in self.intentos:
            raise ValueError("Intento ya registrado.")
        aplicables = [k for k in self.habilidades_definidas if puntuaciones.get(k) is not None]
        if not aplicables:
            raise ValueError("La evaluación debe incluir al menos una habilidad aplicable.")
        self.intentos.add(intento)
        nivel_usado = self.nivel
        opp_id = oportunidad if oportunidad is not None else tarea
        self.ultima_prediccion = {}
        self.ultima_evaluacion_bkt = {}

        if self.modo == "evaluacion_independiente":
            completada = all(puntuaciones[k] == 2 for k in aplicables)
            self.completado_autonomo = completada
            for k in aplicables:
                p_actual = round(self.habilidades[k].probabilidad, 6)
                self.ultima_evaluacion_bkt[k] = {
                    "bkt_eligible": False,
                    "p_before": p_actual,
                    "predicted_correctness": None,
                    "p_after": p_actual,
                    "rubric_score": puntuaciones[k],
                    "prescription_exposure": False,
                    "assistance_grade": 1,
                    "guess_used": None,
                    "bkt_input": "none",
                }
            self.decision = {"regla": "evaluacion_independiente", "anterior": 1, "seleccionado": 1}
            return completada, 1

        # Registrar habilidades que mostraron brecha en esta oportunidad (para r_k selectivo)
        brechas_ahora = [k for k in aplicables if puntuaciones[k] < 2]
        if brechas_ahora:
            self.brechas_por_oportunidad.setdefault(opp_id, set()).update(brechas_ahora)

        if nivel_usado == 4:
            self.exposicion_prescripcion = True
            for k in aplicables:
                self.prescripcion_por_oportunidad.add((opp_id, k))

        g_nivel = self.guess_para_grado(nivel_usado) if nivel_usado < 4 else None

        for k in aplicables:
            estado = self.habilidades[k]
            p_antes = estado.probabilidad
            expuesto_presc = (opp_id, k) in self.prescripcion_por_oportunidad
            elegible = (
                es_tarea_principal
                and nivel_usado < 4
                and not expuesto_presc
                and (opp_id, k) not in self.oportunidades_bkt
            )
            if not elegible:
                self.ultima_evaluacion_bkt[k] = {
                    "bkt_eligible": False,
                    "p_before": round(p_antes, 6),
                    "predicted_correctness": None,
                    "p_after": round(p_antes, 6),
                    "rubric_score": puntuaciones[k],
                    "prescription_exposure": expuesto_presc,
                    "assistance_grade": nivel_usado,
                    "guess_used": None,
                    "bkt_input": "none",
                }
                continue

            prediccion = round(self.predecir_acierto(k, grado=nivel_usado), 6)
            self.ultima_prediccion[k] = prediccion
            self.oportunidades_bkt.add((opp_id, k))
            correcta = puntuaciones[k] == 2
            estado.probabilidad = self._actualizar_probabilidad(p_antes, correcta, g_nivel)
            autonoma_k = (
                correcta
                and nivel_usado == 1
                and opp_id not in self.ayuda_por_oportunidad
            )
            if autonoma_k:
                estado.autonomia_demostrada = True

            self.historial_evidencias.append({
                "opportunity_id": opp_id,
                "task_id": tarea,
                "attempt_id": intento,
                "skill": k,
                "score": puntuaciones[k],
                "correct": correcta,
                "grade": nivel_usado,
                "guess": g_nivel,
                "autonomous": autonoma_k,
                "artifact_version": int(artifact_version or 1),
                "valid": True,
            })
            self.ultima_evaluacion_bkt[k] = {
                "bkt_eligible": True,
                "p_before": round(p_antes, 6),
                "predicted_correctness": prediccion,
                "p_after": round(estado.probabilidad, 6),
                "rubric_score": puntuaciones[k],
                "prescription_exposure": False,
                "assistance_grade": nivel_usado,
                "guess_used": g_nivel,
                "bkt_input": "correct" if correcta else "error",
            }

        completada = all(puntuaciones[k] == 2 for k in aplicables)
        if completada:
            if nivel_usado == 4:
                self.completado_autonomo = False
                # Recuperación acotada solo para las habilidades que causaron la prescripción.
                objetivo_rec = [
                    k for k in aplicables
                    if k in self.brechas_por_oportunidad.get(opp_id, set())
                ] or list(aplicables)
                alguna_no_consolidada = False
                for k in objetivo_rec:
                    est = self.habilidades[k]
                    if est.recuperaciones_post_l4 < self.max_recuperaciones:
                        est.recuperaciones_post_l4 += 1
                        est.grado_siguiente = 3
                    else:
                        est.competencia_no_consolidada = True
                        est.grado_siguiente = 3
                        alguna_no_consolidada = True
                self.recuperaciones_post_l4 = max(
                    (h.recuperaciones_post_l4 for h in self.habilidades.values()), default=0
                )
                self.competencia_no_consolidada = any(
                    h.competencia_no_consolidada for h in self.habilidades.values()
                )
                self.siguiente_nivel = 3
                if alguna_no_consolidada:
                    self.decision = {
                        "regla": "competencia_no_consolidada",
                        "anterior": 4, "seleccionado": 4, "siguiente_tarea": 3,
                        "habilidades_afectadas": objetivo_rec,
                    }
                else:
                    self.decision = {
                        "regla": "recuperacion_post_prescripcion",
                        "anterior": 4, "seleccionado": 4, "siguiente_tarea": 3,
                        "habilidades_afectadas": objetivo_rec,
                    }
            else:
                self.completado_autonomo = (
                    nivel_usado == 1
                    and opp_id not in self.ayuda_por_oportunidad
                    and not any((opp_id, k) in self.prescripcion_por_oportunidad for k in aplicables)
                )
                # Evidencia de tareas distintas no prescritas, no de reintentos.
                for k in aplicables:
                    if puntuaciones[k] == 2 and (opp_id, k) not in self.prescripcion_por_oportunidad:
                        self.habilidades[k].tareas_correctas.add(tarea)
                base = max(nivel_usado, self.base_verificacion or nivel_usado)
                for k in aplicables:
                    est = self.habilidades[k]
                    suf_k = (
                        est.probabilidad >= self.umbral
                        and len(est.tareas_correctas) >= self.evidencia_minima
                    )
                    est.grado_siguiente = max(1, base - 1) if suf_k else base
                suficiente = all(
                    self.habilidades[k].probabilidad >= self.umbral
                    and len(self.habilidades[k].tareas_correctas) >= self.evidencia_minima
                    for k in aplicables
                )
                # Regla única de retiro (sin doble sustracción al iniciar la siguiente tarea).
                self.siguiente_nivel = max(1, base - 1) if suficiente else base
                self.decision = {
                    "regla": "umbral_y_evidencia" if suficiente else "conservar_apoyo",
                    "anterior": nivel_usado, "seleccionado": nivel_usado,
                    "siguiente_tarea": self.siguiente_nivel,
                }
        else:
            self.completado_autonomo = False
            if nivel_usado == 4:
                objetivo_rec = [k for k in aplicables if puntuaciones[k] < 2] or list(aplicables)
                for k in objetivo_rec:
                    est = self.habilidades[k]
                    est.recuperaciones_post_l4 += 1
                    if est.recuperaciones_post_l4 >= self.max_recuperaciones:
                        est.competencia_no_consolidada = True
                    est.grado_siguiente = 3
                self.recuperaciones_post_l4 = max(
                    (h.recuperaciones_post_l4 for h in self.habilidades.values()), default=0
                )
                self.competencia_no_consolidada = any(
                    h.competencia_no_consolidada for h in self.habilidades.values()
                )
                if self.competencia_no_consolidada:
                    self.decision = {
                        "regla": "competencia_no_consolidada",
                        "anterior": 4, "seleccionado": 4,
                        "habilidades_afectadas": objetivo_rec,
                    }
                else:
                    self.decision = {
                        "regla": "dificultad_persistente_l4",
                        "anterior": 4, "seleccionado": 4,
                        "habilidades_afectadas": objetivo_rec,
                    }
            else:
                self.ayuda("dificultad_en_rubrica", oportunidad=opp_id)
        return completada, nivel_usado

    def invalidar_artefacto(self, *, artifact_versions=None, version_minima=None, oportunidades=None):
        """Invalidación en cascada: invalida evidencias dependientes y recalcula BKT desde P(L0)."""
        invalidados = 0
        versiones_set = set(artifact_versions) if artifact_versions is not None else None
        opps_set = set(oportunidades) if oportunidades is not None else None

        for ev in self.historial_evidencias:
            if not ev["valid"]:
                continue
            coincide = False
            if versiones_set is not None and ev["artifact_version"] in versiones_set:
                coincide = True
            if version_minima is not None and ev["artifact_version"] >= version_minima:
                coincide = True
            if opps_set is not None and ev["opportunity_id"] in opps_set:
                coincide = True
            if coincide:
                ev["valid"] = False
                invalidados += 1

        # Recálculo limpio desde P(L0) aplicando en orden cronológico solo evidencias válidas.
        self.oportunidades_bkt = set()
        for k, est in self.habilidades.items():
            est.probabilidad = self.inicial
            est.tareas_correctas = set()
            est.autonomia_demostrada = False

        for ev in self.historial_evidencias:
            if not ev["valid"]:
                continue
            k = ev["skill"]
            est = self.habilidades[k]
            est.probabilidad = self._actualizar_probabilidad(
                est.probabilidad, ev["correct"], ev["guess"]
            )
            self.oportunidades_bkt.add((ev["opportunity_id"], k))
            if ev["correct"]:
                est.tareas_correctas.add(ev["task_id"])
            if ev.get("autonomous"):
                est.autonomia_demostrada = True

        self.decision = {
            "regla": "invalidacion_cascada_recalculo",
            "anterior": self.nivel,
            "seleccionado": self.nivel,
            "evidencias_invalidadas": invalidados,
        }
        return {
            "evidencias_invalidadas": invalidados,
            "probabilidades": {k: round(v.probabilidad, 6) for k, v in self.habilidades.items()},
        }

    def nivel_inicial_tarea(self, habilidades_tarea=None, nueva_fase=False):
        """Determina el grado inicial de una tarea (máximo entre sus habilidades, o 1 en fase nueva)."""
        if self.modo == "evaluacion_independiente" or nueva_fase:
            return 1
        objetivo = [k for k in (habilidades_tarea or self.habilidades_definidas) if k in self.habilidades]
        if not objetivo:
            return self.siguiente_nivel
        return max(self.habilidades[k].grado_siguiente for k in objetivo)

    def nueva_tarea(self, verificacion=False, habilidades_tarea=None, nueva_fase=False):
        """Inicia la siguiente tarea aplicando el a_sig ya calculado (sin doble sustracción)."""
        if self.modo == "evaluacion_independiente":
            self.base_verificacion = None
            self.nivel = 1
            self.decision = {"regla": "evaluacion_independiente", "seleccionado": 1}
            return
        if nueva_fase:
            self.base_verificacion = None
            self.nivel = 1
            self.siguiente_nivel = 1
            self.decision = {"regla": "inicio_fase_nueva", "seleccionado": 1}
            return
        if habilidades_tarea is not None:
            objetivo_nivel = self.nivel_inicial_tarea(habilidades_tarea=habilidades_tarea)
        else:
            objetivo_nivel = self.siguiente_nivel
        self.base_verificacion = objetivo_nivel if verificacion else None
        self.nivel = 1 if verificacion else objetivo_nivel
        self.decision = {
            "regla": "verificacion_autonoma" if verificacion else "nueva_tarea",
            "seleccionado": self.nivel,
        }

    def resumen(self):
        return {
            "nivel": self.nivel,
            "nombre_nivel": NIVELES[self.nivel],
            "siguiente_nivel": self.siguiente_nivel,
            "modo": self.modo,
            "guess_por_grado": dict(self.guess_por_grado),
            "exposicion_prescripcion": self.exposicion_prescripcion,
            "recuperaciones_post_l4": self.recuperaciones_post_l4,
            "competencia_no_consolidada": self.competencia_no_consolidada,
            "completado_autonomo": self.completado_autonomo,
            "decision": dict(self.decision),
            "umbral": self.umbral,
            "evidencia_minima": self.evidencia_minima,
            "habilidades": {
                k: {
                    "probabilidad": round(v.probabilidad, 6),
                    "tareas_correctas": len(v.tareas_correctas),
                }
                for k, v in self.habilidades.items()
            },
            "detalle_habilidades": {
                k: {
                    "probabilidad": round(v.probabilidad, 6),
                    "tareas_correctas": len(v.tareas_correctas),
                    "autonomia_demostrada": v.autonomia_demostrada,
                    "recuperaciones_post_l4": v.recuperaciones_post_l4,
                    "competencia_no_consolidada": v.competencia_no_consolidada,
                    "grado_siguiente": v.grado_siguiente,
                }
                for k, v in self.habilidades.items()
            },
        }
