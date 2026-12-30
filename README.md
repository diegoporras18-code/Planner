# Planner

Tablero de proyectos tipo Monday: clientes, estados, valor del proyecto, margen Fuse y tareas.

## Cómo abrirlo

No necesita instalación ni servidor: abre `index.html` en el navegador.
(Opcional: `python3 -m http.server` y entra a http://localhost:8000.)

Los datos se guardan automáticamente en el navegador (`localStorage`). Usa **Exportar** para descargar una copia en JSON e **Importar** para restaurarla o pasarla a otro equipo.

## Qué hace

- **Proyectos**: tablero agrupado por estado (No ha empezado, En propuesta, En ejecución, En pausa, Listo). Cada celda se edita en línea; el estado se cambia con un clic.
- **Margen Fuse**: escribe el valor del proyecto (`190000000`, `190.000.000` o `190 millones`) y el % de margen; el margen en $ se calcula solo.
- **Plata sembrada, aprobada y caída**: estados Aprobado y Caído. Lo que se cae se ve aparte y no suma en los totales; el resumen muestra sembrado, aprobado, por aprobar y caído.
- **Mes del proyecto**: cada proyecto tiene mes y año (p. ej. Ene 2027); se filtra por año y mes. Las tareas conservan su fecha exacta.
- **Tareas**: abre un proyecto para ver su resumen, estado, margen y tareas (Pendiente, En desarrollo, Listo).
- **Organizar**: buscar, filtrar por estado, ordenar (manual, nombre, cliente, valor, margen, mes, actualización) y arrastrar filas para reordenarlas o moverlas de estado.
- **Resumen general**: totales de valor y margen (sin lo caído, respetando el filtro de mes), distribución por estado, totales por mes y por cliente, y todos los próximos pasos.
- Borrar con opción de deshacer, tema claro/oscuro, vista adaptada a móvil.

Atajos: `N` nuevo proyecto · `/` buscar · `Esc` cerrar panel.

## Versión compartida

En [`worker/`](worker/README.md) está la versión con usuarios y base de datos, para que todo el equipo vea los mismos proyectos.

## Dónde quedan los datos (versión sin usuarios)

Los proyectos se guardan en el navegador de cada persona, no en GitHub. Las actualizaciones no los borran. Planner guarda además hasta 20 **copias automáticas** en ese navegador (una por día de uso, y antes de actualizar, importar, restaurar o eliminar un proyecto); se restauran desde la barra lateral. Si se borran los datos del navegador se pierden también las copias, así que conviene usar **Exportar** de vez en cuando.
