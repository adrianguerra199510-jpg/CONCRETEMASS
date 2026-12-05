import { AnalysisPanel } from './AnalysisPanel';
import { CoolingPanel, usePipePreview } from './CoolingPanel';
import { EnvironmentPanel } from './EnvironmentPanel';
import { GeometryPanel } from './GeometryPanel';
import { MixPanel } from './MixPanel';
import { SensorsPanel } from './SensorsPanel';

export function LeftPanel() {
  usePipePreview();
  return (
    <div>
      <h2>Datos de entrada</h2>
      <GeometryPanel />
      <MixPanel />
      <EnvironmentPanel />
      <CoolingPanel />
      <AnalysisPanel />
      <SensorsPanel />
    </div>
  );
}
