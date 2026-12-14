"""Registro centralizado de trazas estructuradas para auditoría OE3 y Protocolo LLM."""
from datetime import datetime, timezone
import io
import json
from pathlib import Path
import threading
import uuid
from flask import g, has_request_context, jsonify, request, send_file

OUTPUT_DIR = Path(__file__).resolve().parent / "output"
TRAZAS_FILE = OUTPUT_DIR / "trazas_sigad.jsonl"


class RegistroTrazas:
    def __init__(self, archivo=TRAZAS_FILE):
        self.archivo = Path(archivo)
        self.lock = threading.RLock()
        self.eventos = []

    def registrar(
        self,
        *,
        participant_id="anon",
        session_id="",
        phase="",
        goal_id="",
        goal_version=1,
        artifact_version=1,
        task_id="",
        opportunity_id="",
        attempt_id="",
        skill_id="",
        event_type="",
        rubric_score=None,
        evidence_valid=True,
        bkt_eligible=False,
        bkt_input="none",
        guess_used=None,
        p_before=None,
        predicted_correctness=None,
        p_after=None,
        assistance_received=1,
        assistance_next=1,
        prescription_exposure=False,
        autonomous_completion=False,
        rule_applied="",
        mode="entrenamiento",
        response_text=None,
        model_output=None,
        validator_result="accepted",
        validator_reason="",
        model_id="",
        prompt_version="",
        model_params=None,
    ):
        traza = {
            "participant_id": str(participant_id or "anon"),
            "session_id": str(session_id or ""),
            "event_id": str(uuid.uuid4()),
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "mode": str(mode or "entrenamiento"),
            "phase": str(phase or ""),
            "goal_id": str(goal_id or ""),
            "goal_version": int(goal_version or 1),
            "artifact_version": int(artifact_version or goal_version or 1),
            "task_id": str(task_id or ""),
            "opportunity_id": str(opportunity_id or task_id or ""),
            "attempt_id": str(attempt_id or ""),
            "skill_id": str(skill_id or ""),
            "event_type": str(event_type or ""),
            "rubric_score": rubric_score,
            "evidence_valid": bool(evidence_valid),
            "bkt_eligible": bool(bkt_eligible),
            "bkt_input": str(bkt_input or "none"),
            "guess_used": guess_used,
            "p_before": p_before,
            "predicted_correctness": predicted_correctness,
            "p_after": p_after,
            "assistance_received": int(assistance_received or 1),
            "assistance_next": int(assistance_next or 1),
            "prescription_exposure": bool(prescription_exposure),
            "autonomous_completion": bool(autonomous_completion),
            "rule_applied": str(rule_applied or ""),
            "response_text": response_text,
            "model_output": model_output,
            "validator_result": str(validator_result or "accepted"),
            "validator_reason": str(validator_reason or ""),
            "model_id": str(model_id or ""),
            "prompt_version": str(prompt_version or ""),
            "model_params": model_params if isinstance(model_params, dict) else None,
        }
        if has_request_context() and hasattr(g, "trazas"):
            g.trazas.append(traza)
            return traza
        with self.lock:
            self.eventos.append(traza)
            if len(self.eventos) > 5000:
                self.eventos = self.eventos[-5000:]
            try:
                self.archivo.parent.mkdir(parents=True, exist_ok=True)
                with self.archivo.open("a", encoding="utf-8") as fh:
                    fh.write(json.dumps(traza, ensure_ascii=False) + "\n")
            except OSError:
                pass
        return traza

    def registrar_evaluacion_motor(
        self,
        *,
        participant_id="anon",
        session_id="",
        phase="",
        goal_id="",
        goal_version=1,
        artifact_version=1,
        task_id="",
        opportunity_id="",
        attempt_id="",
        ids_habilidades=None,
        motor=None,
        assistance_received=1,
        mode="entrenamiento",
        response_text=None,
        model_output=None,
        validator_result="accepted",
        validator_reason="",
        model_id="",
        prompt_version="",
        model_params=None,
    ):
        if motor is None:
            return []
        ids_map = ids_habilidades or {}
        creadas = []
        regla = motor.decision.get("regla", "")
        siguiente = motor.decision.get("siguiente_tarea", motor.nivel)
        for k, info in (motor.ultima_evaluacion_bkt or {}).items():
            creadas.append(
                self.registrar(
                    participant_id=participant_id,
                    session_id=session_id,
                    phase=phase,
                    goal_id=goal_id,
                    goal_version=goal_version,
                    artifact_version=artifact_version,
                    task_id=task_id,
                    opportunity_id=opportunity_id or task_id,
                    attempt_id=attempt_id,
                    skill_id=ids_map.get(k, k),
                    event_type="response_evaluated",
                    rubric_score=info.get("rubric_score"),
                    evidence_valid=validator_result == "accepted",
                    bkt_eligible=info.get("bkt_eligible", False),
                    bkt_input=info.get("bkt_input", "none"),
                    guess_used=info.get("guess_used"),
                    p_before=info.get("p_before"),
                    predicted_correctness=info.get("predicted_correctness"),
                    p_after=info.get("p_after"),
                    assistance_received=assistance_received,
                    assistance_next=siguiente,
                    prescription_exposure=info.get("prescription_exposure", False),
                    autonomous_completion=bool(motor.completado_autonomo),
                    rule_applied=regla,
                    mode=mode,
                    response_text=response_text,
                    model_output=model_output,
                    validator_result=validator_result,
                    validator_reason=validator_reason,
                    model_id=model_id,
                    prompt_version=prompt_version,
                    model_params=model_params,
                )
            )
        return creadas

    def resumen(self, session_id=None):
        with self.lock:
            items = [e for e in self.eventos if not session_id or e["session_id"] == session_id]
        por_fase = {}
        por_nivel = {1: 0, 2: 0, 3: 0, 4: 0}
        elegibles = 0
        autonomas = 0
        rechazadas = 0
        for e in items:
            f = e["phase"] or "N/A"
            por_fase[f] = por_fase.get(f, 0) + 1
            lv = e.get("assistance_received", 1)
            if lv in por_nivel:
                por_nivel[lv] += 1
            if e.get("bkt_eligible"):
                elegibles += 1
            if e.get("autonomous_completion"):
                autonomas += 1
            if e.get("validator_result") == "rejected":
                rechazadas += 1
        return {
            "total_eventos": len(items),
            "por_fase": por_fase,
            "por_nivel": por_nivel,
            "observaciones_bkt_elegibles": elegibles,
            "resoluciones_autonomas": autonomas,
            "salidas_rechazadas_validador": rechazadas,
        }


def registrar_trazas(app):
    registro = RegistroTrazas()
    app.extensions["trazas"] = registro

    @app.get("/api/trazas/resumen")
    def resumen_trazas():
        sid = request.args.get("session_id")
        return jsonify(registro.resumen(session_id=sid))

    @app.get("/api/trazas/exportar")
    def exportar_trazas():
        sid = request.args.get("session_id")
        with registro.lock:
            items = [e for e in registro.eventos if not sid or e["session_id"] == sid]
        payload = json.dumps(items, ensure_ascii=False, indent=2).encode("utf-8")
        return send_file(
            io.BytesIO(payload),
            mimetype="application/json",
            as_attachment=True,
            download_name="trazas_sigad_oe3.json",
        )

    return registro
