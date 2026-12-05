import type { FaceId } from '../../shared/types';
import { FACE_IDS, FACE_LABELS } from '../defaults';
import { useProjectActions, useStore } from '../store';
import { CheckField, NumField, Section } from './fields';

export function EnvironmentPanel() {
  const { state } = useStore();
  const act = useProjectActions();
  const { climate: c, soil: s, faces } = state.project;
  return (
    <Section title="3. Ambiente, contornos y suelo">
      <h4>Clima</h4>
      <NumField label="T ambiente media" unit="°C" value={c.ambientMean} min={-50} onChange={(v) => act.patchClimate({ ambientMean: v })} />
      <NumField label="Amplitud diaria (±)" unit="°C" value={c.ambientAmplitude} onChange={(v) => act.patchClimate({ ambientAmplitude: v })} />
      <NumField label="Viento" unit="m/s" value={c.wind} onChange={(v) => act.patchClimate({ wind: v })} />
      <NumField label="Irradiancia solar pico" unit="W/m²" value={c.solarPeak} onChange={(v) => act.patchClimate({ solarPeak: v })} />
      <NumField label="Absortividad solar" unit="–" value={c.solarAbsorptivity} max={1} onChange={(v) => act.patchClimate({ solarAbsorptivity: v })} />
      <NumField label="Hora del vaciado" unit="h (0–24)" value={c.placementHour} max={24} onChange={(v) => act.patchClimate({ placementHour: v })} />
      <h4>Contornos (6 caras)</h4>
      <table className="faces">
        <thead>
          <tr>
            <th>Cara</th>
            <th>Tipo</th>
            <th>R (m²K/W)</th>
            <th>Retiro (h)</th>
          </tr>
        </thead>
        <tbody>
          {FACE_IDS.map((id: FaceId) => {
            const f = faces.find((x) => x.face === id)!;
            return (
              <tr key={id}>
                <td>{FACE_LABELS[id]}</td>
                <td>
                  <select value={f.type} onChange={(e) => act.patchFace(id, { type: e.target.value as 'ambient' | 'adiabatic' })}>
                    <option value="ambient">Ambiente</option>
                    <option value="adiabatic">Adiabática</option>
                  </select>
                </td>
                <td>
                  <NumField label="" value={f.formworkR} disabled={f.type === 'adiabatic'} onChange={(v) => act.patchFace(id, { formworkR: v })} />
                </td>
                <td>
                  <NumField label="" value={f.formworkRemovalH} allowInfinity disabled={f.type === 'adiabatic' || f.formworkR === 0} onChange={(v) => act.patchFace(id, { formworkRemovalH: v })} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="hint">R = resistencia de encofrado/aislamiento (0 = expuesto). Retiro “∞” = nunca.</div>
      <h4>Suelo</h4>
      <CheckField label="Modelar suelo bajo el concreto" checked={s.enabled} onChange={(v) => act.patchSoil({ enabled: v })} />
      <NumField label="Profundidad" unit="m" value={s.depth} disabled={!s.enabled} onChange={(v) => act.patchSoil({ depth: v })} />
      <NumField label="Densidad" unit="kg/m³" value={s.density} disabled={!s.enabled} onChange={(v) => act.patchSoil({ density: v })} />
      <NumField label="Calor específico" unit="J/(kg·K)" value={s.specificHeat} disabled={!s.enabled} onChange={(v) => act.patchSoil({ specificHeat: v })} />
      <NumField label="Conductividad" unit="W/(m·K)" value={s.conductivity} disabled={!s.enabled} onChange={(v) => act.patchSoil({ conductivity: v })} />
      <NumField label="T profunda" unit="°C" value={s.deepTemperature} min={-50} disabled={!s.enabled} onChange={(v) => act.patchSoil({ deepTemperature: v })} />
    </Section>
  );
}
