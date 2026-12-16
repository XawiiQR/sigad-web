# sigad-web

## Rendimiento y modalidad de ayuda

La guía de F1 nivel 2 usa por defecto la orientación local de LightVA, basada en
las variables, la vista y el periodo. Para mantener la generación anterior con
Groq y respaldo local, configura `SIGAD_F1_N2=llm` antes de arrancar.
Mantén una misma configuración durante la recogida de datos y registra qué
versión recibió cada cohorte. Esto no cambia la evaluación de respuestas.

Render instala `psycopg-pool` desde requirements.txt y reutiliza hasta cuatro
conexiones por proceso. Para distinguir latencia de red y servidor, consulta
`Server-Timing` en la respuesta de las API. `proceso` incluye autenticación,
lectura y cálculo. `guardado` mide el guardado posterior de avances y trazas.

## Conoce tus datos

Al iniciar una práctica sin avances, ambos grupos ven la misma ficha antes de F1.
El botón de la barra permite consultarla de nuevo. Los segundos de lectura activa
se guardan en eventos como `tiempo_contexto` (fase 0), separados de `tiempo_activo`.

Para cambiar de conjunto de datos, configura `SIGAD_CSV_PATH` y usa un nombre
distinto para cada versión del CSV. Por ejemplo, para `Data/ventas.csv` ejecuta
`python contexto_dataset.py Data/ventas.csv`. Completa el borrador siguiendo
el ejemplo de `Data/Data.contexto.json`. Puedes añadir el campo de texto
`fuente` si está confirmada.

Cada columna admite cuatro textos en orden, por ejemplo
`"total": ["Ventas", "Importe de la compra", "Es el monto pagado por una compra.", "Permite calcular los ingresos por ventas."]`.
La introducción y F1 comparten estas explicaciones. Las fichas anteriores
con solo grupo y nombre siguen siendo compatibles.

Opcionalmente, genera el borrador con
`python contexto_dataset.py Data/ventas.csv --groq "Cada fila representa una venta en una tienda."`.
Esta opción requiere `GROQ_API_KEY` y envía a Groq los encabezados y las notas.
Omite información sensible. Verifica los significados y evita adelantar hallazgos.

Tras revisar el contenido, renombra `ventas.contexto.borrador.json` a
`ventas.contexto.json` junto al CSV y reinicia el servidor. Si falta la ficha,
es inválida o las columnas difieren, se muestra la versión general. Si reutilizas
un nombre y las mismas columnas, actualiza la ficha manualmente.
