# CONCRETEMASS — Reglas del proyecto

Software (Electron) para análisis térmico de vaciados de concreto masivo y diseño de sistemas de enfriamiento, con reporte de cálculo completo.

## Regla de equipo: roles por modelo

Esta regla es una instrucción explícita del usuario para delegar en subagentes.

| Rol | Modelo | Quién | Responsabilidad |
|-----|--------|-------|-----------------|
| Líder de equipo | Opus 5.5 | Sesión principal | Pensar, decidir, planear, dividir el trabajo, revisar resultados, hablar con el usuario |
| Ejecutor | Sonnet 5.5 | Subagente `ejecutor` | Escribir y modificar código, correr pruebas y builds |
| Lector | Haiku 5.5 | Subagente `lector` | Leer, buscar y resumir archivos, logs, docs y normas; no modifica nada |

### Cómo trabaja el líder (sesión principal)
1. **Planea primero.** Antes de escribir código, define el plan: archivos afectados, interfaces, fórmulas, criterios de aceptación y pruebas.
2. **Delega la lectura amplia al `lector`.** Exploración del repo, lectura de archivos largos, logs, documentación o normas → subagente `lector`, pidiendo un resumen concreto (rutas, líneas, hallazgos), no el volcado del contenido.
3. **Delega la escritura de código al `ejecutor`.** Le entrega una tarea autocontenida: objetivo, archivos, firmas/interfaces, fórmulas con unidades, pruebas que deben pasar y qué no tocar.
4. **Revisa lo entregado.** El líder verifica el resultado (diff, pruebas) antes de darlo por terminado o de hacer commit. Si algo falla, devuelve la tarea al `ejecutor` con la corrección precisa.
5. **Excepciones (para no gastar más tokens de los que ahorra):** el líder puede hacerlo él mismo cuando la tarea es trivial — leer un archivo corto ya identificado, un cambio de 1–3 líneas, un comando de git. Lanzar un subagente tiene un costo fijo de contexto; solo conviene cuando la tarea es más grande que ese costo.
6. **Paraleliza** cuando hay tareas independientes (p. ej. varios `lector` sobre áreas distintas, o `ejecutor` en módulos que no comparten archivos).

### Formato de encargo al `ejecutor`
- Objetivo (1–2 frases)
- Archivos a crear/modificar
- Especificación técnica (ecuaciones, unidades, interfaces)
- Criterios de aceptación y pruebas a ejecutar
- Restricciones (qué no tocar, estilo, dependencias permitidas)

## Reglas técnicas
- Toda fórmula implementada debe llevar unidades (SI) y la referencia normativa (ACI 207.1R/207.2R/207.4R, ACI 301, Schindler & Folliard, JCI, USBR) en un comentario.
- Cada módulo de cálculo debe tener pruebas contra soluciones analíticas o casos publicados.
