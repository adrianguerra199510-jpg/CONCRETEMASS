/** Reporte HTML autocontenido (A4, español) con memoria de cálculo en KaTeX. */
import katex from 'katex';
import { katexCss } from './katexCss';
import { mapReference } from './references';
import { AUTO_MAX_ELEMENTS } from '../../core/mechanical';
import type { BBox, CalcEntry, FaceBC, PipeCircuit, OptimizerCandidate, OptimizerResult, ProjectInput, ScenarioId, ScenarioResult } from '../../shared/types';
import { sensorDimensions } from '../../core/sensors';
import { coarsenWarning, sectionOrder } from '../../core/calcSections';
import { optimizerCalcLog } from '../../core/optimizerLog';
import { fieldAnnexHtml } from './fieldAnnex';
import { ADJUST_NOTE } from '../sensorAdjust';
import { buildElevationSvg, buildPipePlanSvg, buildPlanSvg } from './plans';
import { buildStageElevationSvg } from './stageSvg';
import { GOVERNING_LABELS, MODE_LABELS, buildScatterSvg, countCandidates, describeCandidate } from '../optimizerUi';
import { STAGE_MODE_LABELS, effectiveStages } from '../stageUi';
import { FACE_KIND_LABELS, FORMWORK_LABELS, fmtHours } from '../faceUi';
import { JCI_LEVELS, jciLevelReached } from '../stressUi';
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
  'icr-fem': 'Mínimo del índice de fisuración (FEM) en el tiempo frente a los niveles JCI',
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

/** Decimales fijos (formato único del reporte): T y ΔT 1 decimal; I_cr, σ y anchos 2 decimales. */
const fx = (v: number, d: number): string => (Number.isFinite(v) ? v.toFixed(d) : '—');
const T1 = (v: number): string => fx(v, 1);
const D2 = (v: number): string => fx(v, 2);

/** Valor de un "Resultado:" del calcLog con el formato único según unidad/título. */
export function formatResult(e: { title: string; unit: string; result: number }): string {
  if (e.unit === '°C' || e.unit === 'K') return T1(e.result);
  if (e.unit === 'MPa' && !/módulo|E_|E =|resistencia a compresión/i.test(e.title) && Math.abs(e.result) < 100) return D2(e.result);
  if ((e.unit === '' || e.unit === '–') && /I_cr|índice de fisuración/i.test(e.title)) return D2(e.result);
  return num(e.result);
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
        ['Operación', `de ${num(c.startH)} h a ${num(c.endH)} h; ${c.reverseEveryH > 0 ? 'inversión cada ' + num(c.reverseEveryH) + ' h' : 'sin inversión'}`],
        ['Espaciamiento; capas; recubrimiento', `${num(L.spacing)} m; ${num(L.layerSpacing)} m; ${num(L.cover)} m`],
        ['Eje; circuitos; tramo a manifold', `${L.runAxis}; ${L.circuitMode === 'perLayer' ? 'uno por capa' : 'en serie'}; ${num(L.stubLength)} m`],
        ['Circuitos por capa; sentido del agua', `${num(L.circuitsPerLayer ?? 1)}; ${SENSE_LABELS[L.alternateFlow ?? 'none']}`],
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

/** Ajusta solo las fórmulas que no caben: font-size proporcional (mín. 70 %) respecto del ancho útil de impresión (≈ A4 con márgenes de 1 cm). */
const FIT_SCRIPT = `(function(){
var MAXW=680,BASE=1.21;
function fit(){
  var ds=document.querySelectorAll('.katex-display');
  for(var i=0;i<ds.length;i++){
    var k=ds[i].querySelector('.katex'); if(!k) continue;
    k.style.fontSize='';
    var avail=Math.min(ds[i].clientWidth||MAXW,MAXW), w=k.getBoundingClientRect().width;
    if(w>avail) k.style.fontSize=(BASE*Math.max(0.7,avail/w)).toFixed(3)+'em';
  }
}
fit();
if(document.fonts&&document.fonts.ready) document.fonts.ready.then(fit);
window.addEventListener('load',fit);
window.addEventListener('beforeprint',fit);
})();`;

function entryHtml(e: CalcEntry): string {
  const badge = e.pass === undefined ? '' : e.pass ? '<span class="pass">CUMPLE</span>' : '<span class="fail">NO CUMPLE</span>';
  // Notas, hipótesis y advertencias: result = NaN (sin valor) y/o fórmula vacía o '—' → solo el texto, sin bloque de fórmula ni línea "Resultado".
  const noFormula = ['', '—', '\\text{—}'].includes(e.formulaTex.trim());
  const hasResult = Number.isFinite(e.result);
  const formula = noFormula ? '' : `<div class="tex">${tex(e.formulaTex, true)}</div>\n<div class="tex sub">${tex(e.substitutionTex, true)}</div>\n`;
  const res = hasResult
    ? `<div class="res">Resultado: <b>${formatResult(e)}${e.unit && e.unit !== '–' ? ' ' + esc(e.unit) : ''}</b> <span class="ref">Ref.: ${esc(mapReference(e.reference))}</span></div>`
    : `<div class="res"><span class="ref">Ref.: ${esc(mapReference(e.reference))}</span></div>`;
  return `<div class="entry">
<div class="entry-title">${esc(e.title)} ${badge}</div>
${formula}${res}
</div>`;
}

const entryKey = (e: CalcEntry) => JSON.stringify([e.title, e.formulaTex, e.substitutionTex, e.result, e.unit, e.pass ?? null]);

interface Memory {
  html: string;
  /** Número de subsección de la memoria ('2.9') o '' si la sección no existe. */
  num: (section: string) => string;
}

const SCENARIO_LIST: ScenarioId[] = ['sinEnfriamiento', 'conEnfriamiento'];

/** Tabla resumen de verificación de criterios por escenario (T máx, ΔT, I_cr simplificado, I_cr FEM, w_k, A_s,min). */
function criteriaSummaryHtml(results: Partial<Record<ScenarioId, ScenarioResult>>): string {
  const list = SCENARIO_LIST.filter((s) => results[s]);
  if (!list.length) return '';
  type Row = { label: string; unit: string; op: string; get: (r: ScenarioResult) => { value: number; limit: number; pass: boolean } | null };
  const chk = (id: string) => (r: ScenarioResult) => {
    const c = r.checks.find((x) => x.id === id);
    return c ? { value: c.value, limit: c.limit, pass: c.pass } : null;
  };
  const rows: Row[] = [
    { label: 'Temperatura máxima T<sub>máx</sub>', unit: '°C', op: '≤', get: chk('maxTemperature') },
    { label: 'Diferencial núcleo–superficie ΔT<sub>máx</sub>', unit: '°C', op: '≤', get: chk('maxDifferential') },
    { label: 'I<sub>cr</sub> mín. — estimación simplificada (ACI 207.2R)', unit: '–', op: '≥', get: chk('crackIndex') },
    { label: 'I<sub>cr</sub> mín. — FEM (JCI)', unit: '–', op: '≥', get: chk('crackIndexFEM') },
    { label: 'Ancho de fisura w<sub>k</sub> máx.', unit: 'mm', op: '≤', get: chk('crackWidth') },
    {
      label: 'Armadura mínima: A<sub>s,prov</sub> ≥ A<sub>s,min</sub> (por cara)', unit: 'mm²/m', op: '≥',
      get: (r) => {
        const a = r.stress?.crackWidth?.asMin;
        return a ? { value: a.AsProvided, limit: a.AsMin, pass: a.pass } : null;
      },
    },
  ];
  const head = list.map((s) => `<th colspan="3">${SCENARIO_NAMES[s]}</th>`).join('');
  const sub = list.map(() => '<th>Valor</th><th>Límite</th><th>Estado</th>').join('');
  const body = rows
    .map((row) => {
      const cells = list
        .map((sc) => {
          const v = row.get(results[sc]!);
          if (!v) return '<td>—</td><td>—</td><td>No evaluado</td>';
          const d = /I<sub>cr|w<sub>k/.test(row.label) ? 2 : 1;
          return `<td>${fx(v.value, d)}</td><td>${row.op} ${num(v.limit)}</td><td class="${v.pass ? 'pass' : 'fail'}">${v.pass ? 'CUMPLE' : 'NO CUMPLE'}</td>`;
        })
        .join('');
      return `<tr><td>${row.label}</td><td>${row.unit}</td>${cells}</tr>`;
    })
    .join('');
  const concl = list
    .map((sc) => {
      const r = results[sc]!;
      const fails = rows.filter((row) => { const v = row.get(r); return v && !v.pass; }).map((row) => row.label);
      return `<li><b>${SCENARIO_NAMES[sc]}:</b> ${fails.length ? `<span class="fail">no cumple</span> — ${fails.join('; ')}.` : '<span class="pass">cumple todos los criterios evaluados</span>.'}</li>`;
    })
    .join('');
  return `<h4>Tabla resumen de verificación de criterios</h4>
<table class="grid"><tr><th rowspan="2">Criterio</th><th rowspan="2">Unidad</th>${head}</tr><tr>${sub}</tr>${body}</table>
<ul class="lim">${concl}</ul>`;
}

/**
 * Memoria de cálculo completa: todas las secciones del calcLog numeradas (2.1, 2.2, …) en el orden canónico.
 * Las entradas idénticas en ambos escenarios se muestran una vez; las específicas, en subsecciones por escenario.
 */
function buildMemory(p: ProjectInput, results: Partial<Record<ScenarioId, ScenarioResult>>, optimizer: OptimizerResult | null): Memory {
  const scenarios = SCENARIO_LIST.filter((s) => results[s]);
  const optLog = optimizer ? optimizerCalcLog(p, optimizer) : [];
  const logs = scenarios.map((s) => results[s]!.calcLog);
  const found: string[] = [];
  for (const e of [...logs.flat(), ...optLog]) if (!found.includes(e.section)) found.push(e.section);
  const names = found.map((n, i) => ({ n, i })).sort((a, b) => sectionOrder(a.n) - sectionOrder(b.n) || a.i - b.i).map((x) => x.n);
  const numMap = new Map(names.map((n, i) => [n, `2.${i + 1}`]));
  if (!names.length) return { html: '<p>Sin entradas de cálculo.</p>', num: () => '' };
  let html = `<p>La memoria presenta, en el orden de una memoria de ingeniería, cada fórmula con su sustitución numérica, resultado, unidad y referencia. ${
    scenarios.length > 1
      ? 'Las entradas idénticas en ambos escenarios se muestran una sola vez; las que difieren se agrupan en las subsecciones «Sin enfriamiento» y «Con enfriamiento».'
      : `Escenario calculado: ${SCENARIO_NAMES[scenarios[0]]}.`
  } Las secciones temáticas del reporte remiten a estos números.</p>`;
  for (const name of names) {
    html += `<h3>${numMap.get(name)} ${esc(name)}</h3>`;
    if (name === 'Optimizador' || scenarios.length === 0) {
      html += optLog.filter((e) => e.section === name).map(entryHtml).join('');
    } else {
      const per = logs.map((l) => l.filter((e) => e.section === name));
      const withData = per.map((l, i) => ({ sc: scenarios[i], list: l })).filter((x) => x.list.length > 0);
      if (withData.length === 1) {
        html += scenarios.length > 1 ? `<p class="hint">Aplica solo al escenario «${SCENARIO_NAMES[withData[0].sc]}».</p>` : '';
        html += withData[0].list.map(entryHtml).join('');
      } else if (withData.length === 2) {
        const k0 = new Set(per[0].map(entryKey));
        const k1 = new Set(per[1].map(entryKey));
        const common = per[0].filter((e) => k1.has(entryKey(e)));
        const only = [per[0].filter((e) => !k1.has(entryKey(e))), per[1].filter((e) => !k0.has(entryKey(e)))];
        const hasSpec = only[0].length > 0 || only[1].length > 0;
        if (!hasSpec) html += common.map(entryHtml).join('');
        else {
          let sub = 0;
          const m = numMap.get(name);
          if (common.length) html += `<h4>${m}.${++sub} Común a ambos escenarios</h4>${common.map(entryHtml).join('')}`;
          only.forEach((l, i) => {
            if (l.length) html += `<h4>${m}.${++sub} ${SCENARIO_NAMES[scenarios[i]]}</h4>${l.map(entryHtml).join('')}`;
          });
        }
      }
    }
    if (name === 'Verificación de criterios') html += criteriaSummaryHtml(results);
  }
  return { html, num: (s) => numMap.get(s) ?? '' };
}

/** Índice (tabla de contenido): asigna ids a los encabezados h2/h3 numerados y devuelve el cuerpo con ids y la lista. */
function withToc(body: string): { body: string; toc: string } {
  const items: { level: 2 | 3; id: string; text: string }[] = [];
  let n = 0;
  const out = body.replace(/<h([23])( class="[^"]*")?>([\s\S]*?)<\/h\1>/g, (m, lv: string, cls: string | undefined, inner: string) => {
    const text = inner.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
    if (!/^(\d+(\.\d+)*[.\s]|Anexo|A\.\d)/.test(text)) return m;
    const id = `sec-${++n}`;
    items.push({ level: lv === '2' ? 2 : 3, id, text });
    return `<h${lv} id="${id}"${cls ?? ''}>${inner}</h${lv}>`;
  });
  const toc = `<section class="toc"><h1 class="toc-title">Índice</h1>${items
    .map((it) => `<div class="toc${it.level}"><a href="#${it.id}">${esc(it.text)}</a></div>`)
    .join('')}</section>`;
  return { body: out, toc };
}

const FACE_SHORT: Record<string, string> = { '-x': '−X', '+x': '+X', '-y': '−Y', '+y': '+Y', '-z': '−Z', '+z': '+Z' };
const SENSE_LABELS: Record<string, string> = {
  none: 'todos los circuitos con el mismo sentido',
  circuits: 'alternado entre circuitos vecinos de cada capa (contraflujo)',
  layers: 'alternado por capa',
  both: 'alternado en damero (capa y franja)',
};

/**
 * Circuitos de enfriamiento: tabla (id, capa, franja, entrada → salida, longitud, caudal), nota del sentido del agua y planos de
 * tuberías con flechas de sentido. Longitud = suma de segmentos (m); caudal por circuito = q (L/min) y total = n·q.
 */
export function circuitsHtml(p: ProjectInput, circuits: PipeCircuit[], box: BBox): string {
  if (!circuits.length) return '';
  const L = p.cooling.layout;
  const len = (c: PipeCircuit) => c.points.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - c.points[i][0], q[1] - c.points[i][1], q[2] - c.points[i][2]), 0);
  const q = p.cooling.flowLpm;
  const fc = (f: string | undefined) => (f ? FACE_SHORT[f] ?? f : '—');
  const rows = circuits
    .map((c) => `<tr><td>${esc(c.id)}</td><td>${c.layer !== undefined ? c.layer + 1 : '—'}</td><td>${c.band !== undefined ? c.band + 1 : '—'}</td><td>${fc(c.inletFace ?? L.inletFace)} → ${fc(c.outletFace ?? L.outletFace)}</td><td>${num(len(c), 3)}</td><td>${num(q)}</td></tr>`)
    .join('');
  const k = L.circuitsPerLayer ?? 1;
  const sense = L.alternateFlow ?? 'none';
  const layers = [...new Set(circuits.map((c) => c.layer ?? 0))].sort((a, b) => a - b);
  const shown = layers.length <= 4 ? layers : [0, 1, 2, 3].map((i) => layers[Math.round((i * (layers.length - 1)) / 3)]);
  const figs = shown.map((l) => `<figure class="plan">${buildPipePlanSvg(circuits, box, 'plan', l)}<figcaption>Planta de tuberías, capa ${l + 1}: sentido del agua por circuito.</figcaption></figure>`).join('');
  return `<h4>Circuitos de enfriamiento</h4>
<p>${circuits.length} circuito(s); ${k} por capa; sentido del agua: ${SENSE_LABELS[sense]}. Caudal por circuito q = ${num(q)} L/min; caudal total = ${circuits.length} × ${num(q)} = <b>${num(circuits.length * q)} L/min</b>. La entrada es el primer extremo de cada circuito (agua fría a ${num(p.cooling.inletTemperature)} °C); con sentido alternado el agua fría entra por la cara opuesta en los circuitos alternados (contraflujo), que reparte la extracción de calor entre ambos lados del elemento (ACI 207.4R).</p>
<table class="grid"><tr><th>Circuito</th><th>Capa</th><th>Franja</th><th>Entrada → salida</th><th>Longitud (m)</th><th>Caudal (L/min)</th></tr>${rows}</table>
${figs}<figure class="plan">${buildPipePlanSvg(circuits, box, 'elev')}<figcaption>Elevación de tuberías: capas y stubs de entrada (azul) y salida (rojo).</figcaption></figure>`;
}

function resultsHtml(p: ProjectInput, results: Partial<Record<ScenarioId, ScenarioResult>>, ref: (section: string) => string = () => ''): string {
  const list = (['sinEnfriamiento', 'conEnfriamiento'] as ScenarioId[]).filter((s) => results[s]);
  let out = '<h2>3. Resultados</h2>';
  for (const id of list) {
    const r = results[id]!;
    out += `<h3>3.${list.indexOf(id) + 1} ${SCENARIO_NAMES[id]}</h3>
<table class="grid"><tr><th>Criterio</th><th>Valor</th><th>Límite</th><th>Instante (h)</th><th>Estado</th></tr>
${r.checks
  .map(
    (c) =>
      `<tr><td>${esc(c.label)}</td><td>${fx(c.value, c.id === 'maxTemperature' || c.id === 'maxDifferential' ? 1 : 2)}</td><td>${num(c.limit)}</td><td>${T1(c.atTimeH)}</td><td class="${c.pass ? 'pass' : 'fail'}">${c.pass ? 'CUMPLE' : 'NO CUMPLE'}</td></tr>`,
  )
  .join('')}</table>
<p>T máx. = ${T1(r.peak.temperature)} °C a las ${T1(r.peak.timeH)} h; ΔT máx. = ${T1(r.maxDifferential.value)} °C a las ${T1(r.maxDifferential.timeH)} h.${ref('Verificación de criterios') ? ` Verificación completa y tabla resumen en la memoria de cálculo, sección ${ref('Verificación de criterios')}.` : ''}</p>${id === 'conEnfriamiento' ? circuitsHtml(p, r.circuits, concreteBBox(p.bodies) ?? { min: [0, 0, 0], max: [1, 1, 1] }) : ''}`;
  }
  const a = results.sinEnfriamiento;
  const b = results.conEnfriamiento;
  if (a && b) {
    const cr = (r: ScenarioResult) => r.checks.find((c) => c.id === 'crackIndex')?.value ?? NaN;
    out += `<h3>3.${list.length + 1} Comparación sin / con enfriamiento</h3>
<table class="grid"><tr><th></th><th>Sin</th><th>Con</th><th>Cambio</th></tr>
<tr><td>T máx. del concreto (°C)</td><td>${T1(a.peak.temperature)}</td><td>${T1(b.peak.temperature)}</td><td>${T1(b.peak.temperature - a.peak.temperature)} °C</td></tr>
<tr><td>ΔT núcleo–superficie máx. (°C)</td><td>${T1(a.maxDifferential.value)}</td><td>${T1(b.maxDifferential.value)}</td><td>${T1(b.maxDifferential.value - a.maxDifferential.value)} °C</td></tr>
<tr><td>I<sub>cr</sub> mínimo (${a.stress && b.stress ? 'estimación simplificada ACI 207.2R' : 'simplificado'})</td><td>${D2(cr(a))}</td><td>${D2(cr(b))}</td><td>${D2(cr(b) - cr(a))}</td></tr>${
      a.stress && b.stress
        ? `<tr><td>I<sub>cr</sub> mínimo FEM</td><td>${D2(a.stress.critical.crackIndex)}</td><td>${D2(b.stress.critical.crackIndex)}</td><td>${D2(b.stress.critical.crackIndex - a.stress.critical.crackIndex)}</td></tr>`
        : ''
    }</table>`;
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
  n = 4,
  ref: (section: string) => string = () => '',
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
      const list = results[sc]!.calcLog.filter((e) => e.section === 'Termocuplas' && e.pass !== undefined);
      if (!list.length) return '';
      const ok = list.filter((e) => e.pass).length;
      return `<li><b>${SCENARIO_NAMES[sc]}:</b> ${ok} de ${list.length} sensores de núcleo son representativos (|T<sub>máx,TC</sub> − T<sub>máx</sub>| ≤ 2 °C)${ok < list.length ? ' — <span class="fail">reubicar los restantes</span>' : ' — <span class="pass">CUMPLE</span>'}.</li>`;
    })
    .join('');
  const repRef = ref('Termocuplas');
  const tcFig = (key: string, name: string) =>
    chartImages[key]
      ? `<figure><img src="${esc(chartImages[key])}" alt="termocuplas ${esc(name)}" /><figcaption>Temperatura predicha en las termocuplas — ${esc(name)}. Las curvas siguen el orden y el color de la columna “Curva / TC” de la tabla siguiente.</figcaption></figure>`
      : '';
  const perScenario = scenarios.map((sc) => tcFig(`termocuplas-${sc}`, SCENARIO_NAMES[sc])).join('');
  const chart = perScenario || tcFig('termocuplas', 'escenario mostrado en pantalla');
  return `
<h2 class="pagebreak">${n}. Plan de instrumentación con termocuplas</h2>
<h3>${n}.1 Criterio de ubicación</h3>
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
<h3>${n}.2 Ubicación y medidas</h3>
<p>Total: <b>${total}</b> termocuplas en ${sensors.length} puntos. Coordenadas del modelo (X, Y, Z con Z hacia arriba) y medidas de obra referidas al bloque de concreto
(${m2(box.max[0] - box.min[0])} × ${m2(box.max[1] - box.min[1])} × ${m2(box.max[2] - box.min[2])} m). Todas las cotas en m.</p>
<table class="grid tc"><tr><th>Etiqueta</th><th>Rol</th><th>Set</th><th>Cant.</th><th>X</th><th>Y</th><th>Z</th><th>Desde cara −X</th><th>Desde cara −Y</th><th>Altura sobre fondo</th><th>Prof. bajo cara superior</th><th>Descripción</th></tr>${rows}</table>
<h3>${n}.3 Planos de ubicación</h3>
<figure class="plan">${buildPlanSvg(sensors, box)}<figcaption>Figura: planta de ubicación de termocuplas con cotas desde las caras −X y −Y.</figcaption></figure>
<figure class="plan">${buildElevationSvg(sensors, box)}<figcaption>Figura: elevación de ubicación de termocuplas con cotas desde el fondo (derecha del punto) y desde la cara superior (p, izquierda).</figcaption></figure>
${scenarios.length ? `<h3>${n}.4 Temperatura predicha en las termocuplas</h3>${chart}
<table class="grid"><tr><th rowspan="2">Curva / TC</th><th rowspan="2">Rol</th>${peakHead}</tr><tr>${peakSub}</tr>${peakRows}</table>
<h3>${n}.5 Verificación de representatividad</h3>${rep ? `<ul class="lim">${rep}</ul>` : '<p>Sin verificación en la memoria de cálculo.</p>'}${repRef ? `<p>El detalle de cada verificación está en la memoria de cálculo, sección <b>${repRef}</b> (Termocuplas).</p>` : ''}` : ''}`;
}

const STRESS_SCENARIOS: ScenarioId[] = ['sinEnfriamiento', 'conEnfriamiento'];

/** Sección "Análisis de esfuerzos y verificación de agrietamiento" (ARQUITECTURA §4.3). '' si ningún escenario trae `stress`. */
function stressHtml(p: ProjectInput, results: Partial<Record<ScenarioId, ScenarioResult>>, chartImages: Record<string, string>, n: number, ref: (section: string) => string): string {
  const list = STRESS_SCENARIOS.filter((sc) => results[sc]?.stress);
  if (!list.length) return '';
  const st = p.stress;
  const crit = p.criteria.minCrackIndex;
  const first = results[list[0]]!.stress!;
  const eg = first.elementGrid;
  const coarsenTxt = eg.coarsen > 1 ? `${eg.coarsen}×${eg.coarsen}×${eg.coarsen} celdas por elemento` : 'una celda por elemento';
  const method = `<p>Se resuelve un modelo termomecánico por elementos finitos con acoplamiento en un solo sentido (térmico → mecánico): el campo de temperaturas y la edad equivalente del análisis térmico alimentan un paso mecánico cada ${num(st?.everyH ?? NaN)} h.
Los elementos son hexaedros trilineales de 8 nodos con integración 2×2×2 sobre la malla de vóxeles agrupada (${coarsenTxt}; elemento de ${num(eg.size)} m, malla ${eg.nx}×${eg.ny}×${eg.nz}). La formulación es incremental: K(t<sub>i</sub>)·Δu = Σ<sub>e</sub> ∫ B<sup>T</sup> D<sub>e</sub> Δε<sub>th,e</sub> dV, con Δε<sub>th</sub> = α·ΔT<sub>e</sub>·[1 1 1 0 0 0]<sup>T</sup>, y los esfuerzos se acumulan por elemento. El sistema se resuelve con gradiente conjugado con precondicionador multinivel (ciclo V simétrico, suavizado Gauss-Seidel por bloques 3×3, agrupación 2×2×2 de Galerkin PᵀAP y factorización de Cholesky en la malla más gruesa). La agrupación automática usa una celda por elemento si hay hasta ${AUTO_MAX_ELEMENTS.toLocaleString('es').replace(/\u00a0/g, ' ')} elementos activos y 2×2×2 en caso contrario.</p>
<ul class="lim">
<li>Propiedades con la edad equivalente t<sub>e</sub>: f<sub>c</sub>(t<sub>e</sub>) = f′<sub>c28</sub>·t/(4 + 0.85·t) (ACI 209), E = 4700·√f<sub>c</sub> (ACI 318), f<sub>t</sub> = 0.33·√f<sub>c</sub> (ACI 207.2R); E mínimo = 0.01·E<sub>28</sub> para el concreto fresco.</li>
<li>Fluencia temprana (JCI 2016): E<sub>ef</sub> = ψ·E con ψ = ${num(st?.psiEarly ?? NaN)} hasta ${num(st?.psiT1 ?? NaN)} d, ψ = ${num(st?.psiLate ?? NaN)} desde ${num(st?.psiT2 ?? NaN)} d e interpolación lineal entre ambos.</li>
<li>Poisson del concreto ν = ${num(st?.poissonConcrete ?? NaN)}; suelo modelado con E = ${num(st?.soilE ?? NaN)} MPa, ν = ${num(st?.soilPoisson ?? NaN)} y α = 0.</li>
<li>Los elementos que nacen (etapas de vaciado o fragua) parten con σ = 0. No se considera el peso propio; la retracción se trata en la subsección ${n}.3.</li>
<li>Índice de fisuración I<sub>cr</sub> = f<sub>t</sub>/σ<sub>1</sub> con σ<sub>1</sub> = esfuerzo principal máximo (tracción +); I<sub>cr</sub> = 99 si σ<sub>1</sub> ≤ 0. Probabilidad de fisuración (JCI 2016): P = 1 − exp[−(I<sub>cr</sub>/0.92)<sup>−4.29</sup>]; la curva reproduce los niveles de la guía (I<sub>cr</sub> = 1.0 ↔ P ≈ 50 %; I<sub>cr</sub> ≥ 1.85 ↔ P ≤ 5 %).</li>
<li>Criterio de verificación: mín I<sub>cr</sub> (t &gt; 12 h) ≥ ${num(crit)}. Niveles JCI de referencia: ${JCI_LEVELS.map((l) => `${l.short} (${l.label.toLowerCase()})`).join('; ')}.</li>
</ul>`;
  const refTxt = (sec: string, what: string) => {
    const r = ref(sec);
    return r ? `<p>${what} Ver la memoria de cálculo, sección <b>${r}</b> (${esc(sec)}).</p>` : `<p>${what}</p>`;
  };
  const formulas =
    refTxt('Esfuerzos', 'Las ecuaciones con su sustitución numérica y resultados (propiedades con la edad, factor ψ, ecuación incremental, σ₁, I<sub>cr</sub>, probabilidad de fisuración, restricciones y solución numérica) se presentan una sola vez en la memoria.') +
    (eg.coarsen === 2 ? `<p class="msg-warn"><b>Advertencia:</b> ${esc(coarsenWarning(eg.size))}</p>` : '');
  const faceKinds = p.faces
    .map((f) => {
      const how =
        f.kind === 'concretoExistente'
          ? 'nodos empotrados (conservador)'
          : f.kind === 'suelo' && !p.soil.enabled
            ? `resortes de balasto: k<sub>n</sub> = ${num(st?.subgradeModulus ?? NaN)} MPa/m, k<sub>t</sub> = 0.5·k<sub>n</sub>`
            : 'libre';
      return `<tr><td>${f.face}</td><td>${FACE_KIND_LABELS[f.kind]}</td><td>${how}</td></tr>`;
    })
    .join('');
  const restr = `<ul class="lim">
${p.soil.enabled ? '<li>Suelo modelado: base del dominio empotrada y caras laterales del suelo con apoyo deslizante (normal fija).</li>' : ''}
<li>Sin restricción alguna se aplican apoyos mínimos 3-2-1 en la cara inferior (solo restricción interna).</li>
</ul>
<table class="grid"><tr><th>Cara</th><th>Condición</th><th>Restricción mecánica</th></tr>${faceKinds}</table>
<table class="grid"><tr><th>Escenario</th><th>Elementos</th><th>Pasos mecánicos</th><th>Iteraciones PCG promedio</th><th>Tiempo de cálculo (s)</th></tr>${list
    .map((sc) => {
      const ss = results[sc]!.stress!.solverStats;
      return `<tr><td>${SCENARIO_NAMES[sc]}</td><td>${ss.elements}</td><td>${ss.steps}</td><td>${num(ss.avgIterations, 3)}</td><td>${num(ss.elapsedS, 3)}</td></tr>`;
    })
    .join('')}</table>`;
  const shrOn = !!st && (st.includeAutogenous || st.includeDrying);
  const shr = `<h3>${n}.3 Retracción (fib Model Code 2010)</h3>${
    shrOn
      ? `<p>Se suma a la deformación térmica la deformación libre por retracción: Δε<sub>0</sub> = α·ΔT + Δε<sub>as</sub> + Δε<sub>ds</sub>, con el mismo módulo efectivo ψ·E. Clase de cemento ${esc(st!.cementClass)}; HR = ${num(st!.relativeHumidity)} %; factores de ajuste: autógena ${num(st!.autogenousFactor)}, secado ${num(st!.dryingFactor)}.</p>
<ul class="lim">
${st!.includeAutogenous ? '<li><b>Autógena</b> (todo elemento activo): ε<sub>cbs0</sub> = −α<sub>bs</sub>·[0.1·f<sub>cm</sub>/(6 + 0.1·f<sub>cm</sub>)]<sup>2.5</sup>·10<sup>−6</sup>, β<sub>bs</sub>(t) = 1 − exp(−0.2·√t) con t = edad equivalente en días; solo se acumula desde la fragua (α ≥ 0.05).</li>' : '<li>Retracción autógena no considerada.</li>'}
${st!.includeDrying ? '<li><b>Secado</b> (solo elementos de superficie con alguna cara seca: expuesta sin manta vigente o encofrado ya retirado; las caras de concreto existente, suelo y adiabáticas no secan): ε<sub>cds0</sub> = (220 + 110·α<sub>ds1</sub>)·exp(−α<sub>ds2</sub>·f<sub>cm</sub>)·10<sup>−6</sup>, β<sub>RH</sub> = −1.55·[1 − (HR/100)³]·β<sub>s1</sub>, β<sub>ds</sub> = √[(t − t<sub>s</sub>)/(0.035·h² + (t − t<sub>s</sub>))].</li><li><b>Hipótesis de secado superficial:</b> el espesor nocional local es h = 2·V/u = 2·(lado del elemento)/(n.º de caras secas), en mm; cada elemento de superficie se trata como un miembro que seca por sus caras expuestas y los elementos interiores no secan. Es una simplificación del modelo MC2010 para miembros prismáticos.</li>' : '<li>Retracción por secado no considerada.</li>'}
</ul>
${refTxt('Retracción', 'Las fórmulas de retracción autógena y por secado con su sustitución numérica en el punto crítico están en la memoria de cálculo.')}
<table class="grid"><tr><th>Escenario</th><th>Autógena final promedio (µm/m)</th><th>Secado máx. en superficie (µm/m)</th></tr>${list.map((sc) => { const ss = results[sc]!.stress!.shrinkageSummary; return `<tr><td>${SCENARIO_NAMES[sc]}</td><td>${ss ? num(ss.autogenousFinal) : '—'}</td><td>${ss ? num(ss.dryingSurfaceMax) : '—'}</td></tr>`; }).join('')}</table>
${list.map((sc) => (chartImages[`deformacion-${sc}`] ? `<figure><img src="${esc(chartImages[`deformacion-${sc}`])}" alt="deformaciones" /><figcaption>Deformación libre en el punto crítico (térmica, autógena, secado y total) — ${SCENARIO_NAMES[sc]}</figcaption></figure>` : '')).join('')}`
      : '<p>La retracción autógena y la de secado están desactivadas en este análisis.</p>'
  }`;
  const cwOn = list.some((sc) => results[sc]!.stress!.crackWidth);
  const cwSec = cwOn
    ? `<h3>${n}.4 Estimación del ancho de fisura</h3>
<p>Estimación posterior al análisis FEM (elástico con envejecimiento, sin modelo de fisuración explícito), según CIRIA C660 (Bamforth 2007) y EN 1992-1-1 §7.3 / EN 1992-3. Por zona (punto crítico, cara superior, caras laterales, interior) se toma el elemento y el instante de mín I<sub>cr</sub> (t &gt; 12 h). Deformación restringida ε<sub>r</sub> = σ<sub>1</sub>/E<sub>ef</sub>; capacidad ε<sub>ctu</sub> = f<sub>t</sub>/E; la zona se considera fisurada si I<sub>cr</sub> &lt; 1.0, con ε<sub>cr</sub> = máx(0, ε<sub>r</sub> − 0.5·ε<sub>ctu</sub>); h<sub>c,eff</sub> = mín(2.5·(c + φ/2), h/2); ρ<sub>p,eff</sub> = A<sub>s,prov</sub>/(1000·h<sub>c,eff</sub>); s<sub>r,max</sub> = 3.4·c + 0.425·k<sub>1</sub>·φ/ρ<sub>p,eff</sub>; w<sub>k</sub> = s<sub>r,max</sub>·ε<sub>cr</sub>. Armadura mínima: A<sub>s,min</sub> = k<sub>c</sub>·k·f<sub>ct,eff</sub>·A<sub>ct</sub>/σ<sub>s</sub>.</p>
${(() => {
  const cws = st?.crackWidth;
  return cws ? table([['Armadura superficial', cws.reinforced ? `φ ${num(cws.barDiameter)} mm @ ${num(cws.barSpacing)} mm por cara` : 'sin armadura'], ['Recubrimiento c; E<sub>s</sub>; f<sub>yk</sub>; k<sub>1</sub>', `${num(cws.cover)} mm; ${num(cws.steelE)} GPa; ${num(cws.fyk)} MPa; ${num(cws.k1)}`], ['Ancho límite w<sub>lim</sub>', `${num(cws.wLimit)} mm`]]) : '';
})()}
${list
  .map((sc) => {
    const cw = results[sc]!.stress!.crackWidth;
    if (!cw) return '';
    const rows = cw.zones
      .map((z) => `<tr><td>${esc(z.label)}</td><td class="${z.minCrackIndex < crit ? 'fail' : ''}">${z.minCrackIndex >= 99 ? '&gt;10' : D2(z.minCrackIndex)}</td><td>${D2(z.sigma1)}</td><td>${num(z.epsR)}</td><td>${num(z.epsCtu)}</td><td>${num(z.epsCr)}</td><td>${num(z.srMax)}</td><td>${num(z.wk)}</td><td>${num(z.wLimit)}</td><td class="${z.pass ? 'pass' : 'fail'}">${z.pass ? 'CUMPLE' : 'NO CUMPLE'}</td></tr>`)
      .join('');
    const a = cw.asMin;
    return `<h4>${SCENARIO_NAMES[sc]}</h4>
<table class="grid"><tr><th>Zona</th><th>I<sub>cr</sub> mín</th><th>σ<sub>1</sub> (MPa)</th><th>ε<sub>r</sub> (µm/m)</th><th>ε<sub>ctu</sub> (µm/m)</th><th>ε<sub>cr</sub> (µm/m)</th><th>s<sub>r,max</sub> (mm)</th><th>w<sub>k</sub> (mm)</th><th>w<sub>lim</sub> (mm)</th><th>Estado</th></tr>${rows}</table>
<table class="kv"><tr><th>A<sub>s,min</sub> requerida (mm²/m por cara)</th><td>${num(a.AsMin)} (k<sub>c</sub> = ${num(a.kc)}, k = ${num(a.k)}, f<sub>ct,eff</sub> = ${num(a.fctEff)} MPa, h<sub>c,eff</sub> = ${num(a.hcEff)} mm)</td></tr><tr><th>A<sub>s,prov</sub> (mm²/m por cara)</th><td>${num(a.AsProvided)} — <span class="${a.pass ? 'pass' : 'fail'}">${a.pass ? 'CUMPLE' : 'NO CUMPLE'}</span></td></tr></table>
${cw.notes.length ? `<ul class="lim">${cw.notes.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}`;
  })
  .join('')}
${refTxt('Ancho de fisura', 'Las fórmulas con su sustitución numérica (ε<sub>r</sub>, ε<sub>ctu</sub>, ε<sub>cr</sub>, h<sub>c,eff</sub>, ρ<sub>p,eff</sub>, s<sub>r,max</sub>, w<sub>k</sub> y A<sub>s,min</sub>) están en la memoria de cálculo.')}
<p><i>Limitación:</i> es una estimación a partir de un análisis elástico sin fisuración explícita; la fisura real redistribuye esfuerzos y w<sub>k</sub> es un valor característico de diseño, no una predicción exacta.</p>`
    : '';
  const crow = (sc: ScenarioId) => {
    const r = results[sc]!;
    const c = r.stress!.critical;
    const f = r.checks.find((x) => x.id === 'crackIndexFEM');
    const ok = f ? f.pass : c.crackIndex >= crit;
    return `<tr><td>${SCENARIO_NAMES[sc]}</td><td>${num(c.timeH)}</td><td>${c.position.map((v) => v.toFixed(2)).join(', ')}</td><td>${c.zone === 'superficie' ? 'Superficie' : 'Interior'}</td><td>${D2(c.sigma1)}</td><td>${D2(c.ft)}</td><td>${D2(c.crackIndex)}</td><td>${num(c.probability * 100, 3)}</td><td>${num(r.stress!.riskVolumeFraction * 100, 3)}</td><td class="${ok ? 'pass' : 'fail'}">${ok ? 'CUMPLE' : 'NO CUMPLE'}</td></tr>`;
  };
  const fig = (key: string, cap: string) => (chartImages[key] ? `<figure><img src="${esc(chartImages[key])}" alt="${esc(key)}" /><figcaption>${esc(cap)}</figcaption></figure>` : '');
  const figs =
    list.map((sc) => fig(`esfuerzo-ft-${sc}`, `σ₁ y f_t en el punto crítico — ${SCENARIO_NAMES[sc]}`)).join('') +
    fig('icr-fem', 'Mínimo del índice de fisuración (FEM) en el tiempo frente a los niveles JCI') +
    list.map((sc) => fig(`icr-termocuplas-${sc}`, `I_cr (FEM) en las termocuplas — ${SCENARIO_NAMES[sc]}`)).join('');
  const concl = list
    .map((sc) => {
      const r = results[sc]!;
      const c = r.stress!.critical;
      const f = r.checks.find((x) => x.id === 'crackIndexFEM');
      const v = f ? f.value : c.crackIndex;
      const ok = f ? f.pass : v >= crit;
      const lvl = jciLevelReached(v);
      return `<li><b>${SCENARIO_NAMES[sc]}:</b> mín I<sub>cr</sub> (FEM) = ${num(v)} a las ${num(f ? f.atTimeH : c.timeH)} h (${c.zone === 'superficie' ? 'superficie' : 'interior'}); criterio ≥ ${num(crit)}: <span class="${ok ? 'pass' : 'fail'}">${ok ? 'CUMPLE' : 'NO CUMPLE'}</span>. ${
        lvl ? `Nivel JCI alcanzado: ${lvl.short} — ${lvl.label.toLowerCase()}.` : 'No alcanza ningún nivel JCI (I<sub>cr</sub> &lt; 1.0).'
      } Probabilidad de fisuración ${num(c.probability * 100, 3)} %; volumen con I<sub>cr</sub> &lt; ${num(crit)}: ${num(r.stress!.riskVolumeFraction * 100, 3)} %.</li>`;
    })
    .join('');
  const anyFail = list.some((sc) => {
    const r = results[sc]!;
    const f = r.checks.find((x) => x.id === 'crackIndexFEM');
    return f ? !f.pass : r.stress!.critical.crackIndex < crit;
  });
  const surface = list.some((sc) => results[sc]!.stress!.critical.zone === 'superficie');
  const reco = anyFail
    ? `<li>Aumentar el aislamiento térmico de las caras expuestas (mantas de curado) y retirar el encofrado más tarde, para reducir el gradiente núcleo–superficie${surface ? ' (el punto crítico está en superficie)' : ''}.</li>
<li>Reducir la temperatura de colocación y el calor de hidratación (menor contenido de cemento, adiciones) o intensificar el enfriamiento interno para bajar el pico y el enfriamiento posterior que genera tracción.</li>
<li>Dividir el vaciado en etapas o prever juntas de contracción para disminuir la restricción de la base o de elementos existentes.</li>
<li>Disponer armadura de control de fisuras en las zonas con I<sub>cr</sub> bajo y verificar el ancho de fisura admisible.</li>`
    : `<li>El índice de fisuración cumple el criterio: mantener el aislamiento y el plan de retiro de encofrado considerados, y verificar con las termocuplas en obra que el diferencial real no supere el modelado.</li>
<li>Mantener armadura mínima de control de fisuras por retracción y temperatura según la normativa del proyecto.</li>`;
  return `
<h2 class="pagebreak">${n}. Análisis de esfuerzos y verificación de agrietamiento</h2>
<h3>${n}.1 Método e hipótesis</h3>${method}
<h3>${n}.2 Formulación</h3>${formulas}
${shr}
${cwSec}
<h3>${n}.5 Restricciones y solución numérica</h3>${restr}
<h3>${n}.6 Punto crítico por escenario</h3>
<table class="grid"><tr><th>Escenario</th><th>t (h)</th><th>Posición X, Y, Z (m)</th><th>Zona</th><th>σ<sub>1</sub> (MPa)</th><th>f<sub>t</sub> (MPa)</th><th>I<sub>cr</sub></th><th>P (%)</th><th>Volumen en riesgo (%)</th><th>Estado</th></tr>${list.map(crow).join('')}</table>
<h3>${n}.7 Gráficas</h3>${figs || '<p>Sin gráficas disponibles.</p>'}
<h3>${n}.8 Conclusión</h3><ul class="lim">${concl}</ul>
<h3>${n}.9 Recomendaciones</h3><ul class="lim">${reco}</ul>`;
}

const fmtMoney = (v: number) => v.toLocaleString('es', { maximumFractionDigits: 0 });

/** Sección "Etapas de vaciado": tabla de etapas, picos por etapa y elevación SVG con capas acotadas. */
function stagesHtml(p: ProjectInput, results: Partial<Record<ScenarioId, ScenarioResult>>, n: number): string {
  const eff = effectiveStages(p);
  if (p.stages.mode === 'unico' || eff.length < 2) return '';
  const box = concreteBBox(p.bodies);
  const scenarios = (['sinEnfriamiento', 'conEnfriamiento'] as ScenarioId[]).filter((s) => results[s]);
  const capas = p.stages.mode === 'capas';
  const bodyName = (id: string) => p.bodies.find((b) => b.id === id)?.name ?? id;
  const peakCell = (sc: ScenarioId, i: number) => {
    const pk = results[sc]!.stagePeaks?.find((x) => x.stage === i);
    return pk ? `<td>${T1(pk.temperature)}</td><td>${T1(pk.timeH)}</td>` : '<td>—</td><td>—</td>';
  };
  const rows = eff
    .map((s, i) => {
      const where = capas
        ? `${num(s.zMin ?? NaN)} – ${num(s.zMax ?? NaN)}`
        : s.bodyIds && s.bodyIds.length
          ? esc(s.bodyIds.map(bodyName).join(', '))
          : 'cuerpos no asignados';
      return `<tr><td>${esc(s.name)}</td><td>${where}</td><td>${num(s.placementTimeH)}</td><td>${num(s.placementTemperature)}</td>${scenarios.map((sc) => peakCell(sc, i)).join('')}</tr>`;
    })
    .join('');
  const head2 = scenarios.map(() => '<th>T pico (°C)</th><th>t (h)</th>').join('');
  const head1 = scenarios.map((sc) => `<th colspan="2">${SCENARIO_NAMES[sc]}</th>`).join('');
  return `
<h2 class="pagebreak">${n}. Etapas de vaciado</h2>
<p>Modo: <b>${STAGE_MODE_LABELS[p.stages.mode]}</b>${capas ? ` (altura de capa ${num(p.stages.liftHeight)} m, intervalo ${num(p.stages.liftIntervalH)} h)` : ''}.
Cada etapa se activa en su hora de colocación (t = 0 es el inicio del análisis) con su temperatura de colocación; antes de esa hora el concreto de la etapa no existe en el modelo.
Las caras de una etapa en contacto con otra aún no colocada se tratan con la condición de su orientación (normalmente la cara superior de una capa queda expuesta hasta la siguiente colocación).
El enfriamiento de cada etapa se cuenta desde su colocación.</p>
<h3>${n}.1 Tabla de etapas</h3>
<table class="grid stg"><tr><th rowspan="2">Etapa</th><th rowspan="2">${capas ? 'Cotas z mín – z máx (m)' : 'Cuerpos'}</th><th rowspan="2">Colocación (h)</th><th rowspan="2">T colocación (°C)</th>${head1}</tr>${scenarios.length ? `<tr>${head2}</tr>` : ''}${rows}</table>
${box ? `<h3>${n}.2 Elevación de las etapas</h3><figure class="plan">${buildStageElevationSvg(p.stages.mode, eff, p.bodies, box)}<figcaption>Figura: elevación de las etapas de vaciado${capas ? ' con los espesores de capa' : ''} y su hora de colocación.</figcaption></figure>` : ''}`;
}

/** Sección "Optimización del sistema de enfriamiento". */
function optimizerHtml(p: ProjectInput, r: OptimizerResult, n: number, ref: (section: string) => string): string {
  const o = p.optimizer;
  const list = (a: (number | string)[]) => a.join('; ');
  const chosen: OptimizerCandidate | null = r.best ?? r.closest;
  const cr = p.criteria;
  const nPass = r.candidates.filter((c) => c.pass).length;
  const top = r.candidates.slice(0, 10);
  const st = (c: OptimizerCandidate) => (c.pass ? '<td class="pass">CUMPLE</td>' : `<td class="fail">NO CUMPLE (${GOVERNING_LABELS[c.governing]} +${(c.violation * 100).toFixed(1)} %)</td>`);
  const trow = (c: OptimizerCandidate, i: number) =>
    `<tr><td>${i + 1}</td><td>${num(c.spacing)}</td><td>${num(c.flowLpm)}</td><td>${num(c.inletTemperature)}</td><td>${MODE_LABELS[c.circuitMode]}</td><td>${num(c.insulationR)}</td><td>${num(c.placementTemperature)}</td><td>${num(c.pipeLength, 4)}</td><td>${num(c.Tmax, 3)}</td><td>${num(c.dTmax, 3)}</td><td>${num(c.IcrMin, 3)}</td><td>${fmtMoney(c.cost)}</td>${st(c)}<td>${c.verified ? 'sí' : 'no'}</td></tr>`;
  const costRef = ref('Optimizador');
  const costTex = `<p>Costo total del candidato: C = C<sub>tub</sub> + C<sub>ais</sub> + C<sub>enf</sub> + C<sub>pre</sub> (tubería instalada, aislamiento, enfriamiento del agua y pre-enfriamiento).${costRef ? ` Las fórmulas con la sustitución numérica del diseño elegido están en la memoria de cálculo, sección <b>${costRef}</b> (Optimizador).` : ''}</p>`;
  const cb = chosen?.costBreakdown;
  const why = !chosen
    ? '<p>El optimizador no produjo candidatos.</p>'
    : r.best
      ? `<p><b>Justificación.</b> El diseño elegido es el de <b>menor costo</b> (USD ${fmtMoney(chosen.cost)}) entre los ${nPass} candidatos que cumplen simultáneamente los tres criterios (T máx. ≤ ${num(cr.maxTemperature)} °C, ΔT ≤ ${num(cr.maxDifferential)} °C, I<sub>cr</sub> ≥ ${num(cr.minCrackIndex)}), y fue <b>verificado con la malla y el paso de tiempo del análisis</b> (dx = ${num(p.settings.dx)} m, dt = ${num(p.settings.dtH)} h). Sin enfriamiento el vaciado alcanza T máx. = ${num(r.baseline.Tmax)} °C, ΔT = ${num(r.baseline.dTmax)} °C e I<sub>cr</sub> = ${num(r.baseline.IcrMin)}.</p>`
      : `<p class="fail"><b>Ningún candidato cumple los tres criterios.</b> El más cercano (menor violación relativa ${num(chosen.violation * 100, 3)} %, gobierna ${GOVERNING_LABELS[chosen.governing]}) se presenta como referencia; no constituye un diseño que cumpla.</p>`;
  return `
<h2 class="pagebreak">${n}. Optimización del sistema de enfriamiento</h2>
<p>Se exploró el producto cartesiano de las opciones siguientes (${countCandidates(o)} combinaciones; ${r.evaluations} evaluaciones en ${num(r.elapsedS, 3)} s). Cada candidato se evalúa solo con el escenario con enfriamiento en una malla gruesa (dx = mín(${num(o.screeningDx)} m, espaciamiento/2), dt = ${num(o.screeningDtH)} h) y los ${num(o.verifyTop)} mejores se verifican con la malla del análisis. Se usa espaciamiento vertical = espaciamiento horizontal.</p>
<h3>${n}.1 Rango explorado</h3>
${table([
  ['Espaciamientos (m)', list(o.spacings)],
  ['Caudales por circuito (L/min)', list(o.flows)],
  ['T del agua de entrada (°C)', list(o.inletTemperatures)],
  ['Circuitos', o.circuitModes.map((m) => MODE_LABELS[m]).join('; ')],
  ['Aislamiento adicional R (m²K/W)', list(o.insulationOptions)],
  ['T de colocación (°C)', list(o.placementTemperatures)],
  ['Criterios', `T máx. ≤ ${num(cr.maxTemperature)} °C; ΔT ≤ ${num(cr.maxDifferential)} °C; I<sub>cr</sub> ≥ ${num(cr.minCrackIndex)}`],
])}
<h3>${n}.2 Modelo de costos</h3>
<p>Costos unitarios: tubería c<sub>t</sub> = ${num(o.costs.pipePerM)} USD/m; por circuito c<sub>c</sub> = ${num(o.costs.perCircuit ?? 0)} USD/circuito (manifold, válvula, uniones y mano de obra); aislamiento c<sub>a</sub> = ${num(o.costs.insulationPerM2)} USD/m²; enfriamiento del agua c<sub>e</sub> = ${num(o.costs.chillingPerKWh)} USD/kWh; pre-enfriamiento c<sub>p</sub> = ${num(o.costs.precoolingPerDegM3)} USD/(°C·m³). Valores supuestos: deben reemplazarse por precios del proyecto.</p>
${costTex}
<h3>${n}.3 Mejores candidatos (top ${top.length} de ${r.candidates.length})</h3>
<table class="grid opt"><tr><th>#</th><th>s (m)</th><th>Q (L/min)</th><th>T<sub>ent</sub> (°C)</th><th>Circuitos</th><th>R<sub>ais</sub></th><th>T<sub>col</sub> (°C)</th><th>L (m)</th><th>T máx (°C)</th><th>ΔT (°C)</th><th>I<sub>cr</sub></th><th>Costo (USD)</th><th>Estado</th><th>Verif.</th></tr>${top.map(trow).join('')}</table>
<figure class="plan scatter">${buildScatterSvg(r.candidates, r.best ?? r.closest, cr.maxTemperature, 560, 300)}<figcaption>Figura: longitud de tubería frente a T máx. de todos los candidatos (verde cumple, rojo no cumple, estrella = diseño elegido).</figcaption></figure>
<h3>${n}.4 Diseño elegido</h3>
${
  chosen
    ? `${table([
        ['Diseño', esc(describeCandidate(chosen))],
        ['Tubería', `${num(chosen.pipeLength, 4)} m en ${chosen.nCircuits} circuito(s)`],
        ['T máx.', `${T1(chosen.Tmax)} °C (límite ${num(cr.maxTemperature)} °C) — ${chosen.Tmax <= cr.maxTemperature ? 'CUMPLE' : 'NO CUMPLE'}`],
        ['ΔT máx.', `${T1(chosen.dTmax)} °C (límite ${num(cr.maxDifferential)} °C) — ${chosen.dTmax <= cr.maxDifferential ? 'CUMPLE' : 'NO CUMPLE'}`],
        ['I<sub>cr</sub> mín.', `${D2(chosen.IcrMin)} (mínimo ${num(cr.minCrackIndex)}) — ${chosen.IcrMin >= cr.minCrackIndex ? 'CUMPLE' : 'NO CUMPLE'}`],
        ['Costo', `USD ${fmtMoney(chosen.cost)} (tubería ${fmtMoney(cb!.pipe)}${cb!.circuits ? `; circuitos ${fmtMoney(cb!.circuits)}` : ''}; aislamiento ${fmtMoney(cb!.insulation)}; enfriar agua ${fmtMoney(cb!.chilling)}; pre-enfriamiento ${fmtMoney(cb!.precooling)})`],
        ['Verificación', chosen.verified ? 'con la malla del análisis' : 'solo cribado (malla gruesa)'],
      ])}`
    : ''
}
${why}
<h3>${n}.5 Recomendaciones</h3>
${r.recommendations.length ? `<ul class="lim">${r.recommendations.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : '<p>Sin recomendaciones.</p>'}`;
}

const STAGE_LIMITATION =
'Etapas de vaciado: cada etapa se activa en su hora de colocación con su temperatura de colocación; no se modela el calor de la junta fría ni la interacción térmica con encofrados trepantes, y el esfuerzo se evalúa con la misma simplificación del concreto monolítico.';
const OPT_LIMITATION =
'Optimizador: el cribado usa una malla y un paso de tiempo gruesos y solo verifica con la malla del análisis a los mejores candidatos; los costos unitarios son supuestos del usuario y el costo no incluye mano de obra, equipos de bombeo ni plazos.';

const STRESS_LIMITATION =
  'Esfuerzos FEM: acoplamiento térmico → mecánico en un solo sentido con pasos mecánicos discretos; elasticidad lineal con módulo reducido por fluencia temprana (JCI 2016, ψ constante por tramos de edad); la retracción sigue fib MC2010 (secado solo superficial con h local simplificado); no se considera el peso propio ni la fisuración real (el I<sub>cr</sub> es un indicador, no un ancho de fisura). Las restricciones de apoyo (empotramiento de concreto existente, resortes de balasto) son idealizaciones y el resultado es sensible a ellas y al tamaño de elemento.';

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
table.opt, table.stg { font-size: 8.5pt; }
table.tc td:first-child { white-space: nowrap; }
.dot { display: inline-block; width: 8pt; height: 8pt; border-radius: 50%; margin-right: 4pt; border: 1px solid #555; vertical-align: -1pt; }
td.desc { font-size: 8pt; color: #52606d; }
figure.plan { page-break-inside: avoid; }
figure.plan svg { max-width: 100%; height: auto; }
figure.scatter svg { max-width: 520pt; }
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
@media print { .tex { overflow: visible; } .tex .katex-display { overflow: visible; } }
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
.toc { page-break-after: always; }
.toc-title { font-size: 20pt; color: #1f3a5f; margin: 0 0 8pt; }
.toc2 { margin-top: 5pt; font-weight: 600; }
.toc3 { margin-left: 16pt; font-size: 9.5pt; }
.toc a { color: #1b2733; text-decoration: none; }
.msg-warn { background: #fff7e0; border: 1px solid #f0d58a; padding: 4pt 8pt; border-radius: 3pt; }
.hint { color: #52606d; font-size: 9pt; }
/* Anexo A: tablas de validación en campo */
table.fv { table-layout: fixed; font-size: 7pt; margin: 3pt 0 10pt; }
table.fv th, table.fv td { border: 1px solid #9aa5b1; padding: 1pt 2pt; text-align: center; overflow: hidden; }
table.fv th { background: #eaf0f7; font-weight: 600; }
table.fv th.tcname small { display: block; font-weight: 400; color: #52606d; font-size: 6pt; }
table.fv td.dt { width: 21mm; white-space: nowrap; font-size: 6.5pt; } table.fv th.dt { width: 21mm; }
table.fv td.tt, table.fv th.tt { width: 9mm; }
table.fv thead { display: table-header-group; }
table.fv tr { page-break-inside: avoid; }
table.fv.blank td { height: 6.5mm; }
table.fv.blank td.w { background-image: linear-gradient(to bottom, transparent calc(100% - 1px), #aab4be 0); }
table.fvs { font-size: 8.5pt; }
.fvfigs { display: flex; flex-wrap: wrap; gap: 6pt; }
figure.fvfig { width: 100%; margin: 4pt 0; }
.avoid-break { page-break-inside: avoid; break-inside: avoid; }
.fail, .pass { white-space: nowrap; }
table.sign { margin-top: 12pt; page-break-inside: avoid; } table.sign td { width: 50%; padding: 4pt 6pt; vertical-align: top; } table.sign .line { border-bottom: 1px solid #1b2733; height: 16pt; }
`;

export function buildReportHtml(
  input: ProjectInput,
  results: Partial<Record<ScenarioId, ScenarioResult>>,
  chartImages: Record<string, string> = {},
  optimizer: OptimizerResult | null = null,
  opts: { fullFieldTemplate?: boolean; pageFooter?: boolean } = {},
): string {
  const date = new Date().toLocaleDateString('es', { year: 'numeric', month: 'long', day: 'numeric' });
  const scenarios = (['sinEnfriamiento', 'conEnfriamiento'] as ScenarioId[]).filter((s) => results[s]);
  const mem = buildMemory(input, results, optimizer);
  const ref = mem.num;
  let next = 4;
  const stg = stagesHtml(input, results, next);
  if (stg) next++;
  const stressSec = stressHtml(input, results, chartImages, next, ref);
  if (stressSec) next++;
  const instr = instrumentationHtml(input, results, chartImages, next, ref);
  if (instr) next++;
  const opt = optimizer ? optimizerHtml(input, optimizer, next, ref) : '';
  if (opt) next++;
  const figures = Object.entries(chartImages)
    .filter(([id]) => !(id.startsWith('termocuplas') && instr))
    .filter(([id]) => !id.startsWith('validacion-'))
    .filter(([id]) => !((id.startsWith('esfuerzo-') || id.startsWith('icr-') || id.startsWith('deformacion')) && stressSec))
    .map(
      ([id, url]) =>
        `<figure><img src="${esc(url)}" alt="${esc(id)}" /><figcaption>${esc(CHART_CAPTIONS[id] ?? id)}</figcaption></figure>`,
    )
    .join('');
  const annex = fieldAnnexHtml(input, results, chartImages, !!opts.fullFieldTemplate);
  const bodyMain = `${inputTables(input)}
<h2 class="pagebreak">2. Memoria de cálculo</h2>
${mem.html}
<div class="pagebreak"></div>
${resultsHtml(input, results, ref)}
${figures ? `<h3>Gráficas</h3>${figures}` : ''}
${stg}
${stressSec}
${instr}
${opt}
<h2>${next}. Hipótesis y limitaciones</h2>
<ul class="lim">${[...LIMITATIONS.slice(0, -1), ...(stg ? [STAGE_LIMITATION] : []), ...(stressSec ? [STRESS_LIMITATION] : []), ...(opt ? [OPT_LIMITATION] : []), LIMITATIONS[LIMITATIONS.length - 1]].map((l) => `<li>${l}</li>`).join('')}</ul>
${annex}`;
  const { body, toc } = withToc(bodyMain);
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><title>Reporte — ${esc(input.name)}</title>
<style>${katexCss}</style><style>${CSS}</style>${opts.pageFooter ? `<style>@page { @bottom-center { content: "${input.name.replace(/[\\"\n]/g, ' ')} — Página " counter(page) " de " counter(pages); font-size: 8pt; color: #52606d; } }</style>` : ''}</head>
<body>
<section class="cover">
<h1>Memoria de cálculo térmico</h1>
<div class="sub">Análisis térmico de concreto masivo y sistema de enfriamiento</div>
<div class="meta"><b>Proyecto:</b> ${esc(input.name)}<br><b>Fecha:</b> ${esc(date)}<br><b>Software:</b> CONCRETEMASS</div>
</section>
${toc}
${body}
<script>${FIT_SCRIPT}</script>
</body></html>`;
}

/** Exporta a PDF: Electron (`exportPdf`) o, en navegador, ventana nueva + print(). */
export async function exportReportPdf(html: string, name: string): Promise<string | null> {
  const api = window.concretemass;
  if (api?.exportPdf) return await api.exportPdf(html, `${name || 'reporte'}.pdf`); // ruta guardada o null si se canceló el diálogo
  const w = window.open('', '_blank');
  if (!w) throw new Error('El navegador bloqueó la ventana del reporte.');
  w.document.open();
  w.document.write(html);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 400);
  return null;
}
