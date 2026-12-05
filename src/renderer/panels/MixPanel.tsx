import { useMemo } from 'react';
import { computeAdiabaticEstimate } from '../../core/analysis';
import { MIX_PRESETS } from '../defaults';
import { useProjectActions, useStore } from '../store';
import { CheckField, NumField, Section } from './fields';

export function MixPanel() {
  const { state } = useStore();
  const act = useProjectActions();
  const p = state.project;
  const m = p.mix;
  const edit = (x: Partial<typeof m>) => act.patchMix({ ...x, name: 'Personalizada' });
  const cm = m.cement + m.slag + m.flyAsh;

  const est = useMemo(() => {
    try {
      return computeAdiabaticEstimate(p);
    } catch {
      return null;
    }
  }, [p]);
  const ok = est ? est.Tpeak <= p.criteria.maxTemperature : true;

  return (
    <Section title="2. Mezcla de concreto">
      <label className="field">
        <span className="field-label">Preset</span>
        <select
          value={MIX_PRESETS.some((x) => x.name === m.name) ? m.name : ''}
          onChange={(e) => {
            const pr = MIX_PRESETS.find((x) => x.name === e.target.value);
            if (pr) act.patchMix({ ...pr });
          }}
        >
          <option value="">Personalizada</option>
          {MIX_PRESETS.map((x) => (
            <option key={x.name} value={x.name}>
              {x.name}
            </option>
          ))}
        </select>
        <span className="field-unit" />
      </label>
      <NumField label="Cemento" unit="kg/m³" value={m.cement} onChange={(v) => edit({ cement: v })} />
      <NumField label="Escoria" unit="kg/m³" value={m.slag} onChange={(v) => edit({ slag: v })} />
      <NumField label="Ceniza volante" unit="kg/m³" value={m.flyAsh} onChange={(v) => edit({ flyAsh: v })} />
      <NumField label="CaO de la ceniza" unit="fracción" value={m.flyAshCaO} max={1} onChange={(v) => edit({ flyAshCaO: v })} />
      <NumField label="Agua" unit="kg/m³" value={m.water} minExclusive onChange={(v) => edit({ water: v })} />
      <div className="hint">a/cm = {cm > 0 ? (m.water / cm).toFixed(3) : '—'}</div>
      <NumField label="Calor del cemento H_cem" unit="kJ/kg" value={m.Hcem / 1000} onChange={(v) => edit({ Hcem: v * 1000 })} />
      <NumField label="τ (tiempo característico)" unit="h" value={m.tau} minExclusive onChange={(v) => edit({ tau: v })} />
      <NumField label="β (forma)" unit="–" value={m.beta} minExclusive onChange={(v) => edit({ beta: v })} />
      <CheckField label="α_u automático (Mills)" checked={m.autoAlphaU} onChange={(v) => edit({ autoAlphaU: v })} />
      <NumField
        label="α_u"
        unit="–"
        value={m.autoAlphaU && est ? Number(est.alphaU.toFixed(4)) : m.alphaU}
        max={1}
        minExclusive
        disabled={m.autoAlphaU}
        onChange={(v) => edit({ alphaU: v })}
      />
      <NumField label="Energía de activación E_a" unit="kJ/mol" value={m.Ea / 1000} minExclusive onChange={(v) => edit({ Ea: v * 1000 })} />
      <NumField label="Densidad ρ" unit="kg/m³" value={m.density} minExclusive onChange={(v) => edit({ density: v })} />
      <NumField label="Calor específico c" unit="J/(kg·K)" value={m.specificHeat} minExclusive onChange={(v) => edit({ specificHeat: v })} />
      <NumField label="Conductividad k" unit="W/(m·K)" value={m.conductivity} minExclusive onChange={(v) => edit({ conductivity: v })} />
      <NumField label="Dilatación térmica α" unit="×10⁻⁶/K" value={m.alphaThermal * 1e6} onChange={(v) => edit({ alphaThermal: v * 1e-6 })} />
      <NumField label="f'c a 28 d" unit="MPa" value={m.fc28} minExclusive onChange={(v) => edit({ fc28: v })} />
      <NumField label="Temp. de colocación" unit="°C" value={p.placementTemperature} min={-20} onChange={(v) => act.patch({ placementTemperature: v })} />
      <div className={`precheck ${ok ? 'ok' : 'bad'}`}>
        <strong>Análisis previo adiabático</strong>
        {est ? (
          <>
            <div>ΔT_ad = {est.dTad.toFixed(1)} °C</div>
            <div>
              T_pico adiabática = {est.Tpeak.toFixed(1)} °C {ok ? '✔' : '✘'} (límite {p.criteria.maxTemperature} °C)
            </div>
            <div className="hint">
              C_c = {est.Cc.toFixed(0)} kg/m³ · α_u = {est.alphaU.toFixed(3)} · H_u = {(est.Hu / 1000).toFixed(0)} kJ/kg
            </div>
          </>
        ) : (
          <div className="hint">No disponible.</div>
        )}
      </div>
    </Section>
  );
}
