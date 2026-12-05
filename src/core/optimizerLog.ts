/**
 * Memoria de cálculo del optimizador (sección 13): espacio de búsqueda, violación relativa y modelo de costos
 * evaluados para el diseño elegido. ARQUITECTURA 3.10. Unidades: m, L/min, °C, USD.
 */
import type { CalcEntry, OptimizerResult, ProjectInput } from '../shared/types';
import { tex3 as t } from './analysis';
import { circuitVariants } from './circuitVariants';

const REF = 'ARQUITECTURA 3.10';
const SEC = 'Optimizador';

export function optimizerCalcLog(input: ProjectInput, r: OptimizerResult): CalcEntry[] {
  const o = input.optimizer;
  const cr = input.criteria;
  const log: CalcEntry[] = [];
  const add = (title: string, formulaTex: string, substitutionTex: string, result: number, unit: string, pass?: boolean) => {
    const e: CalcEntry = { section: SEC, title, formulaTex, substitutionTex, result, unit, reference: REF };
    if (pass !== undefined) e.pass = pass;
    log.push(e);
  };
  const n = [o.spacings, o.flows, o.inletTemperatures, o.circuitModes, circuitVariants(o), o.insulationOptions, o.placementTemperatures].map((a) => a.length);
  const N = n.reduce((a, b) => a * b, 1);
  add('Espacio de búsqueda: producto cartesiano de opciones', 'N = n_{s}\\,n_{Q}\\,n_{T}\\,n_{m}\\,n_{k}\\,n_{R}\\,n_{T_{col}}', `N = ${n.map((x) => t(x)).join('\\cdot')}`, N, 'candidatos');
  const sMin = Math.min(...o.spacings);
  add('Malla gruesa del cribado para el menor espaciamiento explorado', '\\Delta x_{crib} = \\min\\left(\\Delta x_{c},\\ \\dfrac{s}{2}\\right)', `\\Delta x_{crib} = \\min\\left(${t(o.screeningDx)},\\ \\dfrac{${t(sMin)}}{2}\\right)`, Math.min(o.screeningDx, sMin / 2), 'm');
  add('Evaluaciones realizadas (cribado + verificación con la malla del análisis)', 'N_{eval} = N_{crib} + N_{verif}', `N_{eval} = ${t(r.evaluations)}`, r.evaluations, 'evaluaciones');
  const c = r.best ?? r.closest;
  if (!c) return log;
  const k = o.costs;
  add('Violación relativa de T máx del candidato elegido', 'v_T = \\dfrac{T_{max} - T_{lim}}{T_{lim}}', `v_T = \\dfrac{${t(c.Tmax)} - ${t(cr.maxTemperature)}}{${t(cr.maxTemperature)}}`, (c.Tmax - cr.maxTemperature) / cr.maxTemperature, '–', c.Tmax <= cr.maxTemperature);
  add('Violación relativa del diferencial del candidato elegido', 'v_{\\Delta T} = \\dfrac{\\Delta T_{max} - \\Delta T_{lim}}{\\Delta T_{lim}}', `v_{\\Delta T} = \\dfrac{${t(c.dTmax)} - ${t(cr.maxDifferential)}}{${t(cr.maxDifferential)}}`, (c.dTmax - cr.maxDifferential) / cr.maxDifferential, '–', c.dTmax <= cr.maxDifferential);
  add('Violación relativa del índice de fisuración del candidato elegido', 'v_{I} = \\dfrac{I_{lim} - I_{cr,min}}{I_{lim}}', `v_{I} = \\dfrac{${t(cr.minCrackIndex)} - ${t(c.IcrMin)}}{${t(cr.minCrackIndex)}}`, (cr.minCrackIndex - c.IcrMin) / cr.minCrackIndex, '–', c.IcrMin >= cr.minCrackIndex);
  add(`Violación máxima (gobierna: ${c.governing}); el candidato cumple si v ≤ 0`, 'v = \\max(v_T,\\ v_{\\Delta T},\\ v_I)', `v = ${t(c.violation)}`, c.violation, '–', c.violation <= 0);
  const b = c.costBreakdown;
  add('Costo de tubería instalada', 'C_{tub} = c_t\\,L', `C_{tub} = ${t(k.pipePerM)}\\cdot${t(c.pipeLength)}`, b.pipe, 'USD');
  const aIns = k.insulationPerM2 > 0 ? b.insulation / k.insulationPerM2 : 0;
  if (b.circuits !== undefined && (k.perCircuit ?? 0) > 0)
    add('Costo por circuito (manifold, válvula, uniones y mano de obra)', 'C_{circ} = c_c\\,n_c', `C_{circ} = ${t(k.perCircuit ?? 0)}\\cdot${t(c.nCircuits)}`, b.circuits, 'USD');
  add('Costo de aislamiento adicional (solo si R > 0)', 'C_{ais} = c_a\\,A_{ais}', `C_{ais} = ${t(k.insulationPerM2)}\\cdot${t(aIns)}`, b.insulation, 'USD');
  const kWh = k.chillingPerKWh > 0 ? b.chilling / k.chillingPerKWh : 0;
  add('Costo de enfriar el agua por debajo de la T ambiente media', 'C_{enf} = c_e\\,\\dfrac{n_c\\,\\dot m\\,c_w\\,\\max(0,\\ T_{amb}-T_{ent})\\,\\Delta t_{op}\\cdot3600}{3.6\\times10^{6}}', `C_{enf} = ${t(k.chillingPerKWh)}\\cdot${t(kWh)}\\ \\text{kWh}`, b.chilling, 'USD');
  const dTc = Math.max(0, input.placementTemperature - c.placementTemperature);
  const vol = k.precoolingPerDegM3 > 0 && dTc > 0 ? b.precooling / (k.precoolingPerDegM3 * dTc) : 0;
  add('Costo de pre-enfriamiento del concreto', 'C_{pre} = c_p\\,\\max(0,\\ T_{base}-T_{col})\\,V', `C_{pre} = ${t(k.precoolingPerDegM3)}\\cdot${t(dTc)}\\cdot${t(vol)}`, b.precooling, 'USD');
  add('Costo total del candidato elegido', 'C = C_{tub} + C_{circ} + C_{ais} + C_{enf} + C_{pre}', `C = ${t(b.pipe)} + ${t(b.circuits ?? 0)} + ${t(b.insulation)} + ${t(b.chilling)} + ${t(b.precooling)}`, c.cost, 'USD');
  add(r.best ? 'Selección: menor costo entre los candidatos que cumplen y fueron verificados con la malla del análisis' : 'Ningún candidato cumple: se presenta el de menor violación relativa', 'C^{*} = \\min_{pass} C', `C^{*} = ${t(c.cost)}`, c.cost, 'USD', r.best ? true : false);
  return log;
}
