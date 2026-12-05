interface Window {
  concretemass?: {
    isElectron: boolean;
    exportPdf(html: string, defaultName: string): Promise<string | null>;
  };
}
