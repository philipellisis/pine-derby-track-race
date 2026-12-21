/**
 * Saves the event data as JSON in the user's app-data folder (main process).
 *
 *   %APPDATA%\Awana Grand Prix\race-data.json          current data, rewritten after every change
 *   %APPDATA%\Awana Grand Prix\race-data.previous.json the data as it was when the app last started
 *
 * Writes go to a temp file first and are then renamed over the real file, so a crash or power
 * cut in the middle of a race cannot leave a half-written file behind.
 */
import { app, BrowserWindow, dialog, shell } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

function dataDir(): string {
  return app.getPath('userData');
}

export function dataFile(): string {
  return path.join(dataDir(), 'race-data.json');
}

let backedUpThisSession = false;

export async function loadData(): Promise<string | null> {
  try {
    const text = await fs.promises.readFile(dataFile(), 'utf8');
    if (!backedUpThisSession) {
      backedUpThisSession = true;
      await fs.promises.writeFile(path.join(dataDir(), 'race-data.previous.json'), text, 'utf8');
    }
    return text;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw e;
  }
}

let writeChain: Promise<void> = Promise.resolve();

/** Windows refuses a rename while antivirus or the search indexer has the file open for a moment. */
const RETRYABLE = new Set(['EPERM', 'EACCES', 'EBUSY']);

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.promises.rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (!RETRYABLE.has(code) || attempt >= 8) {
        throw e;
      }
      await new Promise(r => setTimeout(r, 40 * (attempt + 1)));
    }
  }
}

export function saveData(json: string): Promise<void> {
  // Serialize writes so an older save can never land after a newer one.
  writeChain = writeChain
    .catch(() => undefined)
    .then(async () => {
      await fs.promises.mkdir(dataDir(), { recursive: true });
      const tmp = `${dataFile()}.tmp`;
      await fs.promises.writeFile(tmp, json, 'utf8');
      try {
        await renameWithRetry(tmp, dataFile());
      } catch (e) {
        // Still locked after ~1.5 s: write the file in place rather than lose the save.
        console.error('Atomic save failed, writing directly:', e);
        await fs.promises.writeFile(dataFile(), json, 'utf8');
      }
    });
  return writeChain;
}

export interface FileFilter {
  name: string;
  extensions: string[];
}

export async function exportFile(
  win: BrowserWindow | null,
  defaultName: string,
  content: string,
  filters: FileFilter[],
): Promise<{ saved: boolean; path?: string }> {
  const options = { defaultPath: path.join(app.getPath('documents'), defaultName), filters };
  const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
  if (result.canceled || !result.filePath) {
    return { saved: false };
  }
  await fs.promises.writeFile(result.filePath, content, 'utf8');
  return { saved: true, path: result.filePath };
}

export async function importFile(win: BrowserWindow | null, filters: FileFilter[]): Promise<{ content: string; path: string } | null> {
  const options = { properties: ['openFile' as const], filters };
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  const filePath = result.filePaths[0];
  return { content: await fs.promises.readFile(filePath, 'utf8'), path: filePath };
}

export async function openDataFolder(): Promise<void> {
  await shell.openPath(dataDir());
}
