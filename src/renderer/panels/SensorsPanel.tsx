import { sensorDimensions } from '../../core/sensors';
import type { Vec3 } from '../../shared/types';
import { ROLE_COLORS, ROLE_LABELS, concreteBBox, sensorPeak, totalThermocouples } from '../sensorUi';
import { useProjectActions, useStore } from '../store';
import { RepresentativityNotice } from './RepresentativityNotice';
import { CheckField, NumField, Section } from './fields';

const NAMES = { sinEnfriamiento: 'Sin enfriamiento', conEnfriamiento: 'Con enfriamiento' } as const;

/** Panel "6. Termocuplas": ajustes de ubicación automática, tabla editable y medidas de obra. */
export function SensorsPanel() {
  const { state, dispatch } = useStore();
  const act = useProjectActions();
  const { sensors, sensorSettings: ss, bodies } = state.project;
  const box = concreteBBox(bodies);
  const vis = state.results[state.visibleScenario];
  const manual = !ss.autoPlace;

  const setCoord = (id: string, pos: Vec3, axis: number, v: number) => {
    const p: Vec3 = [...pos] as Vec3;
    p[axis] = v;
    act.patchSensor(id, { position: p });
  };

  return (
    <Section title="6. Termocuplas" open>
      <CheckField label="Ubicación automática" checked={ss.autoPlace} onChange={(v) => act.patchSensorSettings({ autoPlace: v })} />
      <NumField label="Profundidad de superficie" unit="m" value={ss.surfaceDepth} minExclusive onChange={(v) => act.patchSensorSettings({ surfaceDepth: v })} />
      <NumField label="Redundancia (TC por punto)" unit="–" value={ss.redundancy} min={1} onChange={(v) => act.patchSensorSettings({ redundancy: Math.max(1, Math.round(v)) })} />
      <NumField label="Separación máx. entre núcleos" unit="m" value={ss.maxCoreSpacing} minExclusive onChange={(v) => act.patchSensorSettings({ maxCoreSpacing: v })} />
      <CheckField label="Incluir esquina" checked={ss.includeCorner} onChange={(v) => act.patchSensorSettings({ includeCorner: v })} />
      <CheckField label="Incluir fondo" checked={ss.includeBottom} onChange={(v) => act.patchSensorSettings({ includeBottom: v })} />
      <CheckField label="Incluir agua (entrada y salida)" checked={ss.includeWater} onChange={(v) => act.patchSensorSettings({ includeWater: v })} />
      <button
        className="btn"
        onClick={() => {
          if (!ss.autoPlace) act.patchSensorSettings({ autoPlace: true });
          dispatch({ type: 'sensors/relocate' });
        }}
      >
        Reubicar automáticamente
      </button>
      {manual && (
        <p className="msg-warn">
          Ubicación manual: las termocuplas no se reubican al cambiar la geometría, los contornos o el trazado. Active “Ubicación
          automática” o pulse “Reubicar automáticamente” para recalcularlas.
        </p>
      )}
      <RepresentativityNotice />
      <div className="precheck">
        <strong>Total de termocuplas: {totalThermocouples(sensors)}</strong>
        <div>
          {sensors.length} puntos de medición (suma de la redundancia de cada punto)
        </div>
      </div>
      {sensors.length > 0 && (
        <>
          <h4>Ubicación (m, coordenadas del modelo)</h4>
          <table className="tc-table">
            <thead>
              <tr>
                <th>TC / rol</th>
                <th>X</th>
                <th>Y</th>
                <th>Z</th>
              </tr>
            </thead>
            <tbody>
              {sensors.map((s) => (
                <tr key={s.id} title={s.description}>
                  <td>
                    <span className="tc-dot" style={{ background: ROLE_COLORS[s.role] }} />
                    <b>{s.label}</b> <span className="tc-sub">×{s.redundancy}{s.set > 0 ? ` · set ${s.set}` : ''}</span>
                    <div className="tc-sub">{ROLE_LABELS[s.role]}</div>
                  </td>
                  {[0, 1, 2].map((ax) => (
                    <td key={ax}>
                      <NumField label="" min={-1e6} value={s.position[ax]} onChange={(v) => setCoord(s.id, s.position, ax, v)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <h4>Medidas de obra y T predicha ({NAMES[state.visibleScenario]})</h4>
          <table className="tc-table">
            <thead>
              <tr>
                <th>TC</th>
                <th title="Distancia desde la cara −X">−X</th>
                <th title="Distancia desde la cara −Y">−Y</th>
                <th title="Altura sobre el fondo">Fondo</th>
                <th title="Profundidad bajo la cara superior">Prof.</th>
                <th title="Temperatura máxima predicha">T máx</th>
                <th title="Hora de la T máxima">t (h)</th>
              </tr>
            </thead>
            <tbody>
              {sensors.map((s) => {
                const d = box ? sensorDimensions(s.position, box) : null;
                const pk = sensorPeak(vis, s.id);
                return (
                  <tr key={s.id}>
                    <td>{s.label}</td>
                    <td className="num">{d ? d.fromMinX.toFixed(2) : '—'}</td>
                    <td className="num">{d ? d.fromMinY.toFixed(2) : '—'}</td>
                    <td className="num">{d ? d.fromBottom.toFixed(2) : '—'}</td>
                    <td className="num">{d ? d.depthFromTop.toFixed(2) : '—'}</td>
                    <td className="num">{pk ? pk.T.toFixed(1) : '—'}</td>
                    <td className="num">{pk ? pk.timeH.toFixed(1) : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="hint">Medidas en m desde las caras del bloque de concreto; T máx en °C.</div>
        </>
      )}
    </Section>
  );
}
