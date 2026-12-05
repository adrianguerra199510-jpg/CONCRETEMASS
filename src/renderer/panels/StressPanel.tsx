import type { CrackWidthSettings, StressSettings } from '../../shared/types';
import { AUTO_MAX_ELEMENTS } from '../../core/mechanical';
import { JCI_BELOW_COLOR, JCI_LEVELS, estimateElements, estimateStressSeconds } from '../stressUi';
import { fmtDuration } from '../optimizerUi';
import { coarsenWarning } from '../../core/calcSections';
import { useProjectActions, useStore } from '../store';
import { CheckField, NumField, SelectField, Section } from './fields';

/** Panel "9. Esfuerzos y agrietamiento" (ARQUITECTURA §3.11 y §4.3). */
export function StressPanel() {
  const { state } = useStore();
  const act = useProjectActions();
  const p = state.project;
  const s = p.stress;
  if (!s) return null;
  const patch = (c: Partial<StressSettings>) => act.patchStress(c);
  const est = estimateStressSeconds(p, p.cooling.enabled ? 2 : 1);
  const elems = estimateElements(p);
  const long = est > 60;
  const off = !s.enabled;
  const cw = s.crackWidth;
  const patchCW = (c: Partial<CrackWidthSettings>) => patch({ crackWidth: { ...cw, ...c } });
  const cwOff = off || !cw?.enabled;
  const psiErr = s.psiT2 < s.psiT1 ? 'Debe ser ≥ T₁' : null;
  return (
    <Section title="9. Esfuerzos y agrietamiento">
      <p className="hint">
        Análisis termomecánico por elementos finitos (hexaedros trilineales) acoplado en un solo sentido a la temperatura, con fluencia temprana JCI. Verifica el índice de fisuración I_cr = f_t/σ₁.
      </p>
      <CheckField label="Activar análisis de esfuerzos" checked={s.enabled} onChange={(v) => patch({ enabled: v })} />
      <NumField label="Intervalo de paso mecánico" unit="h" value={s.everyH} minExclusive disabled={off} title="Múltiplo de dt" onChange={(v) => patch({ everyH: v })} />
      <SelectField
        label="Agrupación de celdas"
        value={String(s.coarsen)}
        disabled={off}
        options={[
          { value: '0', label: `Automática (≤ ${AUTO_MAX_ELEMENTS.toLocaleString('es')} elem.)` },
          { value: '1', label: '1 celda por elemento' },
          { value: '2', label: '2×2×2 celdas' },
        ]}
        onChange={(v) => patch({ coarsen: Number(v) as StressSettings['coarsen'] })}
      />
      {s.enabled && s.coarsen === 2 && <p className="msg-warn" data-testid="coarsen-warning">{coarsenWarning(2 * p.settings.dx)}</p>}
      <h4>Concreto y suelo</h4>
      <NumField label="Poisson del concreto ν" unit="–" value={s.poissonConcrete} disabled={off} max={0.49} onChange={(v) => patch({ poissonConcrete: v })} />
      <NumField label="Módulo E del suelo" unit="MPa" value={s.soilE} minExclusive disabled={off} onChange={(v) => patch({ soilE: v })} />
      <NumField label="Poisson del suelo" unit="–" value={s.soilPoisson} disabled={off} max={0.49} onChange={(v) => patch({ soilPoisson: v })} />
      <NumField label="Módulo de balasto (caras suelo)" unit="MPa/m" value={s.subgradeModulus} disabled={off} onChange={(v) => patch({ subgradeModulus: v })} />
      <h4>Fluencia temprana (JCI 2016): E_ef = ψ·E</h4>
      <NumField label="ψ a edad temprana" unit="–" value={s.psiEarly} minExclusive max={1} disabled={off} onChange={(v) => patch({ psiEarly: v })} />
      <NumField label="ψ a edad avanzada" unit="–" value={s.psiLate} minExclusive max={1} disabled={off} onChange={(v) => patch({ psiLate: v })} />
      <NumField label="T₁ (ψ temprano hasta)" unit="d" value={s.psiT1} disabled={off} onChange={(v) => patch({ psiT1: v })} />
      <NumField label="T₂ (ψ avanzado desde)" unit="d" value={s.psiT2} disabled={off} error={psiErr} onChange={(v) => patch({ psiT2: v })} />
      <h4>Retracción (fib MC2010)</h4>
      <CheckField label="Retracción autógena" checked={s.includeAutogenous} onChange={(v) => patch({ includeAutogenous: v })} />
      <CheckField label="Retracción por secado" checked={s.includeDrying} onChange={(v) => patch({ includeDrying: v })} />
      <SelectField
        label="Clase de cemento"
        value={s.cementClass}
        disabled={off}
        options={[
          { value: '32.5N', label: '32.5 N' },
          { value: '32.5R_42.5N', label: '32.5 R / 42.5 N' },
          { value: '42.5R_52.5', label: '42.5 R / 52.5' },
        ]}
        onChange={(v) => patch({ cementClass: v })}
      />
      <NumField label="Humedad relativa HR" unit="%" value={s.relativeHumidity} min={40} max={99} disabled={off || !s.includeDrying} onChange={(v) => patch({ relativeHumidity: v })} />
      <NumField label="Factor de ajuste autógena" unit="–" value={s.autogenousFactor} disabled={off || !s.includeAutogenous} onChange={(v) => patch({ autogenousFactor: v })} />
      <NumField label="Factor de ajuste secado" unit="–" value={s.dryingFactor} disabled={off || !s.includeDrying} onChange={(v) => patch({ dryingFactor: v })} />
      <p className="hint">El secado solo afecta a elementos de superficie con cara seca (h local = 2·V/u del elemento). Factores 1.0 = modelo MC2010.</p>
      {cw && (
        <>
          <h4>Ancho de fisura (CIRIA C660)</h4>
          <CheckField label="Estimar el ancho de fisura" checked={cw.enabled} onChange={(v) => patchCW({ enabled: v })} />
          <CheckField label="Con armadura superficial de control" checked={cw.reinforced} onChange={(v) => patchCW({ reinforced: v })} />
          <NumField label="Diámetro de barra φ" unit="mm" value={cw.barDiameter} minExclusive disabled={cwOff || !cw.reinforced} onChange={(v) => patchCW({ barDiameter: v })} />
          <NumField label="Separación s (por cara)" unit="mm" value={cw.barSpacing} minExclusive disabled={cwOff || !cw.reinforced} onChange={(v) => patchCW({ barSpacing: v })} />
          <NumField label="Recubrimiento c" unit="mm" value={cw.cover} disabled={cwOff} onChange={(v) => patchCW({ cover: v })} />
          <NumField label="Módulo del acero E_s" unit="GPa" value={cw.steelE} minExclusive disabled={cwOff} onChange={(v) => patchCW({ steelE: v })} />
          <NumField label="Fluencia del acero f_yk" unit="MPa" value={cw.fyk} minExclusive disabled={cwOff} onChange={(v) => patchCW({ fyk: v })} />
          <NumField label="Adherencia k₁ (0.8 corrugada)" unit="–" value={cw.k1} minExclusive disabled={cwOff} onChange={(v) => patchCW({ k1: v })} />
          <NumField label="Ancho límite w_lim" unit="mm" value={cw.wLimit} minExclusive disabled={cwOff} title="0.3 general; 0.2 agresivo o estanqueidad" onChange={(v) => patchCW({ wLimit: v })} />
        </>
      )}
      <h4>Niveles de I_cr (JCI, referencia)</h4>
      <ul className="jci-levels" data-testid="jci-levels">
        {JCI_LEVELS.map((l) => (
          <li key={l.value}>
            <i style={{ background: l.color }} />
            <b>{l.short}</b> {l.label}
          </li>
        ))}
        <li>
          <i style={{ background: JCI_BELOW_COLOR }} />
          <b>&lt; 1.0</b> Probabilidad de fisuración alta
        </li>
      </ul>
      <p className="hint">El criterio de verificación es el I_cr mínimo de la sección 5 (valor actual {p.criteria.minCrackIndex}).</p>
      {s.enabled && (
        <div className={`est-box ${long ? 'warn' : ''}`} data-testid="stress-estimate">
          ≈ <b>{elems.toLocaleString('es')}</b> elementos · {Math.ceil(p.settings.durationH / s.everyH)} pasos mecánicos por escenario · tiempo estimado adicional ≈ <b>{fmtDuration(est)}</b>
          {long && <div>El cálculo de esfuerzos puede tardar más de 1 minuto: aumente el intervalo, agrupe celdas o aumente dx.</div>}
        </div>
      )}
    </Section>
  );
}
