"""BKT y andamiaje de la fase Conclusión (F5: K17–K20). Parámetros de prototipo, no calibrados."""
from motor_fase1 import MotorFase1

IDS_HABILIDADES = {
    "respuesta": "K17",
    "evidencia": "K18",
    "limitaciones": "K19",
    "rigor": "K20",
}
NOMBRES_HABILIDADES = {
    "respuesta": "Respuesta",
    "evidencia": "Evidencia",
    "limitaciones": "Limitaciones",
    "rigor": "Prudencia inferencial",
}
RUBRICA = {
    "respuesta": "Responde de forma directa, clara y precisa al Goal vigente.",
    "evidencia": "Sustenta cada afirmación con cifras y patrones verificados en F4.",
    "limitaciones": "Declara restricciones reales de cobertura, faltantes o alcance.",
    "rigor": "Usa lenguaje de asociación y delimita la población y el periodo a los que se aplica la conclusión.",
}
HABILIDADES = tuple(RUBRICA)


class MotorFase5(MotorFase1):
    habilidades_definidas = HABILIDADES
