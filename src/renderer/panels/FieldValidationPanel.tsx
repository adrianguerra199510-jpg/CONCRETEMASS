import { useRef, useState } from 'react';
import type { FieldValidationSettings } from '../../shared/types';
import { DEFAULT_CSV_OPTIONS, buildTemplateCsv, effectiveDecimal, parseMeasurementsCsv, summarizeReadings, type CsvOptions } from '../validation/fieldCsv';
import { mergeReadings, selectedSensors } from '../validation/fieldValidation';
import { useFieldValidation } from '../validation/useFieldValidation';
import { CheckField, NumField, SelectField, Section } from './fields';

const QUICK = [0.5, 1, 2, 4, 6];

function download(name: string, text: string): void {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Panel "10. Validación en campo": plantilla CSV teórico/medido, importación de lecturas y ajustes del anexo. */
export function FieldValidationPanel() {
  const { project, fv, result, dispatch } = useFieldValidation();
  const [csv, setCsv] = useState<CsvOptions>(DEFAULT_CSV_OPTIONS);
  const [msgs, setMsgs] = useState<string[]>([]);
  const [info, setInfo] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const patch = (p: Partial<FieldValidationSettings>) => dispatch({ type: 'field/patch', patch: p });
  const sensors = project.sensors;
  const chosen = new Set(selectedSensors(sensors, fv).map((s) => s.id));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(id);
    else next.delete(id);
    patch({ sensorIds: sensors.filter((s) => next.has(s.id)).map((s) => s.id) });
  };
  const summary = summarizeReadings(fv.readings, sensors);
  const dec = effectiveDecimal(csv);

  const template = () => {
    const text = buildTemplateCsv(project, result, fv, csv);
    const nm = project.name.replace(/[^\w\-. ]+/g, '_') || 'proyecto';
    download(`${nm}_plantilla_validacion.csv`, text);
  };
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    const imp = parseMeasurementsCsv(await f.text(), sensors, fv);
    setMsgs(imp.warnings);
    if (imp.readings.length) {
      patch({ readings: mergeReadings(fv.readings, imp.readings) });
      setInfo(`Importadas ${imp.readings.length} lectura(s) — formato ${imp.format} (separador "${imp.delimiter === '\t' ? 'tab' : imp.delimiter}", decimal "${imp.decimal}").`);
    } else setInfo('No se importó ninguna lectura.');
    if (file.current) file.current.value = '';
  };

  return (
    <Section title="10. Validación en campo">
      <p className="hint">
        Compara la temperatura teórica de las termocuplas con las lecturas de obra. Descargue la plantilla, complete las columnas «medido» durante el vaciado e impórtela de nuevo; el reporte incluye el Anexo A con la tabla.
      </p>
      <div className="field-label">Intervalo de la tabla</div>
      <div className="quick-row" data-testid="fv-quick">
        {QUICK.map((q) => (
          <button key={q} type="button" className={`btn ${fv.intervalH === q ? 'active' : ''}`} onClick={() => patch({ intervalH: q })}>
            {q} h
          </button>
        ))}
      </div>
      <NumField label="Intervalo (libre)" unit="h" value={fv.intervalH} minExclusive onChange={(v) => patch({ intervalH: v })} />
      <label className="field">
        <span className="field-label">Inicio del vaciado</span>
        <input type="datetime-local" data-testid="fv-start" style={{ gridColumn: '2 / span 2' }} value={fv.startDateTime} onChange={(e) => patch({ startDateTime: e.target.value })} />
      </label>
      <SelectField
        label="Escenario comparado"
        value={fv.scenario}
        options={[
          { value: 'sinEnfriamiento', label: 'Sin enfriamiento' },
          { value: 'conEnfriamiento', label: 'Con enfriamiento' },
        ]}
        onChange={(v) => patch({ scenario: v })}
      />
      <NumField label="Tolerancia |medido − teórico|" unit="°C" value={fv.toleranceC} minExclusive onChange={(v) => patch({ toleranceC: v })} />
      <h4>Termocuplas incluidas</h4>
      {sensors.length === 0 ? (
        <p className="hint">Ejecute el análisis para ubicar las termocuplas.</p>
      ) : (
        <>
          <div className="quick-row">
            <button type="button" className="btn" onClick={() => patch({ sensorIds: [] })}>Todas</button>
            <button type="button" className="btn" onClick={() => patch({ sensorIds: sensors.filter((s) => s.role === 'nucleo').map((s) => s.id) })}>Solo núcleos</button>
          </div>
          <div className="fv-sensors" data-testid="fv-sensors">
            {sensors.map((s) => (
              <label key={s.id} className="check">
                <input type="checkbox" checked={chosen.has(s.id)} onChange={(e) => toggle(s.id, e.target.checked)} />
                <span>{s.label} <small className="hint">{s.description.slice(0, 28)}</small></span>
              </label>
            ))}
          </div>
          <CheckField label="Incluir sensores de agua cuando la selección es «Todas»" checked={fv.includeWater} onChange={(v) => patch({ includeWater: v, sensorIds: [] })} />
        </>
      )}
      <h4>Archivo CSV</h4>
      <SelectField
        label="Separador"
        value={csv.delimiter}
        options={[{ value: ';', label: '; (punto y coma)' }, { value: ',', label: ', (coma)' }, { value: '\t', label: 'Tabulador' }]}
        onChange={(v) => setCsv({ ...csv, delimiter: v })}
      />
      <SelectField label="Decimal" value={dec} options={[{ value: ',', label: ', (coma)' }, { value: '.', label: '. (punto)' }]} onChange={(v) => setCsv({ ...csv, decimal: v })} />
      {csv.delimiter === ',' && <p className="hint">Con separador «,» el decimal es siempre punto.</p>}
      <button type="button" className="btn big" data-testid="fv-template" disabled={sensors.length === 0 || !result} onClick={template}>
        Descargar plantilla CSV
      </button>
      {sensors.length > 0 && !result && <p className="hint">Ejecute el escenario «{fv.scenario === 'conEnfriamiento' ? 'con' : 'sin'} enfriamiento» para generar la plantilla con valores teóricos.</p>}
      <input ref={file} type="file" accept=".csv,.txt,text/csv" style={{ display: 'none' }} data-testid="fv-file" onChange={(e) => void onFile(e.target.files?.[0])} />
      <button type="button" className="btn big" data-testid="fv-import" disabled={sensors.length === 0} onClick={() => file.current?.click()}>
        Importar mediciones (CSV)
      </button>
      {info && <p className="hint" data-testid="fv-info">{info}</p>}
      {msgs.length > 0 && (
        <ul className="msg-warn" data-testid="fv-warn">
          {msgs.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}
      {fv.readings.length > 0 && (
        <div className="est-box" data-testid="fv-summary">
          <b>{fv.readings.length}</b> lectura(s) en {summary.length} termocupla(s):
          <ul className="fv-list">
            {summary.map((s) => (
              <li key={s.label}>
                {s.label}: {s.n} lect., {s.minT.toFixed(1)}–{s.maxT.toFixed(1)} °C, t = {s.t0}–{s.t1} h
              </li>
            ))}
          </ul>
          <button type="button" className="btn" data-testid="fv-clear" onClick={() => { patch({ readings: [] }); setInfo(''); setMsgs([]); }}>
            Limpiar lecturas
          </button>
        </div>
      )}
    </Section>
  );
}
