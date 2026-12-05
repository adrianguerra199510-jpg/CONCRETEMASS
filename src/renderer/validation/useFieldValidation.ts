import { useMemo } from 'react';
import { defaultFieldValidation } from '../defaults';
import { useStore } from '../store';
import { computeValidation } from './fieldValidation';

/** Ajustes de validación en campo del proyecto, el resultado del escenario elegido y la tabla calculada. */
export function useFieldValidation() {
  const { state, dispatch } = useStore();
  const project = state.project;
  const fv = project.fieldValidation ?? defaultFieldValidation(project.cooling.enabled);
  const result = state.results[fv.scenario];
  const val = useMemo(() => computeValidation(project, result, fv), [project, result, fv]);
  return { project, fv, result, val, dispatch };
}
