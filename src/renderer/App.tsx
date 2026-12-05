import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FaceId } from '../shared/types';
import { createDefaultProject } from './defaults';
import { LeftPanel } from './panels/LeftPanel';
import { ResultsPanel } from './panels/ResultsPanel';
import { StoreProvider, openProjectFile, saveProjectFile, useProjectActions, useStore } from './store';
import { concreteBBox } from './sensorUi';
import { SectionIcon } from './icons/SectionIcon';
import logoMark from './icons/logo-mark.svg';
import { ViewerPanel } from './viewer/ViewerPanel';
import { FloatingWindow, openFloatingCount } from './ui/FloatingWindow';
import { Splitter, usePersistedNumber, useViewportWidth } from './ui/Splitter';
import { PanelLayoutContext } from './ui/PanelLayout';
import { clampPanelWidth } from './ui/layoutMath';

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
  const vw = useViewportWidth();
  const [leftRaw, setLeftRaw, resetLeft] = usePersistedNumber('cm.panelLeftWidth', 360);
  const [rightRaw, setRightRaw, resetRight] = usePersistedNumber('cm.panelRightWidth', 440);
  const [maximized, setMaximized] = useState(false);
  const [detached, setDetached] = useState(false);
  const leftW = clampPanelWidth(leftRaw, vw, detached ? 0 : rightRaw);
  const rightW = clampPanelWidth(rightRaw, vw, leftW);
  const toggleMaximize = useCallback(() => setMaximized((m) => !m), []);
  const toggleDetach = useCallback(() => { setDetached((d) => !d); setMaximized(false); }, []);
  const layout = useMemo(() => ({ maximized, detached, toggleMaximize, toggleDetach }), [maximized, detached, toggleMaximize, toggleDetach]);
  // Esc restaura el panel maximizado (si hay ventanas flotantes abiertas, Esc cierra primero la superior).
  useEffect(() => {
    if (!maximized) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && openFloatingCount() === 0) setMaximized(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [maximized]);
  return (
    <PanelLayoutContext.Provider value={layout}>
    <div className={maximized ? 'body maximized' : 'body'}>
      <aside className="panel panel-left" style={{ width: leftW }}>
        <LeftPanel />
      </aside>
      <Splitter side="left" width={leftW} otherWidth={detached ? 0 : rightW} onChange={setLeftRaw} onReset={resetLeft} />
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
      {!detached && <Splitter side="right" width={rightW} otherWidth={leftW} onChange={setRightRaw} onReset={resetRight} />}
      {!detached && (
        <aside className="panel panel-right" style={maximized ? undefined : { width: rightW }}>
          <ResultsPanel />
        </aside>
      )}
      {detached && (
        <FloatingWindow title="Resultados" onClose={toggleDetach} initialFraction={0.6}>
          <div className="panel float-panel">
            <ResultsPanel />
          </div>
        </FloatingWindow>
      )}
    </div>
    </PanelLayoutContext.Provider>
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
