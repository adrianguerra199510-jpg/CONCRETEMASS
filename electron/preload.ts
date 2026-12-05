import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('concretemass', {
  isElectron: true,
  exportPdf: (html: string, defaultName: string): Promise<string | null> =>
    ipcRenderer.invoke('report:pdf', { html, defaultName }),
});
