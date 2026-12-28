/**
 * TopoPress GIS — Electron Main Process (Cross-Platform Desktop Shell)
 * Supports portable user-space mode (no admin privileges required on Windows).
 */
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import fs from 'fs';
import path from 'path';

const isDev = Boolean(process.env.VITE_DEV_SERVER_URL);

// Portable mode: store cache & user config beside the executable when PORTABLE_EXECUTABLE_DIR is set
if (process.env.PORTABLE_EXECUTABLE_DIR) {
  const portableDataDir = path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'TopoPressData');
  fs.mkdirSync(portableDataDir, { recursive: true });
  app.setPath('userData', portableDataDir);
}

let mainWindow: BrowserWindow | null = null;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1520,
    height: 940,
    minWidth: 1080,
    minHeight: 700,
    title: 'TopoPress GIS',
    backgroundColor: '#0c1015',
    autoHideMenuBar: true, // TopoPress renders its own customizable GIS menu bar
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Native desktop IPC handlers (file import/export & local tile cache inspection)
ipcMain.handle('topopress:get-env', () => ({
  platform: process.platform,
  isPortable: Boolean(process.env.PORTABLE_EXECUTABLE_DIR),
  userDataPath: app.getPath('userData'),
  cachePath: path.join(app.getPath('userData'), 'tile-cache'),
}));

ipcMain.handle('topopress:select-directory', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    title: 'Select TopoPress Cache Directory',
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('topopress:save-file', async (_evt, payload: { defaultPath: string; contentBase64: string }) => {
  if (!mainWindow) return { saved: false };
  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: payload.defaultPath,
  });
  if (result.canceled || !result.filePath) return { saved: false };
  fs.writeFileSync(result.filePath, Buffer.from(payload.contentBase64, 'base64'));
  return { saved: true, filePath: result.filePath };
});

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
