import { Injectable } from '@angular/core';

export interface PortInfo {
  path: string;
  manufacturer?: string;
  friendlyName?: string;
  vendorId?: string;
  productId?: string;
  serialNumber?: string;
}

export interface SerialStatus {
  open: boolean;
  path: string | null;
  error?: string;
}

export interface FileFilter {
  name: string;
  extensions: string[];
}

/** What app/preload.ts exposes as window.electronAPI. */
export interface ElectronApi {
  isElectron: true;
  appVersion(): Promise<string>;
  serial: {
    list(): Promise<PortInfo[]>;
    open(path: string, baudRate: number): Promise<SerialStatus>;
    close(): Promise<SerialStatus>;
    write(text: string): Promise<{ ok: boolean; error?: string }>;
    status(): Promise<SerialStatus>;
    onLine(callback: (line: string) => void): () => void;
    onStatus(callback: (status: SerialStatus) => void): () => void;
  };
  store: {
    load(): Promise<string | null>;
    save(json: string): Promise<void>;
    location(): Promise<string>;
    openFolder(): Promise<void>;
    exportFile(defaultName: string, content: string, filters: FileFilter[]): Promise<{ saved: boolean; path?: string }>;
    importFile(filters: FileFilter[]): Promise<{ content: string; path: string } | null>;
  };
}

declare global {
  interface Window {
    electronAPI?: ElectronApi;
  }
}

const BROWSER_STORAGE_KEY = 'awana-grand-prix-data';

/**
 * Access to the Electron main process. When the app runs in a plain browser (ng serve without
 * Electron) the data is kept in localStorage and there is no serial port.
 */
@Injectable({ providedIn: 'root' })
export class ElectronService {
  readonly api: ElectronApi | undefined = typeof window !== 'undefined' ? window.electronAPI : undefined;

  get isElectron(): boolean {
    return !!this.api?.isElectron;
  }

  async loadData(): Promise<string | null> {
    if (this.api) {
      return this.api.store.load();
    }
    return localStorage.getItem(BROWSER_STORAGE_KEY);
  }

  async saveData(json: string): Promise<void> {
    if (this.api) {
      await this.api.store.save(json);
      return;
    }
    localStorage.setItem(BROWSER_STORAGE_KEY, json);
  }

  async exportFile(defaultName: string, content: string, filters: FileFilter[]): Promise<{ saved: boolean; path?: string }> {
    if (this.api) {
      return this.api.store.exportFile(defaultName, content, filters);
    }
    // Browser: download it.
    const blob = new Blob([content], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = defaultName;
    a.click();
    URL.revokeObjectURL(a.href);
    return { saved: true, path: defaultName };
  }

  async importFile(filters: FileFilter[]): Promise<{ content: string; path: string } | null> {
    if (this.api) {
      return this.api.store.importFile(filters);
    }
    return new Promise(resolve => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = filters.flatMap(f => f.extensions.map(e => `.${e}`)).join(',');
      input.onchange = () => {
        const file = input.files?.[0];
        if (!file) {
          resolve(null);
          return;
        }
        void file.text().then(content => resolve({ content, path: file.name }));
      };
      input.click();
    });
  }
}
