import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

let mainWindow: BrowserWindow | null = null;

/** Prueba de humo (CONCRETEMASS_SMOKE=1): imprime READY, errores de consola, prueba la importación IFC y sale. */
function runSmoke(win: BrowserWindow): void {
  let errors = 0;
  win.webContents.on('console-message', (e) => {
    const d = e as unknown as { level?: string | number; message?: string };
    if ((d.level === 'error' || d.level === 3) && !/ResizeObserver loop/.test(d.message ?? '')) {
      errors++;
      console.log('RENDERER_ERROR', d.message);
    }
  });
  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.log('LOAD_FAIL', code, desc);
    app.exit(2);
  });
  win.webContents.on('did-finish-load', async () => {
    console.log('READY');
    try {
      const n = await win.webContents.executeJavaScript(`new Promise((res) => {
        const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('Cargar ejemplo IFC'));
        if (!b) return res(-1);
        b.click();
        let t = 0;
        const id = setInterval(() => {
          const n = document.querySelectorAll('.bodies li:not(.hint)').length;
          const err = document.querySelector('.msg-error');
          if (err) { clearInterval(id); res('ERR:' + err.textContent); }
          else if (n >= 2 || ++t > 100) { clearInterval(id); res(n); }
        }, 200);
      })`);
      console.log('IFC_BODIES', n);
      // Mismo camino que el IPC report:pdf con un HTML > 2.5 MB (las URL data: fallan con ERR_INVALID_URL por encima de ~2 MB).
      const big = `<!doctype html><html><head><meta charset="utf-8"><style>/*${'x'.repeat(2_600_000)}*/</style></head><body><h1>Prueba de humo</h1><p>Reporte grande.</p></body></html>`;
      const pdf = await renderPdf(big, 'Prueba de humo');
      console.log('PDF_BYTES', pdf.length);
    } catch (err) {
      console.log('SMOKE_FAIL', String(err));
      errors++;
    }
    console.log('ERRORS', errors);
    app.exit(errors ? 1 : 0);
  });
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 1000,
    title: 'CONCRETEMASS',
    icon: path.join(__dirname, '..', 'dist', 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) void mainWindow.loadURL(devUrl);
  else void mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  if (process.env.CONCRETEMASS_SMOKE === '1') runSmoke(mainWindow);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/**
 * Renderiza el HTML del reporte a PDF. El HTML (con fuentes KaTeX en data URI) supera los 2 MB, límite de las URL data:,
 * por lo que se escribe a un archivo temporal y se carga con loadFile; se borra siempre al terminar.
 * Pie de página: nombre del proyecto y "Página X de Y".
 */
async function renderPdf(html: string, title: string): Promise<Buffer> {
  const tmp = path.join(app.getPath('temp'), `concretemass-reporte-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
  await writeFile(tmp, html, 'utf8');
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  try {
    await win.loadFile(tmp);
    const esc = title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return await win.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `<div style="font-size:8px;color:#52606d;width:100%;padding:0 14mm;display:flex;justify-content:space-between;font-family:sans-serif"><span>${esc}</span><span>Página <span class="pageNumber"></span> de <span class="totalPages"></span></span></div>`,
      margins: { top: 0.5, bottom: 0.7, left: 0.5, right: 0.5 },
    });
  } finally {
    win.destroy();
    await unlink(tmp).catch(() => undefined);
  }
}

ipcMain.handle(
  'report:pdf',
  async (_e, args: { html: string; defaultName: string }): Promise<string | null> => {
    const pdf = await renderPdf(args.html, args.defaultName.replace(/\.pdf$/i, ''));
    const opts = {
      defaultPath: args.defaultName,
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    };
    const res = mainWindow ? await dialog.showSaveDialog(mainWindow, opts) : await dialog.showSaveDialog(opts);
    if (res.canceled || !res.filePath) return null;
    await writeFile(res.filePath, pdf);
    return res.filePath;
  },
);

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
