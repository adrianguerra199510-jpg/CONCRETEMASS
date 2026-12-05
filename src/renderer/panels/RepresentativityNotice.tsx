import { adjustCoresToPeak, unrepresentativeEntries } from '../sensorAdjust';
import { useStore } from '../store';

const NAMES = { sinEnfriamiento: 'Sin enfriamiento', conEnfriamiento: 'Con enfriamiento' } as const;

/** Aviso de representatividad de los sensores de núcleo (calcLog 'Termocuplas', pass = false) y botón de ajuste al pico simulado. */
export function RepresentativityNotice() {
  const { state, dispatch } = useStore();
  const bad = unrepresentativeEntries(state.results);
  if (!bad.length) return null;
  const apply = () => {
    const adj = adjustCoresToPeak(state.project, state.results);
    if (!adj) return;
    // Equivale a una edición manual: auto = false y se desactiva la ubicación automática (aviso existente en el panel).
    dispatch({
      type: 'project/update',
      fn: (p) => ({ ...p, sensors: adj.sensors, sensorSettings: { ...p.sensorSettings, autoPlace: false } }),
    });
  };
  return (
    <div className="msg-warn" data-testid="rep-notice">
      <b>Sensor de núcleo no representativo del pico simulado.</b>
      <ul>
        {bad.map((b) => (
          <li key={b.scenario}>
            {NAMES[b.scenario]}: {b.titles.map((t) => t.split(':')[0]).join('; ')}
          </li>
        ))}
      </ul>
      <button className="btn" disabled={state.stale} onClick={apply}>
        Ajustar núcleo al pico simulado
      </button>
      <div className="hint">
        Mueve cada núcleo a la celda más caliente del escenario {state.results.conEnfriamiento ? 'con' : 'sin'} enfriamiento y
        re-deriva sus sensores de superficie. Vuelva a ejecutar el análisis para actualizar la verificación.
      </div>
    </div>
  );
}
