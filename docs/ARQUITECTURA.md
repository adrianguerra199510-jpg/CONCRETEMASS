# CONCRETEMASS — Arquitectura y especificación técnica (MVP)

Contrato de tipos: `src/shared/types.ts` (no modificar sin aprobación del líder).

## 1. Módulos y archivos

| Módulo | Archivos | Depende de |
|---|---|---|
| Núcleo de cálculo (puro TS, sin DOM) | `src/core/hydration.ts`, `boundary.ts`, `pipes.ts`, `thermal.ts`, `criteria.ts`, `analysis.ts` | types |
| Geometría | `src/core/box.ts`, `shapes.ts`, `voxelize.ts`, `pipeLayout.ts`, `src/ifc/importIfc.ts`, `samples/zapata.ifc` | types, web-ifc |
| Visor 3D | `src/renderer/viewer/ThermalViewer.ts`, `colormap.ts`, `ViewerPanel.tsx`, `viewer.css` | types, three |
| UI / flujo | `src/renderer/App.tsx`, `store.ts`, `defaults.ts`, `panels/*.tsx`, `src/worker/analysis.worker.ts`, `src/renderer/report/report.ts`, `charts/*.tsx` | todo lo anterior |

Toda la UI está en español.

## 2. Flujo del usuario
1. **Geometría**: importar IFC (se listan los elementos; el usuario marca cuáles son el vaciado) o crear un bloque paramétrico.
2. **Mezcla**, **ambiente y contornos** (6 caras: encofrado R, retiro), **suelo**.
3. **Análisis previo sin enfriamiento** → T máx, diferencial, índice de fisuración, cumple / no cumple.
4. **Enfriamiento**: tubería, caudal, T de agua, horario, inversión de flujo, trazado (espaciamiento, capas, recubrimiento, eje), **cara de entrada y de salida elegidas haciendo clic en el visor**. Vista previa inmediata del trazado.
5. **Análisis con enfriamiento** → comparación lado a lado.
6. **Reporte** HTML + KaTeX → PDF.

## 3. Método numérico

### 3.1 Discretización
Volúmenes finitos en malla regular de celdas cúbicas `dx` (VoxelGrid). Se deja **1 celda de aire de margen** alrededor del concreto/suelo. Incógnita: T por celda activa (concreto o suelo). Aire = no activo.

Ecuación: ρc ∂T/∂t = ∇·(k∇T) + q̇

Euler implícito (θ = 1), paso `dtH`. Por celda P:

(ρc V/Δt + Σ G_nb + Σ G_bc + G_pipe) T_P − Σ G_nb T_nb = ρc V/Δt T_P^old + Q̇_hid V + Σ G_bc T_amb + q_sol A + G_pipe T_w,in

- Conductancia entre celdas activas: G = A·k_h/dx, con k_h = 2k₁k₂/(k₁+k₂), A = dx².
- Sistema SPD → **PCG con precondicionador Jacobi, sin matriz** (stencil de 7 puntos), tol relativa 1e-8, máx 1000 iter.

### 3.1b Trazado de tuberías sobre la máscara (`src/core/pipeLayout.ts`, `src/core/shapes.ts`)
Causa del defecto original: el trazado usaba el bbox del concreto (o de la etapa) y asumía una sección rectangular llena. En formas con
partes menores que el bbox (zapata + pedestal del IFC: capas a cotas donde solo hay pedestal), caras inclinadas o huecos, los tramos
y retornos caían en aire; en losas delgadas (altura < 2·cover) forzaba una capa al centro sin cumplir el recubrimiento.

Algoritmo (válido para cualquier forma; unidades SI; recubrimiento según ACI 207.1R/207.4R):
1. **Región factible** por etapa: celdas de concreto cuya distancia euclidiana d (EDT exacta, Felzenszwalb) al centro de la celda
   no-concreto más cercana (aire, hueco interno, suelo, borde de malla, celdas de otras etapas) es d ≥ cover; la distancia a la
   superficie es d − dx/2, es decir ≥ cover − dx/2 (tolerancia de discretización, también usada por `validatePipeLayout`).
   Los extremos de cada rango se refinan interpolando d hasta d = cover + dx/2, de modo que en caras alineadas con la malla el
   recubrimiento es exactamente `cover`.
2. **Capas**: cotas z cada `layerSpacing` centradas en el rango z factible (si no cabe más de una, una al centro; si la región es
   vacía, 0 circuitos y la UI avisa). En cada capa, líneas paralelas a `runAxis` cada `spacing`, centradas en el rango factible del
   eje perpendicular de ESA capa. En cada línea, cada intervalo factible contiguo de longitud ≥ 2·dx es un tramo (varios por línea si hay huecos).
3. **Planificación del sentido y del nº de líneas** (el serpentín empieza del lado de la entrada y termina del lado de la salida, sin remiendos):
   (a) con entrada o salida sobre el eje perpendicular a los tramos (eje de apilado), las líneas se barren desde la cara de entrada hacia la de salida
   (en series, el sentido de la primera capa depende de la paridad del nº de capas); (b) con entrada y salida sobre el eje de los tramos, el nº de líneas
   de la capa se ajusta a la paridad requerida (impar si las caras son opuestas, par si es la misma, y en series solo en la última capa) cambiando el
   espaciamiento efectivo: se prefiere reducirlo (n+1 líneas, espaciamiento R/n) y nunca se aumenta más de 10 % (n−1 líneas); p. ej. zapata 8×6 con
   cover 0.5 y spacing 1: 6 líneas → 7 líneas a 0.833 m; (c) con caras adyacentes se combinan (a) y (b).
4. **Serpentín**: tramos ordenados por línea (sentido alternado). Despeje mínimo entre ejes no adyacentes dmin = max(0.5·spacing, 3·D_o, 0.15 m).
   Entre líneas adyacentes: retorno ortogonal directo a una coordenada común (se recortan ambos extremos) si queda en la región y a ≥ dmin de los demás
   tramos; si no, BFS 4-conexo con restricción DURA de despeje (celdas a < dmin de cualquier tramo prohibidas, salvo partida/llegada). Si un tramo no es
   alcanzable, se prueba con los siguientes y el saltado forma un circuito aparte; sin camino, circuito nuevo. En series, las capas se unen con una columna
   vertical (y camino 2D en la capa destino) solo si es libre de cruces; si no, circuito nuevo.
5. **Stubs**: el primer punto es el extremo del tramo del lado de `inletFace` (el último, el de `outletFace`). El stub es UN segmento recto en la dirección
   de la normal que atraviesa el concreto y termina `stubLength` fuera de la superficie real (primera celda del exterior conectado con el borde de la malla;
   los huecos internos no cuentan como exterior). Debe quedar a ≥ dmin de toda otra tubería (misma u otras capas); si no, se desplaza el punto de salida a lo
   largo del tramo extremo; si aun así choca, sale por la cara libre más cercana (aviso: «La salida del circuito N se desplazó a la cara X para evitar cruces»,
   en `generatePipeLayoutDetailed(...).warnings`, mostrado en CoolingPanel); si ninguna cara está libre se recorta el extremo del circuito hasta un vértice con
   salida libre. Si el tramo termina en el lado opuesto a la cara de salida y no hubo planificación posible (formas irregulares), se conecta por dentro con BFS
   de despeje duro hasta la celda libre más cercana a la cara. Nunca se rodea por fuera del concreto.
   **Convención**: el primer y el último segmento de cada circuito son stubs; el validador solo omite esos dos.
8. **Circuitos por capa y sentido del agua** (`circuitsPerLayer = k`, `alternateFlow`; por defecto 1 / `'none'`, sin cambios de resultado):
   - **Franjas.** En cada capa las líneas (perpendiculares a `runAxis`) se reparten en k franjas contiguas con nº de líneas lo más parejo posible
     (formas irregulares: se reparten las líneas *factibles*). Cada franja es un serpentín independiente con sus propios stubs. Una franja necesita ≥ 2 líneas:
     si no, k se reduce para esa capa (en serie, al mínimo de todas las capas) y `warnings` lo informa. En `'series'` hay k circuitos y cada uno recorre su franja
     en todas las capas (subidas verticales dentro de la franja). Los tramos de las franjas vecinas son obstáculos de despeje (dmin) en los retornos y subidas.
   - **Sentido.** `alternateFlow`: `'circuits'` intercambia entrada↔salida en las franjas impares, `'layers'` en las capas impares, `'both'` en damero
     (capa+franja impar); en serie solo las franjas (las capas no aplican, con aviso). Cada circuito usa SUS caras (`inletFace`/`outletFace`) para el barrido,
     la paridad del nº de líneas y los stubs, de modo que empieza en su entrada y termina en su salida sin cruces. Si entrada = salida, el alternado usa la cara
     opuesta para ambas (aviso). `PipeCircuit.inletFace/outletFace` guardan la cara REAL (incluye el desvío de stub a otra cara).
   - **Paridad con k > 1** (perLayer, todas las líneas factibles): se planifica el nº total N ∈ {n, n±1, n±2} (espaciamiento R/(N−1) ≥ dmin y ≤ 1.1·s) y un reparto
     en franjas con la paridad que exige el sentido de cada circuito (±1 línea respecto del reparto parejo); p. ej. 12 líneas, k = 2, caras opuestas: 7 + 5.
   - **Ids** estables: `C{capa+1}.{franja+1}` (perLayer), `S{franja+1}` (series), prefijo `E{etapa+1}-` con varias etapas; si una franja se parte en varios
     circuitos por obstáculos, los adicionales llevan sufijo `b`, `c`… (antes: `C{n}`; los proyectos antiguos con termocuplas de agua `circuitId: 'C1'` no la reencuentran).
   - Longitud total ≈ la de k = 1 (los k serpentines cubren las mismas líneas; la diferencia viene de la paridad y los retornos).
6. `validatePipeLayout(grid, circuits, params)` muestrea los segmentos internos cada dx/4 y verifica concreto con d ≥ cover (distancia a la
   superficie ≥ cover − dx/2) (`kind: 'cover'`) y el despeje ≥ dmin entre ejes de segmentos no adyacentes de cualquier circuito, incluidos los stubs
   (`kind: 'clearance'`; se admiten consecutivos y los separados por un codo más corto que dmin); devuelve `{ ok, violations[{circuitId, point, distance, kind}] }`. CoolingPanel muestra un aviso si hay violaciones o 0 circuitos.
7. **Formas paramétricas** (`shapes.ts`): `makeTruncatedPyramid`, `makePrism` (ear clipping, polígono simple), `makeHollowBox` (superficie interior con
   normales hacia el hueco; la paridad de voxelize lo deja vacío); mallas cerradas orientadas. La UI las ofrece en «Crear bloque paramétrico».

### 3.2 Hidratación (Schindler & Folliard 2005)
- Edad equivalente (Arrhenius, Freiesleben Hansen–Pedersen): Δt_e = exp[(E_a/R)(1/T_r − 1/T)]·Δt, T_r = 296.15 K, R = 8.314 J/(mol·K), T en K. Se usa T = (T^old + T^new)/2 con **una corrección de Picard** por paso (resolver, recalcular fuente, resolver de nuevo).
- Grado de hidratación: α(t_e) = α_u·exp[−(τ/t_e)^β] (t_e y τ en h).
- α_u (Mills, si autoAlphaU): α_u = 1.031·(w/cm)/(0.194 + w/cm) + 0.50·p_FA + 0.30·p_SLAG, máx 1.0. p = fracción en masa del cementante.
- Calor total: H_u = H_cem·p_cem + 461 000·p_SLAG + 1 800 000·p_FA,CaO·p_FA (J/kg), con p_FA,CaO = flyAshCaO.
- C_c = cement + slag + flyAsh (kg/m³).
- Calor liberado en el paso: Q̇ = H_u·C_c·[α(t_e^new) − α(t_e^old)]/Δt (W/m³).
- Elevación adiabática de referencia: ΔT_ad = H_u·C_c·α_u/(ρc).
- Las celdas de suelo no generan calor.

### 3.3 Contornos (caras de celdas activas que tocan aire o el borde de la malla)
- La orientación de la cara (±x, ±y, ±z) decide qué FaceBC aplica.
- `adiabatic` → G_bc = 0.
- `ambient` → G_bc = A / (dx/(2k) + R_f + 1/h), con R_f = formworkR mientras t < formworkRemovalH y 0 después. El término dx/(2k) es la media celda de conducción del centro a la cara (obligatorio: con dx = 0.25 m es comparable a 1/h).
- h combinado convección + radiación (Jürges): h = 5.6 + 3.9v si v ≤ 5 m/s; h = 7.2·v^0.78 si v > 5. **No sumar radiación aparte** (ya está incluida).
- T_amb(t) = mean + amp·sin(2π(hora − 9)/24), donde hora = (placementHour + t_h) mod 24 → máximo a las 15:00.
- Sol solo en caras +z: q_sol = a·G_peak·max(0, sin(π(hora − 6)/12)) W/m², y solo si no hay encofrado (R_f = 0).
- Suelo: celdas de suelo con propiedades SoilProps; la cara inferior del dominio de suelo tiene T fija = deepTemperature (G = A·k/(dx/2)). Las caras laterales del suelo que tocan el borde de la malla son adiabáticas; las caras superiores del suelo que tocan aire usan la BC de '+z'.
- La T inicial del suelo es deepTemperature y la del concreto es placementTemperature.

### 3.3b Tipos de cara (FaceKind) — reemplaza `ambient/adiabatic`
Para la cara de una celda activa que toca aire o el borde de la malla, con orientación f y FaceBC = faces[f]:

| kind | Conductancia G_bc | T externa | Sol |
|---|---|---|---|
| `encofrado` | A / (dx/(2k) + R(t) + 1/h), donde R(t) = formworkR·[t < formworkRemovalH] + insulationR·[t < insulationRemovalH] | T_amb(t) | solo si R(t) = 0 y f = '+z' |
| `expuesta` | A / (dx/(2k) + insulationR·[t < insulationRemovalH] + 1/h) | T_amb(t) | si la R es 0 y f = '+z' |
| `concretoExistente` | A / (dx/(2k) + L_c/k_concreto), L_c = 0.5 m | contactTemperature | no |
| `suelo` | A / (dx/(2k) + L_s/k_suelo), L_s = 1.0 m | contactTemperature | no |
| `adiabatica` | 0 | — | no |

- Si soil.enabled, las celdas de suelo modeladas tienen prioridad: una cara de concreto que toca una celda de suelo es conducción interna, no un contorno.
- Presets de encofrado: `FORMWORK_PRESETS` en types.ts.
- Un encofrado retirado se comporta como `expuesta`.
- Migración de proyectos antiguos: `type: 'adiabatic'` → `adiabatica`. `type: 'ambient'` con R > 0 → `encofrado` personalizado. `type: 'ambient'` con R = 0 → `expuesta`.

### 3.4 Tuberías de enfriamiento (solo en el escenario `conEnfriamiento` y entre startH y endH)
Agua: ρ_w = 998 kg/m³, c_w = 4186 J/(kg·K), μ = 1.0e-3 Pa·s, k_w = 0.60 W/(m·K), Pr = c_w·μ/k_w.
- ṁ = ρ_w·Q (Q = flowLpm/60000 m³/s). Re = 4ṁ/(π·D_i·μ).
- Nu: si Re < 2300 → 3.66 (laminar); si 2300 ≤ Re < 10 000 → Gnielinski con f = (0.79·ln Re − 1.64)^−2, Nu = (f/8)(Re − 1000)Pr / [1 + 12.7·(f/8)^0.5·(Pr^(2/3) − 1)]; si Re ≥ 10 000 → Dittus-Boelter 0.023·Re^0.8·Pr^0.4.
- h_i = Nu·k_w/D_i.
- Resistencia por metro: R' = 1/(h_i·π·D_i) + ln(D_o/D_i)/(2π·k_p) + ln(r_e/r_o)/(2π·k_c), con r_e = 0.208·dx (radio equivalente de Peaceman), r_o = D_o/2. Si r_e ≤ r_o, el último término es 0 y se registra una advertencia en calcLog.
- Cada circuito se subdivide en tramos de longitud ≤ dx/2. Cada tramo se asigna a la celda que contiene su punto medio. Los tramos en celdas no activas no intercambian calor.
- Por tramo de longitud L: NTU = L/(ṁ·c_w·R'), G_pipe = ṁ·c_w·(1 − e^(−NTU)). Se acopla **implícitamente**: G_pipe va a la diagonal y G_pipe·T_w,in al lado derecho, con T_w,in del tramo tomado del paso anterior.
- Tras resolver, se marcha el agua a lo largo del circuito: T_w,out = T_c + (T_w,in − T_c)·e^(−NTU). El primer tramo recibe inletTemperature.
- Inversión: si reverseEveryH > 0 y floor((t − startH)/reverseEveryH) es impar, el circuito se recorre al revés.
- Calor removido total = Σ ṁ·c_w·(T_w,out,circuito − T_in) (W).
- Con k circuitos por capa el caudal sigue siendo POR circuito: caudal total = n_circuitos × q. El primer punto de cada circuito es SU entrada (agua a T_in), también cuando
  el sentido está alternado (contraflujo: el agua fría entra por lados opuestos en circuitos vecinos y reparte la extracción de calor; ACI 207.4R).

### 3.5 Esfuerzo y fisuración (simplificado ACI 207.2R / JCI; en el reporte se declara como simplificación)
- Edad: t_e en días, de la celda de superficie más fría.
- f_c(t) = fc28·t/(4 + 0.85·t) (ACI 209, t en días).
- E(t) = 4700·√f_c(t) MPa (ACI 318). E_eff = E/(1 + φ) con φ = 1.0 (fluencia a edad temprana).
- f_t(t) = 0.33·√f_c(t) MPa (tracción directa).
- σ_t = K_r·E_eff·α·ΔT con K_r = 0.5 y ΔT = diferencial núcleo–superficie.
- I_cr = f_t/σ_t. Si σ_t ≤ 0, se guarda 99.

### 3.6 Resultados
- Series por paso (TimeSeries).
- Snapshots cada snapshotEveryH, más el instante del pico.
- Celdas de superficie: celdas de concreto con al menos una cara en BC `ambient`.
- Diferencial = max T(concreto) − min T(superficie).
- Criterios: T_máx ≤ maxTemperature; diferencial ≤ maxDifferential; mín I_cr ≥ minCrackIndex (evaluado solo después de t = 12 h).

### 3.7 calcLog (memoria de cálculo), mínimo
Composición (C_c, w/cm, p's), α_u, H_u, Q_∞ = H_u·C_c·α_u, ΔT_ad, T_0 + ΔT_ad, ecuación de edad equivalente, ecuación de α(t_e), h por velocidad de viento, U efectivo de cada cara, ṁ, Re, Pr, Nu y la correlación usada, h_i, cada término de R', longitud total de tubería, T_máx, diferencial, f_t, E_eff, σ_t, I_cr en el instante crítico, y cada criterio con cumple / no cumple. Cada entrada lleva fórmula LaTeX, sustitución numérica LaTeX, resultado, unidad y referencia.

**Estructura de la memoria (`src/core/calcSections.ts`, `CALC_SECTIONS`).** Las entradas se ordenan por sección en el orden de una memoria de ingeniería: 1 Datos y propiedades; 2 Hidratación; 3 Propiedades térmicas y método numérico (ecuación de calor, FV, Euler implícito, PCG, Δx, Δt, Fourier, balance global de energía); 4 Contornos; 5 Etapas (también para vaciado único); 6 Enfriamiento (hidráulica, R', NTU, balance de agua, calor y energía removidos); 7 Resultados térmicos; 8 Termocuplas; 9 Esfuerzos (incluye la estimación simplificada ACI 207.2R); 10 Retracción; 11 Ancho de fisura; 12 Verificación de criterios; 13 Optimizador (`optimizerCalcLog`, `src/core/optimizerLog.ts`, solo en el reporte). En el reporte se numeran 2.1, 2.2, … (sin huecos), las entradas idénticas en ambos escenarios se muestran una vez y las demás en subsecciones por escenario; las secciones temáticas remiten a la memoria («ver 2.9»). Tras la sección 12 se agrega la tabla resumen de criterios (T máx, ΔT, I_cr simplificado, I_cr FEM, w_k, A_s,min).

### 3.8 Ubicación automática de termocuplas (`src/core/sensors.ts`)
Base: ACI 207.1R y especificaciones de concreto masivo de los DOT (FDOT, TxDOT). Se instrumentan el punto más caliente (núcleo) y las superficies más frías cercanas para medir el diferencial, con redundancia.

1. **Campo de distancia.** Se calcula la distancia euclidiana 3D (EDT exacta separable, Felzenszwalb) desde cada celda de concreto a la cara de pérdida de calor más cercana, es decir, una cara que toca aire/borde con kind ≠ `adiabatica`, o una cara `concretoExistente`/`suelo`. Las celdas de suelo modeladas cuentan como pérdida reducida: su distancia se pondera ×2 (penetran menos el calor).
2. **Sets de núcleo.** Sea L la dimensión horizontal mayor del concreto. Se usan n = max(1, ceil(L / maxCoreSpacing)) franjas iguales a lo largo de ese eje. En cada franja, el núcleo es la celda de concreto con la distancia máxima. Empate (tolerancia 1e-6·dx): la ganadora es la más cercana al centroide de la franja y la posición es el centroide (redondeado a mm) de la componente conexa de celdas empatadas que contiene a la ganadora.
   Con enfriamiento (circuitos), las celdas de concreto atravesadas por tramos de tubería (muestreo cada dx/4, peso 1.0) también son fuentes en la EDT. Los sensores se ubican una vez por proyecto (con circuitos si cooling.enabled) y se usan en ambos escenarios.
   `deriveSetSensors(grid, faces, core, set, settings)` deriva núcleo, superficie superior/lateral/fondo de un set. La UI puede "ajustar al pico simulado": mueve cada núcleo a la celda más caliente de su franja (escenario con enfriamiento si existe) y marca esos sensores auto = false.
3. **Por cada set:**
   - `superficieSuperior`: misma (x, y) que el núcleo, a surfaceDepth bajo la cara superior del concreto en esa columna.
   - `superficieLateral`: a la cota z del núcleo, buscando en ±x/±y la cara vertical de pérdida más cercana; queda a surfaceDepth hacia adentro de esa cara.
   - `fondo` (si includeBottom): misma (x, y), a surfaceDepth sobre la cara inferior del concreto.
4. **`esquina`** (si includeCorner; uno por vaciado): arista vertical superior del bbox del concreto donde la suma de R de las dos caras laterales en t = 0 es mínima (la más expuesta). En empate, la esquina (−x, −y). Queda a surfaceDepth de cada una de las tres caras. Si ese punto no es concreto, se toma la celda de concreto más cercana.
5. **`ambiente`**: 1.0 m fuera del centro de la cara −y, a la cota superior del concreto. Se registra T_amb.
6. **Agua** (si includeWater y hay circuitos): `aguaEntrada` en el primer punto de cada circuito y `aguaSalida` en el último.
7. **Etiquetas** TC-01, TC-02, ... ordenadas por set (núcleo, sup. superior, sup. lateral, fondo), luego esquina, ambiente y agua. redundancy = settings.redundancy (agua y ambiente = 1).
8. **Posiciones exactas.** Las caras se toman de los límites de celda (con dx alineado al bbox coinciden con la geometría). Las coordenadas se redondean a mm.
9. **Medidas para el reporte** (`sensorDimensions`): distancias a las caras −X y −Y del bbox del concreto, altura sobre el fondo y profundidad bajo la cara superior.
10. **Registro en el análisis.** En cada paso se interpola trilinealmente la T de las celdas activas en la posición de cada sensor; si el punto cae en aire, se usa la celda activa más cercana. Para `ambiente` se usa T_amb(t); para agua, la T de entrada o salida del circuito (NaN si está inactivo).
11. **Verificación de representatividad** (calcLog, sección 'Termocuplas'): |T_máx(sensor de núcleo) − T_máx global| ≤ 2 °C → el sensor es representativo; si no, se recomienda reubicarlo y se informa la celda del pico.

### 3.9 Vaciado por capas o etapas (`src/core/stages.ts` + solver)
- **Modos** (`StageSettings.mode`):
  - `unico`: una etapa a t = 0 con input.placementTemperature. Es el comportamiento anterior y debe dar resultados idénticos.
  - `capas`: capas horizontales [zMin, zMax). `makeLiftStages` divide [zMin, zMax] del concreto en capas de liftHeight (la última absorbe el resto si es menor que 0.5·liftHeight), colocadas cada liftIntervalH con la misma T.
  - `elementos`: cada ConcreteBody pertenece a la etapa que lo lista en bodyIds. Los cuerpos no listados van a una etapa implícita a t = 0.
- **voxelize** registra `grid.bodyOf`. **assignStages** llena `grid.stageOf` y devuelve las etapas ordenadas por placementTimeH. En `capas` se usa el z del centro de la celda.
- **Activación de elementos (element birth).** Una celda de concreto está activa si su etapa ya se colocó: placementTimeH ≤ t_new del paso. Antes de eso se trata como aire (sin conducción ni contorno). Al activarse, T = placementTemperature, t_e = 0, α = 0. El suelo siempre está activo.
- **Contornos dinámicos.** Las caras de una celda activa que tocan una celda aún no colocada son contorno con la FaceBC de su orientación (normalmente la cara superior de una capa queda expuesta con la BC '+z' hasta la siguiente colocación). Las celdas de superficie se recalculan en cada activación.
- **Tuberías.** El circuito de la etapa s está activo entre placement_s + startH y placement_s + endH. La inversión de flujo se cuenta desde placement_s + startH.
- **Trazado.** Con grid.stageOf y más de una etapa con concreto, generatePipeLayout se aplica por etapa sobre la región factible de las celdas de esa etapa (§3.1b; las celdas de otras etapas cuentan como superficie). Ids: `E{s+1}-C{n}`, con circuit.stage = s.
- **Termocuplas.** Se ubican por etapa: la EDT se restringe a las celdas de la etapa, y las interfaces con otras etapas cuentan como fuente de pérdida con peso 1. Hay sets de núcleo, superficie superior, lateral y fondo por etapa, y una esquina por etapa. El sensor de ambiente es uno solo, y los de agua uno por circuito. Las etiquetas son continuas y cada sensor lleva su etapa.
- **Resultados.** Se agrega `stagePeaks` (pico de cada etapa). Las series usan solo celdas activas. En el calcLog, sección 'Etapas': tabla de etapas (nombre, cotas, hora, T de colocación, volumen) y ΔT_ad de cada una. Si alguna T de colocación difiere, T_pico adiabático por etapa.
- La duración del análisis se cuenta desde t = 0. La UI avisa si durationH < última colocación + 120 h.

### 3.10 Optimizador del sistema de enfriamiento (`src/core/optimizer.ts` + pool de workers)
- **Candidatos.** Producto cartesiano de spacings × flows × inletTemperatures × circuitModes × variantes de circuito × insulationOptions × placementTemperatures.
  Variantes (`circuitVariants`, `OptimizerSettings.circuitsPerLayerOptions` ∈ {1,2,…} y `alternateFlowOptions` ∈ {'none','circuits'}; ambos opcionales, por defecto [1] y ['none']):
  k × sentido, pero con k = 1 solo 'none' (sin efecto); p. ej. {1,2}×{none,circuits} = 3 variantes. Se usa layerSpacing = spacing, y el resto del trazado (recubrimiento, eje, caras de entrada y salida, stub) se toma del proyecto. Si hay más de 400 candidatos, la UI avisa.
- **Aplicar un candidato.** Se copia el input con los campos del candidato y cooling.enabled = true.
  - insulationR se suma al de las caras `encofrado`/`expuesta` y deja insulationRemovalH = Infinity si R > 0.
  - placementTemperature se aplica al input, y a las etapas con el mismo desplazamiento respecto a la T base.
- **Cribado.** Malla gruesa: dx = min(screeningDx, spacing/2), dtH = screeningDtH, un solo snapshot. Corre solo el escenario `conEnfriamiento`. Los sensores no se recalculan (sensors = [], porque no afectan el resultado).
- **Costo.**
  - Tubería: pipePerM·L.
  - Circuitos: perCircuit·n_circuitos (manifold, válvula, uniones y mano de obra; `costs.perCircuit`, por defecto 50 $/circuito ≈ 12 m de tubería; opcional, ausente = 0).
  - Aislamiento: insulationPerM2·A_aisl si R > 0, con A_aisl = área de las caras de concreto con kind encofrado o expuesta, calculada desde las celdas de superficie de la malla.
  - Enfriamiento del agua: chillingPerKWh·Σ_circuitos ṁ·c_w·max(0, ambientMean − T_in)·(endH − startH)·3600/3.6e6.
  - Pre-enfriamiento: precoolingPerDegM3·max(0, T_base − T_colocación)·Volumen.
- **Violación relativa.** Por criterio: (T − lím)/lím para T máx y ΔT; (lím − I_cr)/lím para I_cr. violation = máximo de las tres, y governing = el criterio que da ese máximo. Cumple si violation ≤ 0.
- **Orden.** Primero los que cumplen, por costo ascendente. Después los que no, por violación ascendente.
- **Verificación.** Los verifyTop primeros que cumplen (o, si ninguno cumple, los 3 de menor violación) se re-evalúan con dx y dt del análisis, y quedan con verified = true. best = el más barato verificado que cumple. closest = el de menor violación si best es null. baseline = `sinEnfriamiento` con la malla fina.
- **Recomendaciones** (texto):
  - Si gobierna maxDifferential: aumentar el aislamiento de superficie o retrasar el retiro del encofrado. El enfriamiento interno reduce el núcleo, pero el diferencial depende de la superficie.
  - Si gobierna maxTemperature: reducir la T de colocación, el contenido de cemento o usar adiciones, menor espaciamiento o agua más fría.
  - Si gobierna crackIndex: aislamiento y control del diferencial.
  - Si ningún candidato cumple, se indica cuál fue el más cercano y por cuánto.
- **Ejecución.**
  - Las funciones son puras en optimizer.ts: `enumerateCandidates`, `applyCandidate`, `evaluateCandidate(input, spec, mode: 'screen'|'verify')`, `candidateCost`, `rankCandidates`, `buildRecommendations`.
  - El pool tiene N = clamp(hardwareConcurrency − 1, 1, 6) workers `optimizer.worker.ts`. Reporta progreso (evaluados/total) y permite cancelar.
  - El cliente es `src/renderer/optimizerClient.ts`: `runOptimizer(input, handlers) → { cancel() }`, con handlers onProgress(done, total, candidate?), onResult(OptimizerResult) y onError.

### 3.11 Análisis de esfuerzos y agrietamiento (`src/core/mechanical.ts`)
Acoplamiento en un solo sentido, térmico → mecánico, dentro del bucle de runScenario. Si stress.enabled, se hace un paso mecánico cada everyH (múltiplo de dt) con los campos T y t_e actuales.
- **Elementos.**
  - Hexaedros de 8 nodos trilineales, integración 2×2×2, sobre la malla de vóxeles agrupada por `coarsen` (0 = automático: coarsen 1 si los elementos activos ≤ 60 000; si no, 2).
  - Un elemento es concreto si la mayoría de sus celdas son concreto, y suelo si la mayoría son suelo; si no, es inactivo. Su T y su t_e son el promedio de sus celdas activas.
  - Como todos los elementos son cubos iguales, se precalcula una sola **K_e0 (24×24) para E = 1**, y K_e = E_ef·K_e0(ν).
- **Propiedades con la edad** (t_e en días; las de criteria.ts):
  - f_c(t_e) = fc28·t/(4 + 0.85t), E(t_e) = 4700√f_c, f_t = 0.33√f_c.
  - Mínimo E = 0.01·E28 para estabilidad: el concreto fresco prácticamente no toma esfuerzo.
- **Fluencia temprana** (JCI 2016): E_ef = ψ(t)·E(t_e), con ψ = psiEarly si t ≤ psiT1, psiLate si t ≥ psiT2, e interpolación lineal entre ambos (t = t_e en días).
- **Formulación incremental** por paso mecánico i:
  - K(t_i)·Δu = Σ_e ∫ Bᵀ D_e Δε_th,e dV, con Δε_th = α·ΔT_e·[1 1 1 0 0 0]ᵀ y ΔT_e = T_e(t_i) − T_e(t_{i−1}).
  - Δσ_e = D_e(B̄ Δu_e − Δε_th,e), evaluado en el centro del elemento, y σ_e se acumula.
  - Elementos que nacen (etapas o fragua): σ = 0 al activarse y empiezan a acumular desde ese paso.
  - El suelo tiene E = soilE, ν = soilPoisson y α = 0.
- **Apoyos y restricciones.**
  - Base del dominio de suelo empotrada. Caras laterales del suelo en el borde de la malla con apoyo deslizante (normal fija).
  - Nodos en caras `concretoExistente`: empotrados (conservador).
  - Caras `suelo` no modeladas: resortes de balasto, normal k = subgradeModulus·A_trib y tangencial 0.5k, en la diagonal.
  - Si no hay ninguna restricción, se aplican apoyos mínimos 3-2-1 en la cara inferior: solo restricción interna.
  - Peso propio: no se considera (se declara en el reporte). Retracción: ver §3.12.
- **Solver.** PCG con arranque en caliente (Δu del paso anterior, escalado óptimo), tolerancia relativa 1e-6 y máximo 2000 iteraciones; si no converge, se registra una advertencia.
  - **Precondicionador multinivel** (V-cycle simétrico y definido positivo, válido para CG; `MgPrecond` en `mechanical.ts`):
    - Suavizador: Gauss-Seidel por bloques nodales 3×3, hacia adelante antes de la corrección y hacia atrás después (par adjunto ⇒ operador simétrico).
    - Mallas gruesas: agrupación 2×2×2 de elementos, prolongación trilineal nodal P y operador de Galerkin A_c = PᵀAP, ensamblado por elemento (P es local al elemento grueso; el nivel 1 usa PᵀK₀P precalculada por tipo y posición de hijo, escalada por E). Se cumple la consistencia de apoyos: filas de P de gdl fijados y columnas de nodos gruesos coincidentes con apoyos fijados valen 0. Resortes por restricción (suma de filas).
    - Niveles hasta ≤ 300 gdl, donde se resuelve con Cholesky denso.
    - El operador de cada nivel se guarda como stencil de 27 vecinos × bloque 3×3 (también el fino, que sirve para el producto matriz-vector del PCG). La topología se reconstruye solo cuando cambian los elementos activos (rebuild); en cada paso solo se reensamblan los valores con el nuevo E.
  - Con Jacobi por bloques (opción de pruebas `precond: 'jacobi'`) el PCG necesitaba ≈ 85–290 iteraciones; con el multinivel ≈ 10–15 en el proyecto por defecto.
- **Resultados por elemento:** σ₁ = esfuerzo principal máximo (autovalores de la matriz 3×3 simétrica, método analítico), I_cr = f_t/σ₁ (99 si σ₁ ≤ 0) y mín I_cr en el tiempo.
- **Probabilidad de fisuración** (JCI 2016): P = 1 − exp[−(I_cr/0.92)^(−4.29)]. Hay que verificar los coeficientes antes de publicar el reporte, y la referencia se deja en el calcLog.
- **Punto crítico:** el elemento y tiempo con mínimo I_cr global (solo t > 12 h). Su zona es 'superficie' si el elemento toca un contorno, o 'interior' si no.
- **riskVolumeFraction** = V(mín I_cr < criteria.minCrackIndex)/V_concreto.
- **Verificación.** Se agrega el CriteriaCheck 'crackIndexFEM' (mín I_cr FEM ≥ minCrackIndex). Cuando hay FEM, el chequeo simplificado 'crackIndex' se mantiene pero se rotula "Estimación simplificada (ACI 207.2R)".
- **calcLog**, sección 'Esfuerzos':
  - fórmulas de f_c, E, f_t y ψ, sustituidas en el punto crítico;
  - ecuación incremental;
  - σ₁, f_t, I_cr y P en el punto crítico;
  - fracción de volumen en riesgo;
  - restricciones aplicadas, número de elementos e iteraciones;
  - criterio JCI de niveles de I_cr: ≥ 1.75 para prevenir fisuras en estructuras de alta exigencia, ≥ 1.45 para prevenir fisuración, ≥ 1.0 para limitar el ancho de fisura (valores configurables por el usuario).
- **Snapshots mecánicos** en los mismos tiempos que los térmicos, usando el paso mecánico más cercano.
- **Rendimiento.** El proyecto por defecto (coarsen automático = 1, 17 184 elementos, everyH = 3) resuelve el análisis de esfuerzos en ≈ 20 s por escenario en Node; los dos escenarios corren en paralelo, cada uno en su propio worker (`analysisClient.ts`), de modo que "Ejecutar ambos" debe quedar en menos de 60 s.
- **Verificación del solver** (pruebas):
  - Bloque libre con ΔT uniforme y sin restricción: σ ≈ 0.
  - Bloque totalmente empotrado con ΔT uniforme: σ = −E·α·ΔT/(1 − 2ν) (hidrostático).
  - Barra 1D restringida en sus extremos: σ_xx = −E·α·ΔT, con apoyos laterales deslizantes.
  - Placa con gradiente lineal libre: σ ≈ 0.
  - Simetría del campo en una caja simétrica.

### 3.12 Retracción autógena y por secado (fib Model Code 2010, §5.1.9.4.4)
Notación: f_cm = fc28 + 8 MPa, t en días.
- **Coeficientes por clase de cemento** (cementClass):

  | Clase | α_bs | α_ds1 | α_ds2 |
  |---|---|---|---|
  | 32.5N | 800 | 3 | 0.013 |
  | 32.5R_42.5N | 700 | 4 | 0.012 |
  | 42.5R_52.5 | 600 | 6 | 0.012 |

  Atención: en MC2010, α_ds2 multiplica a f_cm en exp(−α_ds2·f_cm). Los valores 0.013/0.012 corresponden a f_cm en MPa. Verifícalo con la referencia antes de implementar y documéntalo en el código.
- **Autógena** (todo elemento de concreto mecánicamente activo):
  - ε_cbs0 = −α_bs·[(0.1·f_cm)/(6 + 0.1·f_cm)]^2.5 × 10⁻⁶.
  - β_bs(t) = 1 − exp(−0.2·√t), con t = t_e en días (edad equivalente, efecto de la temperatura).
  - Incremento libre del paso: Δε_as = autogenousFactor·ε_cbs0·[β_bs(t_e,i) − β_bs(t_e,i−1)]. Solo cuenta desde la activación mecánica (fragua, α ≥ 0.05), así que no se acumula retracción previa a la fragua.
- **Secado** (solo elementos de concreto con al menos una cara en contacto con aire y sin protección):
  - Una cara "seca" si su kind es `expuesta` sin manta vigente (t ≥ insulationRemovalH o insulationR = 0), o `encofrado` después de formworkRemovalH y del retiro del aislamiento. Las caras `concretoExistente`, `suelo` y `adiabatica` no secan.
  - t_s del elemento = primer instante en que alguna de sus caras empieza a secar.
  - ε_cds0 = (220 + 110·α_ds1)·exp(−α_ds2·f_cm) × 10⁻⁶.
  - β_RH = −1.55·[1 − (RH/100)³]·β_s1 para 40 ≤ RH < 99 %, con β_s1 = (35/f_cm)^0.1 ≤ 1. Si RH ≥ 99 % (×β_s1), β_RH = 0.25.
  - β_ds(t − t_s) = √[(t − t_s)/(0.035·h² + (t − t_s))], con h en mm.
  - **h local** del elemento = 2·V/u = 2·size/n_caras_secas (en mm), donde size es el lado del elemento mecánico. Es una simplificación: cada elemento de superficie se trata como un miembro que seca por sus caras expuestas; los elementos interiores no secan. Se declara en el reporte.
  - Incremento libre: Δε_ds = dryingFactor·ε_cds0·β_RH·[β_ds(t_i − t_s) − β_ds(t_{i−1} − t_s)], con t real en días (no equivalente).
- **Acoplamiento.** La deformación libre total del paso es Δε_0 = (α·ΔT + Δε_as + Δε_ds)·[1 1 1 0 0 0]ᵀ. Reemplaza a Δε_th en §3.11, con el mismo módulo efectivo ψ·E.
- **Resultados.**
  - Series en el elemento crítico: deformación térmica, autógena y por secado acumuladas, en µm/m.
  - shrinkageSummary: autógena final promedio y secado máximo en superficie.
- **calcLog**, sección 'Retracción': f_cm, ε_cbs0, β_bs y ε_cbs en el punto crítico y en t_final; ε_cds0, β_s1, β_RH, h local, β_ds y ε_cds en el punto crítico; deformación libre total. Referencia: fib Model Code 2010.
- **Pruebas.**
  - Bloque libre con solo retracción autógena uniforme: σ ≈ 0.
  - Barra empotrada con solo retracción autógena: σ_xx = −ψE·Δε_as acumulada en sentido incremental, en tracción. La prueba se verifica con un paso.
  - Valores de ε_cbs0 y ε_cds0 para f_cm = 38 MPa y clase 42.5N, comparados contra el cálculo a mano.
  - Con includeAutogenous y includeDrying en false, los resultados son idénticos a los de §3.11.

### 3.13 Ancho de fisura estimado (CIRIA C660 + EN 1992-1-1 §7.3)
Se calcula después del análisis FEM en cada escenario, a partir de los resultados mecánicos y sin un modelo de fisuración explícito (el FEM es elástico con envejecimiento).
- **Zonas.**
  - 'critico': el elemento crítico global.
  - 'superior': elementos con cara +z en contorno.
  - 'lateral': elementos con caras ±x/±y en contorno.
  - 'interior': el resto.
  - Por zona se toma el elemento y el instante con mín I_cr (t > 12 h).
- **Deformaciones** (en ese instante):
  - ε_r = σ₁/E_ef, con E_ef = ψ·E(t_e). Es la deformación restringida; ya incluye la restricción real y la fluencia JCI.
  - ε_ctu = f_t(t_e)/E(t_e).
  - Fisurado si I_cr < 1.0. Entonces ε_cr = max(0, ε_r − 0.5·ε_ctu) (CIRIA C660, ec. de deformación inductora de fisura). Si no está fisurado, ε_cr = 0 y w_k = 0.
- **Armadura** (por metro y cara):
  - A_s,prov = (π·φ²/4)·1000/s.
  - h_c,eff = min(2.5·(c + φ/2), h/2), con h = dimensión mínima del elemento de concreto (bbox) en mm.
  - ρ_p,eff = A_s,prov/(1000·h_c,eff).
- **Separación máxima de fisuras:** s_r,max = 3.4·c + 0.425·k₁·φ/ρ_p,eff (EN 1992-1-1 ec. 7.11, con k₂ = 1.0 para tracción pura).
- **Ancho:** w_k = s_r,max·ε_cr. Cumple si w_k ≤ wLimit.
- **Sin armadura** (reinforced = false):
  - Si hay fisura esperada, w_k = NaN y la zona no cumple, con la nota: "Concreto sin armadura superficial: el ancho no se puede controlar; se espera una fisura concentrada. Se recomienda armadura de control de fisuras o reducir la restricción."
  - Si no hay fisura esperada, cumple.
- **A_s,min** (EN 1992-1-1 §7.3.2):
  - A_s,min = k_c·k·f_ct,eff·A_ct/σ_s.
  - k_c = 1.0 (tracción por restricción).
  - k = 1.0 para h ≤ 300 mm, 0.65 para h ≥ 800 mm, e interpolación lineal entre ambos (h en mm, dimensión mínima).
  - f_ct,eff = f_t en el instante crítico.
  - A_ct = 1000·h_c,eff (mm²/m, zona traccionada superficial por cara).
  - σ_s = fyk.
  - Se compara con A_s,prov. Si reinforced = false, pass = false.
- **CriteriaCheck 'crackWidth':** máx w_k de las zonas ≤ wLimit. Si no hay armadura y hay fisura esperada, no cumple.
- **calcLog**, sección 'Ancho de fisura': en el punto crítico, fórmulas y sustitución de ε_r, ε_ctu, ε_cr, h_c,eff, ρ_p,eff, s_r,max, w_k y A_s,min, más la tabla resumen por zona. Referencias: CIRIA C660 (Bamforth 2007), EN 1992-1-1 §7.3 y EN 1992-3.
- Limitación declarada: es una estimación a partir de un análisis elástico sin fisuración explícita. La fisura real redistribuye esfuerzos, y w_k es un valor característico de diseño, no una predicción exacta.
- **Pruebas:** cálculo a mano de s_r,max y w_k con φ = 16, s = 150, c = 50, ε_cr = 100 µε; A_s,min con h = 2500, h_c,eff, k = 0.65; zona no fisurada → w_k = 0; sin armadura y fisurado → NaN y no cumple.

### 3.14 Validación en campo (teórico vs medido)
`FieldValidationSettings` (types.ts) y `src/renderer/validation/`: `fieldValidation.ts` (funciones puras), `fieldCsv.ts` (plantilla e importación), `validationCharts.ts`.
- Instantes t_k = k·Δ (Δ = intervalH) hasta la duración. T_teo = interpolación lineal de `sensorSeries` del escenario elegido; T_med = lectura con |Δt| ≤ Δ/2 más cercana (empate: la más temprana); e = T_med − T_teo; cumple si |e| ≤ tolerancia.
- Estadísticos por sensor y global: n, error medio, RMSE, |e| máx., % dentro de tolerancia; T máx medida vs teórica (serie completa predicha) y desfase del pico (h, positivo = el medido llega después).
- Plantilla CSV: `Fecha/hora; Hora (h); TC-01 teórico (°C); TC-01 medido (°C); …` (UTF-8 con BOM, separador ';' y decimal ',' por defecto; configurables, con ',' como separador el decimal es '.'). Importación: plantilla llena, formato largo (sensor;hora;temperatura) o ancho (hora;TC-01;…), con detección de separador y decimal; acepta fecha/hora en lugar de hora si hay fecha de inicio.
- Panel «10. Validación en campo»; la acción `field/patch` no marca los resultados como desactualizados. Resultados: tarjeta y gráfica por termocupla. Reporte: «Anexo A» (tablas de hasta 4 termocuplas, thead repetido, columnas en blanco para llenar en obra si no hay lecturas, resumen estadístico, gráficas y firma). `projectIO` versión 5 migra proyectos anteriores a los valores por defecto sin lecturas.

## 4. Visor 3D (amigable)
Clase imperativa `ThermalViewer` (three.js, Z arriba, OrbitControls) envuelta en el componente React `ViewerPanel`.

```ts
class ThermalViewer {
  constructor(container: HTMLElement)
  setBodies(bodies: ConcreteBody[]): void            // concreto gris claro, aristas marcadas
  setConcreteOpacity(opacity: number): void          // 0.05–1; transparente → depthWrite=false, tuberías visibles
  setCircuits(circuits: PipeCircuit[], outerDiameter: number): void // TubeGeometry, mínimo 3 cm de grosor visual
  setWaterTemperatures(temps: Float32Array[] | null, range: [number, number]): void // color por vértice
  setInletOutlet(inlet: FaceId, outlet: FaceId, bbox: BBox): void // flechas: entrada azul, salida roja, con etiqueta
  // Con circuitos: flecha de ENTRADA (azul, hacia el concreto) y SALIDA (roja, hacia afuera) en el stub real de cada circuito, con su id corto (C1.2);
  // una etiqueta grande ENTRADA/SALIDA por cara (separadas si una cara tiene ambas). Reporte: tabla de circuitos y planos de tuberías con flechas (`plans.ts: buildPipePlanSvg`).
  setTemperatureField(grid: VoxelGrid | null, temperature: Float32Array | null, range: [number, number]): void
  setSection(axis: 'x'|'y'|'z', enabled: boolean, position01: number, flip: boolean): void
  // Animación (§4.4)
  setAnimationData(data: AnimData | null): void       // resultado + escalas fijas; prepara buffers y la corteza exterior
  setAnimOptions(o: Partial<AnimOptions>): void       // campo, escala global/instante, acumulado, suavizado, superficie
  setAnimPosition(pos: number): void                  // posición fraccionaria de snapshot; recolorea corteza, tapas y volúmenes
  setAnimPlaying(playing: boolean, speed?: number): void
  onAnimFrame(cb): void                               // AnimFrameInfo (leyenda, volumen fisurado)
  renderNow(): HTMLCanvasElement                      // dibuja de inmediato (grabación de video)
  setPickMode(mode: 'none'|'inlet'|'outlet', onPick: (face: FaceId) => void): void // hover resalta la cara del bbox
  onProbe(cb: (p: { point: Vec3; temperature: number | null } | null) => void): void
  setView(preset: 'iso'|'top'|'front'|'side'): void
  fitToModel(): void
  dispose(): void
}
```

- **Secciones**: hasta 3 planos simultáneos (X, Y, Z) con clippingPlanes locales sobre el concreto. En cada plano activo se dibuja una **tapa coloreada con el campo de temperaturas** (DataTexture muestreada de la malla de vóxeles, interpolación trilineal, alfa 0 fuera del concreto). Si no hay resultados, la tapa es gris sólido.
- **Sonda**: al pasar el mouse sobre una tapa se reporta el punto y la temperatura.
- **Colormap**: tipo "turbo" con leyenda en °C.
- **Interacción**: auto-ajuste de cámara, botones de vista (Iso / Planta / Frontal / Lateral), alternar alambre, ejes XYZ y escala.

`ViewerPanel.tsx` props:
```ts
interface ViewerPanelProps {
  bodies: ConcreteBody[];
  circuits: PipeCircuit[];
  pipeOuterDiameter: number;
  inletFace: FaceId; outletFace: FaceId; showInletOutlet: boolean;
  result: ScenarioResult | null;       // escenario mostrado
  snapshotIndex: number;               // índice en result.snapshots (semilla/salto; la animación la mueve el reloj interno, §4.4)
  pickMode: 'none' | 'inlet' | 'outlet';
  onFacePicked: (face: FaceId, mode: 'inlet' | 'outlet') => void;
}
```
La barra de herramientas superpuesta del visor contiene opacidad del concreto, las 3 secciones (casilla + deslizador + invertir), las vistas, alambre y la leyenda. El rango de colores es min/max sobre todos los snapshots del resultado.

### 4.4 Animación de temperatura, esfuerzos y fisuración (`viewer/animation*.ts`, `AnimationBar.tsx`)

**Antes (estado previo).** Solo se animaba el recoloreo de las *tapas de corte* (DataTexture) con el snapshot entero del slider del panel derecho. La superficie exterior del concreto **no** cambiaba de color (gris o color por condición/etapa), las zonas de riesgo («cubos rojos») usaban el **mínimo I_cr en todo el tiempo** (no variaban con t), σ₁/I_cr se tomaban del snapshot entero más cercano (sin interpolar) y el play era un `setInterval` en `ResultsPanel` que despachaba al store en cada paso.

**Ahora.**
- **Reloj único** (`AnimationController`): posición fraccionaria `pos` (índice de snapshot), velocidad (0.5×/1×/2×/4×; 1× = 1 snapshot cada 250 ms), bucle; avanza con `requestAnimationFrame` solo al reproducir y cancela el cuadro al pausar/reconfigurar/desmontar. El estado compartido está en el store (`playing`, `animSpeed`, `animLoop`, `snapshotIndex`): el play del panel y el de la barra del visor son el mismo. Al reproducir **no** se despacha al store en cada snapshot (re-renderizar toda la app a cada paso bajaba los fps a la mitad): el visor se mueve por su cuenta, el reproductor del panel sigue la señal `playbackSignal` y el store recibe el índice al pausar o saltar.
- **Barra de animación** dentro del visor (inferior): ⏮ ◂ ▶/⏸ ▸ ⏭, velocidad, bucle, etiqueta `t = 36.0 h (1 d 12 h)`, deslizador continuo con marcas (T pico, máx σ₁, mín I_cr, nacimiento de etapas; clic = saltar), selector de escenario (si hay ambos), selector de campo, «Acumulado» (modo Fisuración), «Escala por instante», «Suavizar», «Superficie» y «Grabar video». Teclado con el foco en el visor: espacio = play/pausa, ←/→ = paso.
- **Campos animados:** Temperatura (°C), Esfuerzo σ₁ (MPa), Índice de fisuración I_cr y Fisuración, **en la superficie exterior y en los cortes** en cada instante. Los campos por snapshot se interpolan linealmente en el tiempo celda a celda (T) o elemento a elemento (σ₁, I_cr; I_cr saturado a 6 antes de interpolar). Sin dato (NaN: etapa no colocada o elemento inactivo) la superficie se ve gris y la tapa transparente.
- **Superficie exterior:** corteza de **caras expuestas** de la malla de vóxeles (`buildShell`: caras de celdas de concreto colocado cuyo vecino no es concreto; sin caras internas). Geometría construida una vez (y al cambiar el conjunto de etapas colocadas); por cuadro solo se reescribe el atributo de color. T: color por vértice = media de las ≤ 8 celdas que comparten la esquina (suave); σ₁/I_cr: color por cara = elemento mecánico que la contiene (se distingue cada elemento). Con > 60 000 caras la T también va por cara. Con la corteza activa se ocultan las mallas de los cuerpos (quedan aristas y contornos de etapas); el clic derecho de condición de cara sigue funcionando sobre la corteza.
- **Campo nodal continuo (σ₁, I_cr, Fisuración; `viewer/smoothField.ts`).** El concreto se muestra **opaco** en estos campos (el deslizador de transparencia se deshabilita con «En esfuerzos el concreto se muestra opaco» y su valor se restaura al volver a Temperatura). Los valores de elemento se promedian a **nodos** (esquinas de elemento): promedio ponderado por volumen de los ≤ 8 elementos activos (finitos) que comparten el nodo, con un mapa CSR elemento→nodo calculado una vez por malla (por cuadro: nodal = M·elem tras la interpolación temporal; ≈ 1–3 ms). **I_cr nodal** = 1/⟨1/I_cr⟩ (media armónica ponderada, 1/I_cr = σ₁/f_t con tope I_cr ≤ 6): evita que el 99 de «sin tracción» contamine a los vecinos. **Corteza:** color por vértice (Gouraud) muestreando trilinealmente el campo nodal en cada vértice de las caras expuestas (resolución ≈ dx; sin escalones). **Tapas de corte:** misma interpolación trilineal, textura de ≈ 4 px por elemento (máx. 640 px; 256 al reproducir) con filtro lineal. **Fisuración:** mapa de 3 colores con borde suave (rojo I_cr < 1.0, naranja I_cr < criterio, gris claro neutro; transición ±0.08) sobre caras y cortes, sin cubos; «Acumulado» = mínimo en el tiempo del I_cr **por nodo**; el volumen fisurado de la barra sigue calculándose por elementos. Al elegir por primera vez uno de estos campos se activa el Corte Y al centro si no hay cortes (una vez por sesión). **«Ver malla de elementos»** (desactivada por defecto) restaura la vista por elementos (color por cara de elemento y cubos/volúmenes de fisuración, corteza al 18 % en Fisuración) para revisión técnica. Casillas del visor **«Tuberías»** y **«Entrada/Salida»** (estado del visor, no del proyecto): `setPipesVisible` / `setInletOutletVisible` actúan sobre los grupos contenedores y se conservan al reconstruir.
- **Modo Fisuración (vista por elementos):** dentro del concreto translúcido (corteza al 18 %) se dibujan los volúmenes de elementos con **I_cr < 1.0** en rojo sólido («fisuración probable», P ≥ 50 %, JCI 2016) y **1.0 ≤ I_cr < minCrackIndex** en naranja semitransparente («riesgo»). Malla de **caras exteriores de la región** (`regionBoundary`, culling de caras internas, buffers reutilizados con `drawRange`; sin un cubo por elemento). «Acumulado» usa el mínimo I_cr hasta t (`CumulativeMin`: la fisura no se cierra). La barra muestra el volumen fisurado: V = Σ elementos·h³ [m³] y % del volumen total (elementos activos en algún instante; los elementos de borde cuentan como h³ completos).
- **Escala fija:** T = mín/máx de **todos** los snapshots del escenario (enteros); σ₁ = ±máx|σ₁| global (redondeado a 0.1 MPa, centrada en 0); I_cr = niveles JCI fijos 1.85/1.45/1.0 (`stressUi.JCI_LEVELS`). La leyenda muestra la escala y el **máx/mín del instante**. «Escala por instante» usa el rango del cuadro actual.
- **Interpolación:** lineal en el tiempo entre snapshots (opción «Suavizar»); se desactiva a 4× al reproducir (< 2 cuadros por snapshot). Durante la reproducción las tapas se muestrean a 160 px (256 px en reposo). Los buffers de interpolación se reutilizan (sin asignaciones por cuadro).
- **Grabar video:** `canvas.captureStream(30)` + `MediaRecorder` (webm VP9 → VP8) sobre un canvas compuesto (fondo + 3D + tiempo + leyenda con valores del instante). Recorre todo el rango una vez a la velocidad elegida (mín. 3 s); la posición sale del reloj de pared (si el render es lento el video conserva la duración con menos cuadros). Descarga `concretemass-<campo>-<escenario>.webm`.
- **Recursos:** las geometrías no se recrean por cuadro; el rAF se cancela al pausar, al cambiar de resultado y al desmontar; `dispose()` libera corteza, volúmenes y materiales. Gancho de pruebas e2e: `window.__cmViewer` (solo en desarrollo).
- **Pruebas:** `src/renderer/__tests__/animation.test.ts` (interpolación, rangos globales, volumen fisurado, acumulado, marcas, controlador, corteza y regiones con áreas/conteos analíticos).

### 4.1 Clic derecho en una cara y termocuplas en el visor
- **Clic derecho** sobre el concreto: el raycast toma la normal del triángulo y la convierte en FaceId según su eje dominante. Aparece un menú contextual flotante junto al cursor.
  - Título: "Cara +Z (superior)".
  - Opciones: Encofrado / Expuesta / Concreto existente / Suelo / Adiabática.
  - Si es Encofrado: material (Triplay 18 mm, Madera 25 mm, Metálico, Personalizado con R), aislamiento R y horas de retiro de encofrado y aislamiento.
  - Si es Expuesta: manta R y su retiro. Si es contacto: T de contacto.
  - Botones Aplicar / Cancelar. Mientras el menú está abierto, la cara queda resaltada.
  - Nota visible en el menú: "Aplica a todas las caras con esta orientación".
- **Colorear por condición** (activado por defecto antes del análisis): los triángulos del concreto se tiñen según el kind de su orientación. Encofrado: ocre/madera; metálico: gris acero; expuesta: gris concreto; concreto existente: gris oscuro; suelo: marrón; adiabática: blanco con rayado o tono azulado. Se muestra una leyenda pequeña.
- **Termocuplas**: esferas pequeñas (tamaño visual mínimo legible) con color por rol y etiqueta sprite "TC-01", siempre visibles por encima del concreto transparente. Se activan con la casilla "Termocuplas". Al pasar el mouse se muestra un tooltip con etiqueta, rol, coordenadas y medidas. Con resultados, el tooltip incluye la T predicha en el snapshot actual.

### 4.3 Esfuerzos en la UI
- **Panel "9. Esfuerzos y agrietamiento":** activar, intervalo, agrupación, ν, suelo E y ν, balasto, ψ JCI y niveles de I_cr. Subsección "Retracción (fib MC2010)": casillas autógena y secado, clase de cemento, HR % y factores de ajuste.
- **Subsección "Ancho de fisura (CIRIA C660)" del panel 9:** activar, con/sin armadura, φ, s, c, E_s, fyk, k₁ y w_lim.
- **Resultados:** tarjeta con w_k máx vs w_lim y A_s,min vs A_s,prov, y una tabla por zona.
- **Reporte:** subsección "Estimación del ancho de fisura" dentro de la de esfuerzos, con método, fórmulas sustituidas del calcLog, tabla por zona (I_cr, σ₁, ε_r, ε_ctu, ε_cr, s_r,max, w_k, w_lim, cumple), A_s,min, notas y limitación.
- **Gráficas de retracción:** deformación libre en el punto crítico (térmica, autógena, secado y total, en µm/m).
- **Visor.**
  - Selector «Campo» (Temperatura / Esfuerzo σ₁ / Índice de fisuración / Fisuración) en la barra de animación del visor (§4.4), aplicado a la superficie y a las tapas de sección, con leyenda y unidades.
  - La escala de I_cr es divergente: rojo < 1.0, naranja 1.0–1.45, amarillo 1.45–1.85, verde ≥ 1.85 (JCI 2016).
  - Casilla "Zonas con riesgo de fisura": cubos rojos semitransparentes en los elementos con mín I_cr < criterio.
- **Resultados.**
  - Tarjetas: σ₁ máx, mín I_cr (FEM), P y la zona crítica.
  - Gráficas: σ₁ vs f_t en el punto crítico, mín I_cr vs tiempo con líneas de nivel JCI, e I_cr en las termocuplas.
- **Reporte.** Sección "Análisis de esfuerzos y verificación de agrietamiento" con:
  - método e hipótesis;
  - fórmulas de la sección 'Esfuerzos' del calcLog;
  - restricciones;
  - tabla del punto crítico por escenario;
  - gráficas;
  - conclusión: cumple / no cumple y nivel JCI alcanzado;
  - recomendaciones: aislamiento, retiro de encofrado más tardío, juntas o etapas, armadura de control de fisuras.

### 4.2 Etapas y optimizador en la UI
- **Panel "7. Etapas de vaciado".**
  - Selector de modo.
  - En `capas`: altura de capa, intervalo y T, con botón "Generar capas" y tabla editable (nombre, zMin, zMax, hora, T).
  - En `elementos`: tabla de cuerpos con etapa, hora y T.
  - Aviso de duración insuficiente.
- **Visor.**
  - Con resultados, las celdas o capas no colocadas en el tiempo del snapshot no se dibujan como concreto: solo se muestra su contorno en alambre tenue. Para `capas` se usa el cuerpo recortado con dos planos de clipping por capa. Para `elementos`, el cuerpo completo según su etapa.
  - Casilla "Colorear por etapa" con leyenda.
  - El deslizador de tiempo muestra "Capa 2 colocada a las 48 h" cuando corresponde.
- **Resultados.**
  - Tabla de picos por etapa.
  - Líneas verticales punteadas en las gráficas en cada colocación.
- **Panel "8. Optimizador del enfriamiento".**
  - Listas editables separadas por comas: espaciamientos, caudales, T de agua, modos, aislamiento y T de colocación.
  - Costos unitarios, malla de cribado y número de candidatos a verificar.
  - Estimación de número de corridas y tiempo.
  - Botones Ejecutar / Cancelar, con barra de progreso.
- **Resultados del optimizador.**
  - Tarjeta del mejor diseño: parámetros, costo y criterios.
  - Tabla ordenable con cumple / no cumple, criterio gobernante y la marca "verificado".
  - Gráfica de dispersión longitud de tubería vs T máx, coloreada por cumple / no cumple.
  - Botón "Aplicar este diseño", que escribe el candidato en el proyecto (enfriamiento, aislamiento y T de colocación).
  - Recomendaciones.
- **Reporte.**
  - Sección "Etapas de vaciado": tabla y elevación SVG con las capas acotadas y la hora de colocación.
  - Sección "Optimización del sistema de enfriamiento": rango explorado, modelo de costos con fórmulas en KaTeX, los 10 mejores candidatos, el diseño elegido y su justificación, y las recomendaciones.

## 5. Proyecto por defecto (demo)
Zapata de 8 × 6 × 2.5 m sobre suelo (1.5 m). Mezcla de 400 kg/m³ de cemento tipo I, sin adiciones, a/c 0.45, H_cem = 460 kJ/kg, τ = 13.4 h, β = 0.84, E_a = 41 000 J/mol, ρ = 2400, c = 950, k = 2.0, fc28 = 28 MPa, α = 10e-6. Colocación a 25 °C, ambiente 22 ± 6 °C, viento 2 m/s, sol 800 W/m². Caras laterales con encofrado de triplay 18 mm retirado a las 72 h; +z expuesta con manta R = 0.1 retirada a las 168 h; −z suelo (modelado). Termocuplas: autoPlace, profundidad 0.05 m, redundancia 2, separación de núcleos 10 m, esquina, fondo y agua activados. Análisis de 168 h, dt 0.5 h, dx 0.25 m, snapshots cada 6 h. Enfriamiento: HDPE 1" (D_i = 0.0266, D_o = 0.0334, k = 0.4), 20 L/min, 18 °C, de 0 a 120 h, sin inversión, espaciamiento 1.0 m, capas cada 1.0 m, recubrimiento 0.5 m, eje x, entrada '-x', salida '+x', perLayer, stub 0.5 m. Criterios: 70 °C, 19 °C, 1.45.
Esfuerzos: enabled true, everyH 3, coarsen 0, ν 0.18, soilE 50, soilPoisson 0.3, balasto 50, ψ 0.42/0.65/3/5, autógena y secado activados, clase 32.5R_42.5N, HR 60 %, factores 1.0. Ancho de fisura: enabled true, reinforced true, φ 16 mm, s 200 mm, c 75 mm, E_s 200 GPa, fyk 420 MPa, k₁ 0.8, w_lim 0.3 mm.
Etapas: modo `unico`, liftHeight 1.25 m, liftIntervalH 72 h. Optimizador:
- spacings [0.75, 1.0, 1.25]
- flows [15, 25, 40]
- inletTemperatures [12, 18, 24]
- circuitModes ['perLayer']
- insulationOptions [0, 0.5]
- placementTemperatures [25, 20]
- costos: pipePerM 4, insulationPerM2 6, chillingPerKWh 0.05, precoolingPerDegM3 1.5
- screeningDx 0.375, screeningDtH 1.0, verifyTop 3
