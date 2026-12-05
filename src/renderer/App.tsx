import { useMemo, useRef, useState } from 'react';
import type { FaceId } from '../shared/types';
import { createDefaultProject } from './defaults';
import { LeftPanel } from './panels/LeftPanel';
import { ResultsPanel } from './panels/ResultsPanel';
import { StoreProvider, openProjectFile, saveProjectFile, useProjectActions, useStore } from './store';
import { concreteBBox } from './sensorUi';
import { SectionIcon } from './icons/SectionIcon';
import logoMark from './icons/logo-mark.svg';
import { ViewerPanel } from './viewer/ViewerPanel';

function TopBar() {
  const { state, dispatch } = useStore();
  const act = useProjectActions();
  const fileRef = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  return (
    <header className="topbar">
      <img src={logoMark} alt="" className="brand-logo" width={28} height={28} />
      <span className="brand">CONCRETEMASS</span>
      <input
        className="project-name"
        value={state.project.name}
        onChange={(e) => act.patch({ name: e.target.value })}
        aria-label="Nombre del proyecto"
      />
      <button
        className="btn-top"
        onClick={() => {
          if (confirm('¿Crear un proyecto nuevo? Se perderán los cambios no guardados.'))
            dispatch({ type: 'project/replace', project: createDefaultProject() });
        }}
      >
        <SectionIcon name="nuevo" />
        Nuevo
      </button>
      <button className="btn-top" onClick={() => fileRef.current?.click()}>
        <SectionIcon name="abrir" />
        Abrir
      </button>
      <button className="btn-top" onClick={() => saveProjectFile(state.project)}>
        <SectionIcon name="guardar" />
        Guardar
      </button>
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          try {
            dispatch({ type: 'project/replace', project: await openProjectFile(f) });
            setErr(null);
          } catch (x) {
            setErr(x instanceof Error ? x.message : String(x));
          }
        }}
      />
      {err && <span className="top-error">{err}</span>}
    </header>
  );
}

function Main() {
  const { state, dispatch } = useStore();
  const act = useProjectActions();
  const { project, results, visibleScenario, snapshotIndex, pickMode } = state;
  const result = results[visibleScenario] ?? null;
  const circuits = result && result.circuits.length > 0 ? result.circuits : state.previewCircuits;
  const L = project.cooling.layout;
  const selBodies = useMemo(() => project.bodies.filter((b) => b.selected), [project.bodies]);
  const concreteBox = useMemo(() => concreteBBox(project.bodies), [project.bodies]);
  const onFacePicked = (face: FaceId, mode: 'inlet' | 'outlet') => {
    act.patchLayout(mode === 'inlet' ? { inletFace: face } : { outletFace: face });
    dispatch({ type: 'pick/set', mode: 'none' });
  };
  return (
    <div className="body">
      <aside className="panel panel-left">
        <LeftPanel />
      </aside>
      <main id="viewer-root">
        <ViewerPanel
          bodies={selBodies}
          circuits={circuits}
          pipeOuterDiameter={project.cooling.pipe.outerDiameter}
          inletFace={L.inletFace}
          outletFace={L.outletFace}
          showInletOutlet={project.cooling.enabled}
          result={result}
          snapshotIndex={Math.min(snapshotIndex, Math.max(0, (result?.snapshots.length ?? 1) - 1))}
          pickMode={pickMode}
          onFacePicked={onFacePicked}
          onCancelPick={() => dispatch({ type: 'pick/set', mode: 'none' })}
          faces={project.faces}
          onFaceBCChange={act.setFace}
          sensors={project.sensors}
          concreteBox={concreteBox}
          stages={state.previewStages}
          stageMode={project.stages.mode}
          minCrackIndex={project.criteria.minCrackIndex}
        />
      </main>
      <aside className="panel panel-right">
        <ResultsPanel />
      </aside>
    </div>
  );
}

export default function App() {
  return (
    <StoreProvider>
      <div className="app">
        <TopBar />
        <Main />
      </div>
    </StoreProvider>
  );
}
