/** Reporte HTML autocontenido (A4, español) con memoria de cálculo en KaTeX. */
import katex from 'katex';
import katexCss from 'katex/dist/katex.min.css?inline';
import type { CalcEntry, FaceBC, ProjectInput, ScenarioId, ScenarioResult } from '../../shared/types';
import { sensorDimensions } from '../../core/sensors';
import { ADJUST_NOTE } from '../sensorAdjust';
import { buildElevationSvg, buildPlanSvg } from './plans';
import { FACE_KIND_LABELS, FORMWORK_LABELS, fmtHours } from '../faceUi';
import { ROLE_COLORS, ROLE_LABELS, concreteBBox, sensorColor, sensorPeak, totalThermocouples } from '../sensorUi';

const SCENARIO_NAMES: Record<ScenarioId, string> = {
  sinEnfriamiento: 'Sin enfriamiento',
  conEnfriamiento: 'Con enfriamiento',
};

const CHART_CAPTIONS: Record<string, string> = {
  temperaturas: 'Temperatura máxima del concreto, temperatura media de superficie y ambiente',
  diferencial: 'Diferencial núcleo–superficie frente al límite',
  fisuracion: 'Índice de fisuración frente al mínimo',
  agua: 'Temperatura de salida del agua y calor removido',
  termocuplas: 'Temperatura predicha en las termocuplas (escenario mostrado en pantalla)',
};

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function tex(src: string, display: boolean): string {
  try {
    return katex.renderToString(src, { displayMode: display, throwOnError: false });
  } catch {
    return `<code>${esc(src)}</code>`;
  }
}

/** Formato numérico: 4 cifras significativas, notación científica para magnitudes extremas. */
function num(v: number, digits = 4): string {
  if (Number.isNaN(v)) return '—';
  if (!Number.isFinite(v)) return v > 0 ? '∞' : '−∞';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e6 || a < 1e-3) return v.toExponential(digits - 1);
  return String(Number(v.toPrecision(digits)));
}

function table(rows: [string, string][]): string {
  return `<table class="kv">${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('')}</table>`;
}

function inputTables(p: ProjectInput): string {
  const m = p.mix;
  const cm = m.cement + m.slag + m.flyAsh;
  const sel = p.bodies.filter((b) => b.selected);
  const geo = sel
    .map((b) => {
      const d = [0, 1, 2].map((i) => (b.bbox.max[i] - b.bbox.min[i]).toFixed(2));
      return `<tr><td>${esc(b.name)}</td><td>${esc(b.ifcType ?? (b.source === 'box' ? 'Bloque' : 'IFC'))}</td><td>${d.join(' × ')} m</td></tr>`;
    })
    .join('');
  const faceRow = (f: FaceBC) => {
    const enc = f.kind === 'encofrado';
    const hasIns = enc || f.kind === 'expuesta';
    const contact = f.kind === 'concretoExistente' || f.kind === 'suelo';
    return `<tr><td>${f.face}</td><td>${FACE_KIND_LABELS[f.kind]}</td>
<td>${enc ? `${esc(FORMWORK_LABELS[f.formworkMaterial])}; R = ${num(f.formworkR)}` : '—'}</td><td>${enc ? fmtHours(f.formworkRemovalH) : '—'}</td>
<td>${hasIns ? num(f.insulationR) : '—'}</td><td>${hasIns && f.insulationR > 0 ? fmtHours(f.insulationRemovalH) : '—'}</td>
<td>${contact ? num(f.contactTemperature) : '—'}</td></tr>`;
  };
  const c = p.cooling;
  const L = c.layout;
  return `
<h2>1. Datos de entrada</h2>
<h3>1.1 Geometría</h3>
<table class="grid"><tr><th>Elemento</th><th>Tipo</th><th>Dimensiones (bbox)</th></tr>${geo}</table>
<h3>1.2 Mezcla de concreto</h3>
${table([
  ['Mezcla', esc(m.name)],
  ['Cemento / escoria / ceniza', `${num(m.cement)} / ${num(m.slag)} / ${num(m.flyAsh)} kg/m³`],
  ['Agua; a/cm', `${num(m.water)} kg/m³; ${cm > 0 ? (m.water / cm).toFixed(3) : '—'}`],
  ['H<sub>cem</sub>', `${num(m.Hcem / 1000)} kJ/kg`],
  ['τ; β; α<sub>u</sub>', `${num(m.tau)} h; ${num(m.beta)}; ${m.autoAlphaU ? 'automático (Mills)' : num(m.alphaU)}`],
  ['E<sub>a</sub>', `${num(m.Ea)} J/mol`],
  ['ρ; c; k', `${num(m.density)} kg/m³; ${num(m.specificHeat)} J/(kg·K); ${num(m.conductivity)} W/(m·K)`],
  ['Dilatación térmica; f′c 28 d', `${num(m.alphaThermal * 1e6)}×10⁻⁶ 1/K; ${num(m.fc28)} MPa`],
  ['Temperatura de colocación', `${num(p.placementTemperature)} °C`],
])}
<h3>1.3 Ambiente y suelo</h3>
${table([
  ['T ambiente media ± amplitud', `${num(p.climate.ambientMean)} ± ${num(p.climate.ambientAmplitude)} °C`],
  ['Viento', `${num(p.climate.wind)} m/s`],
  ['Radiación solar pico; absortividad', `${num(p.climate.solarPeak)} W/m²; ${num(p.climate.solarAbsorptivity)}`],
  ['Hora del vaciado', `${num(p.climate.placementHour)} h`],
  [
    'Suelo',
    p.soil.enabled
      ? `${num(p.soil.depth)} m; ρ=${num(p.soil.density)} kg/m³; c=${num(p.soil.specificHeat)} J/(kg·K); k=${num(p.soil.conductivity)} W/(m·K); T profunda ${num(p.soil.deepTemperature)} °C`
      : 'No modelado',
  ],
])}
<table class="grid"><tr><th>Cara</th><th>Condición</th><th>Encofrado (material; R en m²K/W)</th><th>Retiro encofrado (h)</th><th>Aislamiento / manta R (m²K/W)</th><th>Retiro aislamiento (h)</th><th>T de contacto (°C)</th></tr>${p.faces.map(faceRow).join('')}</table>
<h3>1.4 Enfriamiento</h3>
${
  c.enabled
    ? table([
        ['Tubería D<sub>i</sub> / D<sub>o</sub> / k', `${num(c.pipe.innerDiameter)} / ${num(c.pipe.outerDiameter)} m; ${num(c.pipe.pipeConductivity)} W/(m·K)`],
        ['Caudal por circuito; T de entrada', `${num(c.flowLpm)} L/min; ${num(c.inletTemperature)} °C`],
        ['Operación', `de ${num(c.startH)} h a ${num(c.endH)} h; inversión cada ${c.reverseEveryH > 0 ? num(c.reverseEveryH) + ' h' : 'nunca'}`],
        ['Espaciamiento; capas; recubrimiento', `${num(L.spacing)} m; ${num(L.layerSpacing)} m; ${num(L.cover)} m`],
        ['Eje; circuitos; tramo a manifold', `${L.runAxis}; ${L.circuitMode === 'perLayer' ? 'uno por capa' : 'en serie'}; ${num(L.stubLength)} m`],
        ['Entrada → salida', `${L.inletFace} → ${L.outletFace}`],
      ])
    : '<p>Sin sistema de enfriamiento.</p>'
}
<h3>1.5 Análisis y criterios</h3>
${table([
  ['Duración; dt; dx; snapshots', `${num(p.settings.durationH)} h; ${num(p.settings.dtH)} h; ${num(p.settings.dx)} m; cada ${num(p.settings.snapshotEveryH)} h`],
  ['Criterios', `T máx. ≤ ${num(p.criteria.maxTemperature)} °C; ΔT ≤ ${num(p.criteria.maxDifferential)} °C; I<sub>cr</sub> ≥ ${num(p.criteria.minCrackIndex)}`],
])}`;
}

function entryHtml(e: CalcEntry): string {
  const badge = e.pass === undefined ? '' : e.pass ? '<span class="pass">CUMPLE</span>' : '<span class="fail">NO CUMPLE</span>';
  return `<div class="entry">
<div class="entry-title">${esc(e.title)} ${badge}</div>
<div class="tex">${tex(e.formulaTex, true)}</div>
<div class="tex sub">${tex(e.substitutionTex, true)}</div>
<div class="res">Resultado: <b>${num(e.result)} ${esc(e.unit)}</b> <span class="ref">Ref.: ${esc(e.reference)}</span></div>
</div>`;
}

function memoryHtml(r: ScenarioResult): string {
  const groups = new Map<string, CalcEntry[]>();
  for (const e of r.calcLog) {
    const g = groups.get(e.section) ?? [];
    g.push(e);
    groups.set(e.section, g);
  }
  let out = '';
  for (const [section, list] of groups) out += `<h4>${esc(section)}</h4>${list.map(entryHtml).join('')}`;
  return out || '<p>Sin entradas de cálculo.</p>';
}

function resultsHtml(p: ProjectInput, results: Partial<Record<ScenarioId, ScenarioResult>>): string {
  const list = (['sinEnfriamiento', 'conEnfriamiento'] as ScenarioId[]).filter((s) => results[s]);
  let out = '<h2>3. Resultados</h2>';
  for (const id of list) {
    const r = results[id]!;
    out += `<h3>3.${list.indexOf(id) + 1} ${SCENARIO_NAMES[id]}</h3>
<table class="grid"><tr><th>Criterio</th><th>Valor</th><th>Límite</th><th>Instante (h)</th><th>Estado</th></tr>
${r.checks
  .map(
    (c) =>
      `<tr><td>${esc(c.label)}</td><td>${num(c.value)}</td><td>${num(c.limit)}</td><td>${num(c.atTimeH)}</td><td class="${c.pass ? 'pass' : 'fail'}">${c.pass ? 'CUMPLE' : 'NO CUMPLE'}</td></tr>`,
  )
  .join('')}</table>
<p>T máx. = ${num(r.peak.temperature)} °C a las ${num(r.peak.timeH)} h; ΔT máx. = ${num(r.maxDifferential.value)} °C a las ${num(r.maxDifferential.timeH)} h.</p>`;
  }
  const a = results.sinEnfriamiento;
  const b = results.conEnfriamiento;
  if (a && b) {
    const cr = (r: ScenarioResult) => r.checks.find((c) => c.id === 'crackIndex')?.value ?? NaN;
    out += `<h3>3.${list.length + 1} Comparación sin / con enfriamiento</h3>
<table class="grid"><tr><th></th><th>Sin</th><th>Con</th><th>Reducción</th></tr>
<tr><td>T máx. del concreto (°C)</td><td>${num(a.peak.temperature)}</td><td>${num(b.peak.temperature)}</td><td>${num(a.peak.temperature - b.peak.temperature)} °C</td></tr>
<tr><td>ΔT núcleo–superficie máx. (°C)</td><td>${num(a.maxDifferential.value)}</td><td>${num(b.maxDifferential.value)}</td><td>${num(a.maxDifferential.value - b.maxDifferential.value)} °C</td></tr>
<tr><td>I<sub>cr</sub> mínimo</td><td>${num(cr(a))}</td><td>${num(cr(b))}</td><td>${num(cr(b) - cr(a))} (aumento)</td></tr></table>`;
  }
  void p;
  return out;
}


const m2 = (v: number) => v.toFixed(2);

/** Sección 4: plan de instrumentación con termocuplas (criterio, tabla con medidas, planos SVG, T predicha, representatividad). */
function instrumentationHtml(
  p: ProjectInput,
  results: Partial<Record<ScenarioId, ScenarioResult>>,
  chartImages: Record<string, string>,
): string {
  const sensors = p.sensors ?? [];
  const box = concreteBBox(p.bodies);
  if (!sensors.length || !box) return '';
  const ss = p.sensorSettings;
  const total = totalThermocouples(sensors);
  const scenarios = (['sinEnfriamiento', 'conEnfriamiento'] as ScenarioId[]).filter((s) => results[s]);
  const rows = sensors
    .map((s) => {
      const d = sensorDimensions(s.position, box);
      return `<tr><td><span class="dot" style="background:${ROLE_COLORS[s.role]}"></span>${esc(s.label)}</td><td>${esc(ROLE_LABELS[s.role])}</td><td>${s.set}</td><td>${s.redundancy}</td><td>${m2(s.position[0])}</td><td>${m2(s.position[1])}</td><td>${m2(s.position[2])}</td><td>${m2(d.fromMinX)}</td><td>${m2(d.fromMinY)}</td><td>${m2(d.fromBottom)}</td><td>${m2(d.depthFromTop)}</td><td class="desc">${esc(s.description)}${s.auto || s.description.includes(ADJUST_NOTE) ? '' : ' (ubicación manual)'}</td></tr>`;
    })
    .join('');
  const peakRows = sensors
    .map((s, i) => {
      const cells = scenarios
        .map((sc) => {
          const pk = sensorPeak(results[sc], s.id);
          return `<td>${pk ? num(pk.T, 3) : '—'}</td><td>${pk ? num(pk.timeH, 3) : '—'}</td>`;
        })
        .join('');
      return `<tr><td><span class="dot" style="background:${sensorColor(i)}"></span>${esc(s.label)}</td><td>${esc(ROLE_LABELS[s.role])}</td>${cells}</tr>`;
    })
    .join('');
  const peakHead = scenarios.map((sc) => `<th colspan="2">${SCENARIO_NAMES[sc]}</th>`).join('');
  const peakSub = scenarios.map(() => '<th>T máx (°C)</th><th>t (h)</th>').join('');
  const rep = scenarios
    .map((sc) => {
      const list = results[sc]!.calcLog.filter((e) => e.section === 'Termocuplas');
      return list.length ? `<h4>${SCENARIO_NAMES[sc]}</h4>${list.map(entryHtml).join('')}` : '';
    })
    .join('');
  const tcFig = (key: string, name: string) =>
    chartImages[key]
      ? `<figure><img src="${esc(chartImages[key])}" alt="termocuplas ${esc(name)}" /><figcaption>Temperatura predicha en las termocuplas — ${esc(name)}. Las curvas siguen el orden y el color de la columna “Curva / TC” de la tabla siguiente.</figcaption></figure>`
      : '';
  const perScenario = scenarios.map((sc) => tcFig(`termocuplas-${sc}`, SCENARIO_NAMES[sc])).join('');
  const chart = perScenario || tcFig('termocuplas', 'escenario mostrado en pantalla');
  return `
<h2 class="pagebreak">4. Plan de instrumentación con termocuplas</h2>
<h3>4.1 Criterio de ubicación</h3>
<p>La instrumentación sigue el criterio de ACI 207.1R y de las especificaciones de concreto masivo de los DOT (FDOT, TxDOT): se mide el punto más caliente (núcleo)
y las superficies más frías cercanas para verificar el diferencial de temperatura, con redundancia de ${ss.redundancy} termocupla(s) por punto.</p>
<ul class="lim">
<li><b>Núcleo:</b> celda de concreto más alejada de toda cara con pérdida de calor (distancia euclidiana 3D; el suelo modelado pondera la distancia ×2; con enfriamiento, los tramos de tubería internos al concreto también cuentan como fuentes de pérdida). En caso de empate se toma el centroide de las celdas empatadas contiguas. Se coloca un set por cada franja de máximo ${m2(ss.maxCoreSpacing)} m a lo largo de la dimensión horizontal mayor.</li>
<li><b>Superficie superior, lateral y fondo:</b> en cada set, a ${m2(ss.surfaceDepth)} m de la cara correspondiente, para medir el gradiente núcleo–superficie.</li>
<li><b>Esquina:</b> ${ss.includeCorner ? 'arista vertical superior más expuesta, a ' + m2(ss.surfaceDepth) + ' m de cada una de las tres caras.' : 'no incluida.'}</li>
<li><b>Ambiente:</b> 1.0 m fuera del centro de la cara −Y, a la cota superior. <b>Agua:</b> ${ss.includeWater ? 'entrada y salida de cada circuito.' : 'no incluida.'}</li>
${sensors.some((x) => x.description.includes(ADJUST_NOTE)) ? '<li><b>Ubicación ajustada al pico simulado:</b> los sensores de núcleo (y sus superficies derivadas) se movieron a la celda más caliente del escenario simulado (con enfriamiento si existe); su descripción lo indica en la tabla.</li>' : ''}
<li>Coordenadas redondeadas al milímetro; la T predicha se interpola trilinealmente de la malla en la posición del sensor.</li>
</ul>
<h3>4.2 Ubicación y medidas</h3>
<p>Total: <b>${total}</b> termocuplas en ${sensors.length} puntos. Coordenadas del modelo (X, Y, Z con Z hacia arriba) y medidas de obra referidas al bloque de concreto
(${m2(box.max[0] - box.min[0])} × ${m2(box.max[1] - box.min[1])} × ${m2(box.max[2] - box.min[2])} m). Todas las cotas en m.</p>
<table class="grid tc"><tr><th>Etiqueta</th><th>Rol</th><th>Set</th><th>Cant.</th><th>X</th><th>Y</th><th>Z</th><th>Desde cara −X</th><th>Desde cara −Y</th><th>Altura sobre fondo</th><th>Prof. bajo cara superior</th><th>Descripción</th></tr>${rows}</table>
<h3>4.3 Planos de ubicación</h3>
<figure class="plan">${buildPlanSvg(sensors, box)}<figcaption>Figura: planta de ubicación de termocuplas con cotas desde las caras −X y −Y.</figcaption></figure>
<figure class="plan">${buildElevationSvg(sensors, box)}<figcaption>Figura: elevación de ubicación de termocuplas con cotas desde el fondo (derecha del punto) y desde la cara superior (p, izquierda).</figcaption></figure>
${scenarios.length ? `<h3>4.4 Temperatura predicha en las termocuplas</h3>${chart}
<table class="grid"><tr><th rowspan="2">Curva / TC</th><th rowspan="2">Rol</th>${peakHead}</tr><tr>${peakSub}</tr>${peakRows}</table>
<h3>4.5 Verificación de representatividad</h3>${rep || '<p>Sin verificación en la memoria de cálculo.</p>'}` : ''}`;
}

const LIMITATIONS = [
  'Modelo térmico 3D de volúmenes finitos en malla regular de celdas cúbicas (dx); la geometría se aproxima por voxelización, por lo que las superficies inclinadas o curvas quedan escalonadas y los resultados dependen del tamaño de celda.',
  'Integración temporal con Euler implícito (θ = 1) con una corrección de Picard por paso para la edad equivalente; el resultado depende del paso de tiempo dt.',
  'Hidratación según Schindler & Folliard (2005) con edad equivalente de Arrhenius; los parámetros τ, β, α<sub>u</sub> y E<sub>a</sub> de los presets son valores representativos y deben calibrarse con calorimetría de la mezcla real.',
  'Coeficiente de transferencia h combinado de convección y radiación (Jürges) función solo del viento; no se suma radiación aparte. La radiación solar se aplica solo a caras +z sin encofrado, con perfil senoidal diurno y sin nubosidad ni sombras.',
  'La temperatura ambiente sigue una senoide diaria (máximo a las 15:00); no se modelan lluvia, humedad ni evaporación.',
  'El suelo se modela como medio conductivo con temperatura constante en el fondo del dominio y caras laterales adiabáticas.',
  'Las tuberías se acoplan por celda con resistencia radial en serie (convección interior, pared y radio equivalente de Peaceman), agua con propiedades constantes y temperatura del agua marchada por tramos (efectividad–NTU); no se modela la distorsión local del campo alrededor del tubo ni la pérdida de carga.',
  'Esfuerzo y fisuración simplificados (ACI 207.2R / JCI): σ<sub>t</sub> = K<sub>r</sub>·E<sub>eff</sub>·α·ΔT con K<sub>r</sub> = 0.5 y φ = 1.0, resistencia con ACI 209 y E con ACI 318. No sustituye un análisis termomecánico con restricción real, y el índice se evalúa solo después de t = 12 h.',
  'Termocuplas: la T predicha en cada sensor es una interpolación trilineal de la malla de volúmenes finitos en la posición del sensor; la lectura real de un termopar embebido depende además de su instalación y del retardo del cable y del registrador.',
  'Resultados verificables únicamente dentro de las hipótesis anteriores; el ingeniero responsable debe validar la aplicabilidad al proyecto y contrastar con mediciones en obra.',
];

const CSS = `
@page { size: A4; margin: 18mm 16mm; }
body { font-family: 'Segoe UI', Arial, sans-serif; font-size: 10.5pt; color: #1b2733; line-height: 1.35; }
h1 { font-size: 26pt; color: #1f3a5f; margin: 0 0 6pt; }
h2 { font-size: 15pt; color: #1f3a5f; border-bottom: 2px solid #1f3a5f; padding-bottom: 2pt; margin-top: 18pt; page-break-after: avoid; }
h3 { font-size: 12pt; color: #2b5d9b; margin: 12pt 0 4pt; page-break-after: avoid; }
table.tc { font-size: 8.5pt; }
table.tc td:first-child { white-space: nowrap; }
.dot { display: inline-block; width: 8pt; height: 8pt; border-radius: 50%; margin-right: 4pt; border: 1px solid #555; vertical-align: -1pt; }
td.desc { font-size: 8pt; color: #52606d; }
figure.plan { page-break-inside: avoid; }
figure.plan svg { max-width: 100%; height: auto; }
h4 { font-size: 10.5pt; margin: 10pt 0 3pt; color: #1f3a5f; border-left: 3px solid #2b5d9b; padding-left: 5pt; page-break-after: avoid; }
.cover { text-align: left; padding-top: 70mm; page-break-after: always; }
.cover .sub { font-size: 14pt; color: #52606d; }
.cover .meta { margin-top: 30pt; font-size: 11pt; }
table { border-collapse: collapse; width: 100%; margin: 4pt 0 8pt; }
table.grid th, table.grid td, table.kv th, table.kv td { border: 1px solid #c3ccd5; padding: 2pt 5pt; text-align: left; }
table.grid th, table.kv th { background: #eaf0f7; font-weight: 600; }
table.kv th { width: 38%; }
.entry { border: 1px solid #d5dbe1; border-radius: 3pt; padding: 4pt 8pt; margin: 5pt 0; page-break-inside: avoid; }
.entry-title { font-weight: 600; }
.tex { overflow-x: auto; }
.tex .katex-display { margin: 3pt 0; }
.tex.sub { color: #3e4c59; }
.res { font-size: 10pt; }
.ref { color: #52606d; font-style: italic; margin-left: 10pt; }
.pass { color: #1a7f37; font-weight: 700; }
.fail { color: #b42318; font-weight: 700; }
figure { margin: 8pt 0; page-break-inside: avoid; text-align: center; }
figure img { max-width: 100%; }
figcaption { font-size: 9pt; color: #52606d; }
ul.lim li { margin-bottom: 3pt; }
.pagebreak { page-break-before: always; }
`;

export function buildReportHtml(
  input: ProjectInput,
  results: Partial<Record<ScenarioId, ScenarioResult>>,
  chartImages: Record<string, string> = {},
): string {
  const date = new Date().toLocaleDateString('es', { year: 'numeric', month: 'long', day: 'numeric' });
  const scenarios = (['sinEnfriamiento', 'conEnfriamiento'] as ScenarioId[]).filter((s) => results[s]);
  const memory = scenarios
    .map((s, i) => `<h3>2.${i + 1} ${SCENARIO_NAMES[s]}</h3>${memoryHtml(results[s]!)}`)
    .join('');
  const instr = instrumentationHtml(input, results, chartImages);
  const figures = Object.entries(chartImages)
    .filter(([id]) => !(id.startsWith('termocuplas') && instr))
    .map(
      ([id, url]) =>
        `<figure><img src="${esc(url)}" alt="${esc(id)}" /><figcaption>${esc(CHART_CAPTIONS[id] ?? id)}</figcaption></figure>`,
    )
    .join('');
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><title>Reporte — ${esc(input.name)}</title>
<style>${katexCss}</style><style>${CSS}</style></head>
<body>
<section class="cover">
<h1>Memoria de cálculo térmico</h1>
<div class="sub">Análisis térmico de concreto masivo y sistema de enfriamiento</div>
<div class="meta"><b>Proyecto:</b> ${esc(input.name)}<br><b>Fecha:</b> ${esc(date)}<br><b>Software:</b> CONCRETEMASS</div>
</section>
${inputTables(input)}
<h2 class="pagebreak">2. Memoria de cálculo</h2>
${memory || '<p>Sin resultados calculados.</p>'}
<div class="pagebreak"></div>
${resultsHtml(input, results)}
${figures ? `<h3>Gráficas</h3>${figures}` : ''}
${instr}
<h2>${instr ? '5' : '4'}. Hipótesis y limitaciones</h2>
<ul class="lim">${LIMITATIONS.map((l) => `<li>${l}</li>`).join('')}</ul>
</body></html>`;
}

/** Exporta a PDF: Electron (`exportPdf`) o, en navegador, ventana nueva + print(). */
export async function exportReportPdf(html: string, name: string): Promise<void> {
  const api = window.concretemass;
  if (api?.exportPdf) {
    await api.exportPdf(html, `${name || 'reporte'}.pdf`);
    return;
  }
  const w = window.open('', '_blank');
  if (!w) throw new Error('El navegador bloqueó la ventana del reporte.');
  w.document.open();
  w.document.write(html);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 400);
}
