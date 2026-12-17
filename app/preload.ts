/**
 * Preload script: the only bridge between the Angular renderer and the main process.
 * The renderer runs with contextIsolation on and no Node access; everything it can do
 * is listed here and exposed as window.electronAPI.
 */
import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron';

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  appVersion: () => ipcRenderer.invoke('app:get-version'),
  serial: {
    list: () => ipcRenderer.invoke('serial:list'),
    open: (path: string, baudRate: number) => ipcRenderer.invoke('serial:open', path, baudRate),
    close: () => ipcRenderer.invoke('serial:close'),
    write: (text: string) => ipcRenderer.invoke('serial:write', text),
    status: () => ipcRenderer.invoke('serial:status'),
    onLine: (callback: (line: string) => void) => subscribe('serial:line', callback),
    onStatus: (callback: (status: unknown) => void) => subscribe('serial:status', callback),
  },
  store: {
    load: () => ipcRenderer.invoke('store:load'),
    save: (json: string) => ipcRenderer.invoke('store:save', json),
    location: () => ipcRenderer.invoke('store:location'),
    openFolder: () => ipcRenderer.invoke('store:open-folder'),
    exportFile: (defaultName: string, content: string, filters: unknown) =>
      ipcRenderer.invoke('store:export', defaultName, content, filters),
    importFile: (filters: unknown) => ipcRenderer.invoke('store:import', filters),
  },
});
