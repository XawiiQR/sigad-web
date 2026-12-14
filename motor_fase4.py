"""BKT y andamiaje de la fase Análisis (F4: K13–K16). Parámetros de prototipo, no calibrados."""
from motor_fase1 import MotorFase1

IDS_HABILIDADES = {
    "seleccion": "K13",
    "supuestos": "K14",
    "lectura": "K15",
    "coherencia": "K16",
}
NOMBRES_HABILIDADES = {
    "seleccion": "Pertinencia analítica",
    "supuestos": "Identificación de patrones",  # Clave histórica de K14 para las trazas BKT.
    "lectura": "Sustento cuantitativo",
    "coherencia": "Interpretación crítica",
}
RUBRICA = {
    "seleccion": "Elige variables y métodos pertinentes para investigar la pregunta.",
    "supuestos": "Identifica correctamente un patrón, contraste, anomalía o ausencia de tendencia en los datos.",
    "lectura": "Un patrón visual correcto merece crédito parcial. Para el crédito completo interpreta al menos una cifra verificable escrita en los hallazgos que sustente el patrón principal.",
    "coherencia": "Relaciona los hallazgos entre sí y con la pregunta, sin generalizar más allá de los datos ni atribuir causas.",
}
HABILIDADES = tuple(RUBRICA)


class MotorFase4(MotorFase1):
    habilidades_definidas = HABILIDADES
