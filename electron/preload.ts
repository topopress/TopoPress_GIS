import { contextBridge, ipcRenderer } from 'electron';

export interface TopoPressDesktopAPI {
  getEnv: () => Promise<{
    platform: string;
    isPortable: boolean;
    userDataPath: string;
    cachePath: string;
  }>;
  selectDirectory: () => Promise<string | null>;
  saveFile: (defaultPath: string, contentBase64: string) => Promise<{ saved: boolean; filePath?: string }>;
}

contextBridge.exposeInMainWorld('topoPressDesktop', {
  getEnv: () => ipcRenderer.invoke('topopress:get-env'),
  selectDirectory: () => ipcRenderer.invoke('topopress:select-directory'),
  saveFile: (defaultPath: string, contentBase64: string) =>
    ipcRenderer.invoke('topopress:save-file', { defaultPath, contentBase64 }),
} satisfies TopoPressDesktopAPI);
