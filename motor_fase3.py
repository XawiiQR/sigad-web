"""BKT y andamiaje de la fase Datos (F3: K09–K12). Parámetros de prototipo, no calibrados."""
from motor_fase1 import MotorFase1

IDS_HABILIDADES = {
    "fidelidad": "K09",
    "ejecucion": "K10",
    "verificacion": "K11",
    "impacto": "K12",
}
NOMBRES_HABILIDADES = {
    "fidelidad": "Fidelidad",
    "ejecucion": "Integridad",
    "verificacion": "Verificación",
    "impacto": "Impacto",
}
RUBRICA = {
    "fidelidad": "Ejecuta el plan vigente o justifica metodológicamente los ajustes.",
    "ejecucion": "Preserva la validez de valores y tipos, y advierte los efectos secundarios de sus operaciones.",
    "verificacion": "Reporta al menos dos indicadores pertinentes con sus valores antes y después de la operación.",
    "impacto": "Explica cómo el cambio afecta la respuesta al Goal (por ejemplo, sesgo o pérdida de cobertura).",
}
HABILIDADES = tuple(RUBRICA)


class MotorFase3(MotorFase1):
    habilidades_definidas = HABILIDADES
