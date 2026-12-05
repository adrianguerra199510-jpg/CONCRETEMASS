# Registro de cambios

## 0.1.3

- Circuitos por capa (1–6): cada capa se divide en franjas, cada una con su serpentín y sus acometidas; sentido del agua alternable (circuitos vecinos, capas o damero) para contraflujo. Ids `C{capa}.{franja}` / `S{franja}`; flechas de entrada/salida por circuito en el visor, tabla de circuitos y planos de tuberías en el reporte, y variantes k / contraflujo y costo por circuito en el optimizador. Proyectos versión 6 (migra los ids de circuito de las termocuplas de agua).
- Visor 3D: casillas para ocultar las tuberías y las flechas de entrada/salida.
- Esfuerzos, índice de fisuración y fisuración con color continuo en las caras y en los cortes (campo promediado a nodos), concreto opaco y corte central por defecto; opción "Ver malla de elementos" para la vista por elementos.

## 0.1.2

- Tuberías sin cruces internos: el serpentín se planifica para empezar en la cara de entrada y terminar en la de salida; despeje mínimo entre tuberías max(0.5·s, 3·Do, 0.15 m) en tramos, retornos, subidas y acometidas; la validación detecta cruces. Si no hay salida libre, la acometida cambia de cara con aviso.
- IFC (Tekla y otros): se ignoran barras, mallas y tendones de refuerzo (se informa cuántos), se lee material y fase, y los modelos lejanos se trasladan al origen.
- Trazado más robusto en circuitos en serie (no se pierden capas al ubicar acometidas) y rutas enderezadas.
- Panel de resultados y panel de datos redimensionables (arrastrar el divisor), maximizar y desacoplar el panel de resultados.
- Gráficas adaptadas al ancho del panel, con leyenda compacta y decimales por unidad; botón Ampliar en ventana flotante con zoom y exportar PNG.
- Vista previa del reporte dentro de la aplicación: índice, zoom, páginas A4, imprimir, exportar PDF.

## 0.1.1

Correcciones y mejoras sobre 0.1.0.

- Corrige tuberías que se salían del concreto (p. ej. zapata + pedestal IFC, losas delgadas): el trazado se hace sobre la forma real, con recubrimiento respecto a toda superficie (caras inclinadas y vacíos internos) y validación; fuera del concreto solo quedan las acometidas rectas.
- Animación en el visor 3D de temperatura, esfuerzo σ₁, índice de fisuración y fisuración (instantánea o acumulada, con volumen fisurado), con barra de reproducción, escala fija, marcas en la línea de tiempo y grabación de video (.webm). Los cortes recortan también tuberías y termocuplas.
- PDF en la aplicación de escritorio: corrige la generación de reportes grandes (> 2 MB), pie «Página X de Y», mensaje de error o «Guardado en…».
- Reporte: referencias normativas reales en lugar de referencias internas; decimales uniformes; anexo de campo compacto por defecto; fórmulas anchas ajustadas al ancho de página; fuentes KaTeX embebidas.
- Panel de resultados: resultados obsoletos atenuados y reporte deshabilitado hasta reejecutar; progreso «Calculando… N %»; leyendas de gráficas y tabla del optimizador más legibles.
- Formas paramétricas: pirámide truncada, prisma y bloque con vacío.
- FEM más rápido: malla fina por defecto y escenarios en paralelo.
- Niveles JCI verificados (JCI 2016): I_cr ≥ 1.85 (P ≈ 5 %, prevención de fisuras), ≥ 1.45 (P ≈ 13 %) y ≥ 1.0 (P ≈ 50 %, limitar el ancho de fisura); la memoria incluye la verificación numérica de la curva de probabilidad P(I_cr). El criterio por defecto (I_cr mínimo 1.45) no cambia.
- Memoria de cálculo: las notas, hipótesis y advertencias ya no muestran «Resultado: 0» ni bloques de fórmula vacíos.
- Mensaje en español cuando el equipo no tiene WebGL (el visor 3D se deshabilita; el análisis y el reporte siguen disponibles).
- Carga diferida de web-ifc (importación IFC) y del generador de reporte con KaTeX, y división del paquete en chunks (three, katex, uplot, web-ifc, lucide).
- Empaquetado Linux: `desktopName` y `syncDesktopName` para el aviso de electron-builder.

## 0.1.0

Primera versión.

- Análisis térmico 3D de vaciados de concreto masivo (volúmenes finitos, Euler implícito) con hidratación de Schindler & Folliard y edad equivalente de Arrhenius.
- Geometría por formas e importación de IFC; vaciado por etapas o capas; suelo modelado.
- Ambiente, viento, radiación solar, encofrados y aislamiento por cara, con programa de retiros.
- Sistema de enfriamiento con tuberías (efectividad-NTU), hidráulica y optimizador del enfriamiento por costo.
- Termocuplas: ubicación automática, redundancia, planos de instrumentación y validación con mediciones de campo.
- Esfuerzos termomecánicos por elementos finitos con fluencia temprana JCI, retracción autógena y por secado (fib MC2010) y ancho de fisura estimado (CIRIA C660 / EN 1992).
- Verificación de criterios (T máx, ΔT, I_cr) con y sin enfriamiento.
- Visor 3D (three.js) con cortes, campos de temperatura y esfuerzo.
- Reporte PDF con memoria de cálculo completa (fórmula, sustitución, resultado, unidad y referencia).
- Aplicación de escritorio Electron (Windows y Linux).
