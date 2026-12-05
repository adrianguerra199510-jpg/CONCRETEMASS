import { AnalysisPanel } from './AnalysisPanel';
import { CoolingPanel, usePipePreview } from './CoolingPanel';
import { EnvironmentPanel } from './EnvironmentPanel';
import { GeometryPanel } from './GeometryPanel';
import { MixPanel } from './MixPanel';
import { OptimizerPanel } from './OptimizerPanel';
import { StressPanel } from './StressPanel';
import { FieldValidationPanel } from './FieldValidationPanel';
import { SensorsPanel } from './SensorsPanel';
import { StagesPanel } from './StagesPanel';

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
      <StagesPanel />
      <OptimizerPanel />
      <StressPanel />
      <FieldValidationPanel />
    </div>
  );
}
