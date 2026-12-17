import { app, BrowserWindow, ipcMain, screen } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { pathToFileURL } from 'url';
import { closePort, listPorts, openPort, portStatus, writePort } from './serial';
import { dataFile, exportFile, FileFilter, importFile, loadData, openDataFolder, saveData } from './store';

let win: BrowserWindow | null = null;
const args = process.argv.slice(1),
  serve = args.some(val => val === '--serve');

// Lets tests (or a second copy of the app) use their own data folder.
if (process.env['GRAND_PRIX_DATA_DIR']) {
  app.setPath('userData', process.env['GRAND_PRIX_DATA_DIR']);
}

function createWindow(): BrowserWindow {
  const size = screen.getPrimaryDisplay().workAreaSize;

  win = new BrowserWindow({
    x: 0,
    y: 0,
    width: size.width,
    height: size.height,
    minWidth: 1024,
    minHeight: 700,
    title: 'Awana Grand Prix',
    autoHideMenuBar: true,
    backgroundColor: '#f4f6fb',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      allowRunningInsecureContent: serve,
      webSecurity: !serve,
    },
  });

  if (serve) {
    import('electron-debug').then(debug => {
      debug.default({ isEnabled: true, showDevTools: true });
    });

    import('electron-reloader').then(reloader => {
      // watchRenderer: false, Angular dev server handles HMR for the renderer.
      reloader.default({ url: pathToFileURL(__filename).href } as ImportMeta, { watchRenderer: false });
    });
    win.loadURL('http://localhost:4200');
  } else {
    // Path when running electron executable
    let pathIndex = './browser/index.html';

    if (fs.existsSync(path.join(__dirname, '../dist/browser/index.html'))) {
      // Path when running electron in local folder
      pathIndex = '../dist/browser/index.html';
    }

    const fullPath = path.join(__dirname, pathIndex);
    const url = `file://${path.resolve(fullPath).replace(/\\/g, '/')}`;
    win.loadURL(url);
  }

  win.on('closed', () => {
    win = null;
  });

  return win;
}

function registerIpc(): void {
  ipcMain.handle('app:get-version', () => app.getVersion());

  // Track timer (serial port)
  ipcMain.handle('serial:list', () => listPorts());
  ipcMain.handle('serial:open', (_e, portPath: string, baudRate: number) => openPort(portPath, baudRate));
  ipcMain.handle('serial:close', () => closePort());
  ipcMain.handle('serial:write', (_e, text: string) => writePort(text));
  ipcMain.handle('serial:status', () => portStatus());

  // Event data
  ipcMain.handle('store:load', () => loadData());
  ipcMain.handle('store:save', (_e, json: string) => saveData(json));
  ipcMain.handle('store:location', () => dataFile());
  ipcMain.handle('store:open-folder', () => openDataFolder());
  ipcMain.handle('store:export', (_e, defaultName: string, content: string, filters: FileFilter[]) =>
    exportFile(win, defaultName, content, filters),
  );
  ipcMain.handle('store:import', (_e, filters: FileFilter[]) => importFile(win, filters));
}

try {
  registerIpc();

  // Added 400 ms to fix the black background issue while using transparent window.
  // More details at https://github.com/electron/electron/issues/15947
  app.on('ready', () => setTimeout(createWindow, 400));

  // Close the timer port before quitting so the COM port is released.
  let cleanedUp = false;
  app.on('before-quit', event => {
    if (cleanedUp) {
      return;
    }
    event.preventDefault();
    void closePort()
      .catch(err => console.error('Error closing the timer port:', err))
      .finally(() => {
        cleanedUp = true;
        app.quit();
      });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    if (win === null) {
      createWindow();
    }
  });
} catch (e) {
  console.error('Error during app initialization', e);
}
