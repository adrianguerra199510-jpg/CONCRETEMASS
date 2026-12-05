import { createContext, useContext } from 'react';

/** Estado de disposición del panel derecho (maximizado / desacoplado en ventana flotante). */
export interface PanelLayoutState {
  maximized: boolean;
  detached: boolean;
  toggleMaximize: () => void;
  toggleDetach: () => void;
}

export const PanelLayoutContext = createContext<PanelLayoutState>({ maximized: false, detached: false, toggleMaximize: () => {}, toggleDetach: () => {} });
export const usePanelLayout = () => useContext(PanelLayoutContext);
