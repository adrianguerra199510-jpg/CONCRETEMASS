import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

let mainWindow: BrowserWindow | null = null;

/** Prueba de humo (CONCRETEMASS_SMOKE=1): imprime READY, errores de consola, prueba la importación IFC y sale. */
function runSmoke(win: BrowserWindow): void {
  let errors = 0;
  win.webContents.on('console-message', (e) => {
    const d = e as unknown as { level?: string | number; message?: string };
    if (d.level === 'error' || d.level === 3) {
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
      const pdf = await win.webContents.printToPDF({ pageSize: 'A4' });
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

ipcMain.handle(
  'report:pdf',
  async (_e, args: { html: string; defaultName: string }): Promise<string | null> => {
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
    try {
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(args.html));
      const pdf = await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
      const opts = {
        defaultPath: args.defaultName,
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      };
      const res = mainWindow
        ? await dialog.showSaveDialog(mainWindow, opts)
        : await dialog.showSaveDialog(opts);
      if (res.canceled || !res.filePath) return null;
      await writeFile(res.filePath, pdf);
      return res.filePath;
    } finally {
      win.destroy();
    }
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
