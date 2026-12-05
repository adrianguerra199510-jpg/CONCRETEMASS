import { Fragment } from 'react';
import type { ReactNode } from 'react';
import type { FaceId, FaceKind, FormworkMaterial } from '../../shared/types';
import { FACE_KIND_LABELS, FACE_KIND_ORDER, FORMWORK_LABELS, FORMWORK_ORDER, conditionColor, withKind, withMaterial } from '../faceUi';
import { FACE_IDS, FACE_LABELS } from '../defaults';
import { useProjectActions, useStore } from '../store';
import { CheckField, NumField, Section } from './fields';

function Mini({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="mini">
      <span>{label}</span>
      {children}
    </div>
  );
}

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
      <h4>Condición de las 6 caras</h4>
      <table className="faces">
        <thead>
          <tr>
            <th>Cara</th>
            <th>Tipo</th>
            <th>Material</th>
          </tr>
        </thead>
        <tbody>
          {FACE_IDS.map((id: FaceId) => {
            const f = faces.find((x) => x.face === id)!;
            const enc = f.kind === 'encofrado';
            const contact = f.kind === 'concretoExistente' || f.kind === 'suelo';
            return (
              <Fragment key={id}>
                <tr className="face-main">
                  <td>
                    <span className="face-dot" style={{ background: conditionColor(f) }} />
                    {FACE_LABELS[id]}
                  </td>
                  <td>
                    <select value={f.kind} onChange={(e) => act.setFace(withKind(f, e.target.value as FaceKind))}>
                      {FACE_KIND_ORDER.map((k) => (
                        <option key={k} value={k}>
                          {FACE_KIND_LABELS[k]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    {enc ? (
                      <select value={f.formworkMaterial} onChange={(e) => act.setFace(withMaterial(f, e.target.value as FormworkMaterial))}>
                        {FORMWORK_ORDER.map((m) => (
                          <option key={m} value={m}>
                            {FORMWORK_LABELS[m]}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="hint">—</span>
                    )}
                  </td>
                </tr>
                {f.kind !== 'adiabatica' && (
                  <tr className="face-detail">
                    <td colSpan={3}>
                      <div className="mini-row">
                        {enc && (
                          <>
                            <Mini label="R encofrado (m²K/W)">
                              <NumField label="" value={f.formworkR} disabled={f.formworkMaterial !== 'personalizado'} onChange={(v) => act.patchFace(id, { formworkR: v })} />
                            </Mini>
                            <Mini label="Retiro encofrado (h)">
                              <NumField label="" value={f.formworkRemovalH} allowInfinity onChange={(v) => act.patchFace(id, { formworkRemovalH: v })} />
                            </Mini>
                          </>
                        )}
                        {(enc || f.kind === 'expuesta') && (
                          <>
                            <Mini label={enc ? 'Aislamiento R (m²K/W)' : 'Manta R (m²K/W)'}>
                              <NumField label="" value={f.insulationR} onChange={(v) => act.patchFace(id, { insulationR: v })} />
                            </Mini>
                            <Mini label="Retiro aislam. (h)">
                              <NumField label="" value={f.insulationRemovalH} allowInfinity disabled={f.insulationR === 0} onChange={(v) => act.patchFace(id, { insulationRemovalH: v })} />
                            </Mini>
                          </>
                        )}
                        {contact && (
                          <Mini label={f.kind === 'suelo' ? 'T del suelo (°C)' : 'T del concreto existente (°C)'}>
                            <NumField label="" value={f.contactTemperature} min={-50} onChange={(v) => act.patchFace(id, { contactTemperature: v })} />
                          </Mini>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      <div className="hint">
        También se asigna con clic derecho sobre una cara del visor. Retiro “∞” = nunca. R = 0 = sin aislamiento. Un encofrado retirado
        queda como cara expuesta.
      </div>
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
