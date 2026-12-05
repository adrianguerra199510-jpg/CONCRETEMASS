import { useEffect, useRef, useState } from 'react';
import type { ScenarioId } from '../../shared/types';
import { ANIM_FIELDS, ANIM_FIELD_LABELS, ANIM_SPEEDS, formatTimeLabel, timeAtPos } from './animation';
import type { AnimField, AnimationController, TimelineMark } from './animation';
import type { AnimFrameInfo } from './ThermalViewer';

const MARK_GLYPH: Record<TimelineMark['kind'], string> = { peakT: 'T', maxSigma: 'σ', minIcr: 'I', stage: 'E' };

export interface AnimationBarProps {
  ctrl: AnimationController;
  times: number[];
  marks: TimelineMark[];
  playing: boolean;
  onPlay: (playing: boolean) => void;
  speed: number;
  onSpeed: (s: number) => void;
  loop: boolean;
  onLoop: (b: boolean) => void;
  field: AnimField;
  onField: (f: AnimField) => void;
  /** Sin esfuerzos solo se anima la temperatura. */
  hasStress: boolean;
  scaleInstant: boolean;
  onScaleInstant: (b: boolean) => void;
  accumulate: boolean;
  onAccumulate: (b: boolean) => void;
  smooth: boolean;
  onSmooth: (b: boolean) => void;
  surface: boolean;
  onSurface: (b: boolean) => void;
  info: AnimFrameInfo | null;
  scenarios: { id: ScenarioId; label: string }[];
  scenario: ScenarioId | null;
  onScenario: (s: ScenarioId) => void;
  /** Progreso de la grabación (0–1) o null si no se graba. */
  recording: number | null;
  onRecord: () => void;
  onCancelRecord: () => void;
  recordError: string | null;
}

/** Barra de animación superpuesta en la parte inferior del visor (§4.4). */
export function AnimationBar(p: AnimationBarProps) {
  const { ctrl, times } = p;
  const n = times.length;
  const [pos, setPos] = useState(ctrl.pos);
  const lastRef = useRef(0);
  useEffect(() => {
    setPos(ctrl.pos);
    return ctrl.onPos((v) => {
      const now = performance.now();
      if (!ctrl.playing || now - lastRef.current > 50) {
        lastRef.current = now;
        setPos(v);
      }
    });
  }, [ctrl]);

  const rec = p.recording !== null;
  const pause = () => p.onPlay(false);
  const t = timeAtPos(times, pos);
  const v = p.info?.volume;
  const frac = (m: TimelineMark) => (n > 1 ? m.pos / (n - 1) : 0);
  // Marcas casi coincidentes (p. ej. máx σ₁ y mín I_cr en el mismo instante): se separan 14 px para que ambas se vean y se puedan pulsar.
  const markShift = p.marks.map((m, i) => {
    let k = 0;
    for (let j = 0; j < i; j++) if (Math.abs(frac(p.marks[j]) - frac(m)) < 0.015) k++;
    return k * 14;
  });

  return (
    <div className="cmv-anim" data-testid="anim-bar" onKeyDown={(e) => e.stopPropagation()}>
      <div className="cmv-anim-row">
        <div className="cmv-anim-group" role="group" aria-label="Transporte">
          <button type="button" title="Ir al inicio" aria-label="Inicio" disabled={rec} data-testid="anim-first" onClick={() => { pause(); ctrl.seek(0); }}>
            ⏮
          </button>
          <button type="button" title="Paso atrás (←)" aria-label="Paso atrás" disabled={rec} data-testid="anim-prev" onClick={() => { pause(); ctrl.step(-1); }}>
            ◂
          </button>
          <button
            type="button"
            className="cmv-anim-play"
            title={p.playing ? 'Pausa (espacio)' : 'Reproducir (espacio)'}
            aria-label={p.playing ? 'Pausa' : 'Reproducir'}
            disabled={rec}
            data-testid="anim-play"
            onClick={() => p.onPlay(!p.playing)}
          >
            {p.playing ? '⏸' : '▶'}
          </button>
          <button type="button" title="Paso adelante (→)" aria-label="Paso adelante" disabled={rec} data-testid="anim-next" onClick={() => { pause(); ctrl.step(1); }}>
            ▸
          </button>
          <button type="button" title="Ir al final" aria-label="Final" disabled={rec} data-testid="anim-last" onClick={() => { pause(); ctrl.seek(n - 1); }}>
            ⏭
          </button>
        </div>
        <div className="cmv-anim-group" role="group" aria-label="Velocidad">
          {ANIM_SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              className={p.speed === s ? 'cmv-active' : ''}
              disabled={rec}
              data-testid={`anim-speed-${s}`}
              title={`${s}× (1× = 1 snapshot cada 250 ms)`}
              onClick={() => p.onSpeed(s)}
            >
              {s}×
            </button>
          ))}
        </div>
        <button type="button" className={p.loop ? 'cmv-active' : ''} title="Repetir al llegar al final" data-testid="anim-loop" disabled={rec} onClick={() => p.onLoop(!p.loop)}>
          ⟲ Bucle
        </button>
        <span className="cmv-anim-time" data-testid="anim-time">
          t = {formatTimeLabel(t)}
        </span>
        <span className="cmv-anim-spacer" />
        {rec ? (
          <>
            <span data-testid="anim-rec-progress">Grabando {Math.round((p.recording ?? 0) * 100)} %</span>
            <button type="button" onClick={p.onCancelRecord} data-testid="anim-rec-cancel">
              Cancelar
            </button>
          </>
        ) : (
          <button type="button" onClick={p.onRecord} title="Graba el recorrido completo a un archivo webm con la leyenda y el tiempo" data-testid="anim-record">
            ● Grabar video
          </button>
        )}
      </div>

      {p.field === 'cracking' && v && (
        <div className="cmv-anim-row">
          <span className="cmv-anim-vol" data-testid="anim-volume" title="Elementos con I_cr < 1.0 (fisuración probable, P ≥ 50 %) sobre el volumen total de concreto">
            Fisurado: <b>{v.crackedM3.toFixed(1)} m³</b> ({v.crackedPct.toFixed(1)} %) · riesgo {v.riskM3.toFixed(1)} m³ ({v.riskPct.toFixed(1)} %)
          </span>
        </div>
      )}

      <div className="cmv-anim-row">
        {p.scenarios.length > 1 && (
          <select value={p.scenario ?? ''} onChange={(e) => p.onScenario(e.target.value as ScenarioId)} disabled={rec} data-testid="anim-scenario" title="Escenario mostrado">
            {p.scenarios.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        )}
        <div className="cmv-anim-track">
          <input
            type="range"
            min={0}
            max={Math.max(1, n - 1)}
            step="any"
            value={pos}
            disabled={rec}
            data-testid="anim-slider"
            aria-label="Tiempo"
            onChange={(e) => {
              pause();
              ctrl.seek(Number(e.target.value));
            }}
          />
          <div className="cmv-anim-marks">
            {p.marks.map((m, mi) => (
              <button
                key={`${m.kind}-${m.timeH}`}
                type="button"
                className={`cmv-mark cmv-mark-${m.kind}`}
                style={{ left: `calc(8px + (100% - 16px) * ${frac(m)} + ${markShift[mi]}px)` }}
                title={m.label}
                disabled={rec}
                data-testid={`anim-mark-${m.kind}`}
                onClick={() => {
                  pause();
                  ctrl.seek(m.pos);
                }}
              >
                {MARK_GLYPH[m.kind]}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="cmv-anim-row cmv-anim-opts">
        <label title="Campo animado en la superficie exterior y en los cortes">
          Campo{' '}
          <select value={p.field} onChange={(e) => p.onField(e.target.value as AnimField)} disabled={rec} data-testid="field-select">
            {ANIM_FIELDS.filter((f) => p.hasStress || f === 'temperature').map((f) => (
              <option key={f} value={f}>
                {ANIM_FIELD_LABELS[f]}
              </option>
            ))}
          </select>
        </label>
        {p.field === 'cracking' && (
          <label className="cmv-check" title="Mínimo de I_cr hasta t: una fisura no se cierra" style={{ width: 'auto' }}>
            <input type="checkbox" checked={p.accumulate} onChange={(e) => p.onAccumulate(e.target.checked)} disabled={rec} data-testid="anim-accum" />
            Acumulado
          </label>
        )}
        <label className="cmv-check" title="Escala de colores del instante en vez de la fija (mín/máx de todos los snapshots)" style={{ width: 'auto' }}>
          <input type="checkbox" checked={p.scaleInstant} onChange={(e) => p.onScaleInstant(e.target.checked)} disabled={rec} data-testid="anim-scale" />
          Escala por instante
        </label>
        <label className="cmv-check" title="Interpolación lineal entre snapshots (se desactiva a 4×)" style={{ width: 'auto' }}>
          <input type="checkbox" checked={p.smooth} onChange={(e) => p.onSmooth(e.target.checked)} disabled={rec} data-testid="anim-smooth" />
          Suavizar
        </label>
        <label className="cmv-check" title="Colorear la superficie exterior con el campo (si no, concreto gris)" style={{ width: 'auto' }}>
          <input type="checkbox" checked={p.surface} onChange={(e) => p.onSurface(e.target.checked)} disabled={rec} data-testid="anim-surface" />
          Superficie
        </label>
      </div>
      {p.recordError && (
        <div className="cmv-anim-err" role="alert" data-testid="anim-rec-error">
          {p.recordError}
        </div>
      )}
    </div>
  );
}
