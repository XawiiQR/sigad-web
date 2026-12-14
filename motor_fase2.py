"""Estimación y política del Plan (F2: K05–K08). Parámetros de prototipo, no calibrados."""
from motor_fase1 import MotorFase1

IDS_HABILIDADES = {
    "coherencia": "K05",
    "calidad": "K06",
    "transformaciones": "K07",
    "estrategia": "K08",
}
NOMBRES_HABILIDADES = {
    "coherencia": "Selección de variables",
    "calidad": "Calidad",
    "transformaciones": "Transformaciones",
    "estrategia": "Estrategia",
}
RUBRICA = {
    "coherencia": "Incluye todas las variables necesarias y justifica cualquier variable adicional.",
    "calidad": "Identifica los problemas con su magnitud, elige un tratamiento y explica su efecto esperado.",
    "transformaciones": "Decide transformar o no hacerlo y lo justifica según el tipo de variable y el análisis previsto.",
    "estrategia": "Define el enfoque (descriptivo, comparativo, relacional o temporal) y el resumen o gráfico previsto, coherentes con el Goal.",
}
HABILIDADES = tuple(RUBRICA)


class MotorFase2(MotorFase1):
    habilidades_definidas = HABILIDADES
