/**
 * Serial port connection to the Micro Wizard track timer (main process).
 *
 * The K1 talks at 9600 baud, 8 data bits, no parity, 1 stop bit, no flow control (the FUNterm
 * defaults in the manual). Incoming bytes are split into lines and each complete line is sent to
 * the renderer on the 'serial:line' channel, the same pattern as the PinOne Config Tool.
 */
import { SerialPort } from 'serialport';
import { webContents } from 'electron';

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

/** Flush a partial line if nothing else arrives for this long (replies without a line ending). */
const IDLE_FLUSH_MS = 750;

let port: SerialPort | null = null;
let buffer = '';
let flushTimer: NodeJS.Timeout | null = null;
let lastStatus: SerialStatus = { open: false, path: null };

function broadcast(channel: string, payload: unknown): void {
  for (const contents of webContents.getAllWebContents()) {
    contents.send(channel, payload);
  }
}

function setStatus(status: SerialStatus): void {
  lastStatus = status;
  broadcast('serial:status', status);
}

function emitLine(line: string): void {
  const trimmed = line.trim();
  if (trimmed.length > 0) {
    broadcast('serial:line', trimmed);
  }
}

function onData(data: Buffer): void {
  // latin1 keeps every byte as one character, so the place marks (! " # $ ...) come through intact.
  buffer += data.toString('latin1');
  const parts = buffer.split(/[\r\n]+/);
  buffer = parts.pop() ?? '';
  for (const line of parts) {
    emitLine(line);
  }
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (buffer.length > 0) {
    flushTimer = setTimeout(() => {
      emitLine(buffer);
      buffer = '';
      flushTimer = null;
    }, IDLE_FLUSH_MS);
  }
}

export async function listPorts(): Promise<PortInfo[]> {
  const ports = await SerialPort.list();
  return ports.map(p => ({
    path: p.path,
    manufacturer: p.manufacturer,
    friendlyName: (p as { friendlyName?: string }).friendlyName,
    vendorId: p.vendorId,
    productId: p.productId,
    serialNumber: p.serialNumber,
  }));
}

export async function openPort(path: string, baudRate: number): Promise<SerialStatus> {
  await closePort();
  buffer = '';
  return new Promise<SerialStatus>(resolve => {
    const sp = new SerialPort({ path, baudRate, dataBits: 8, parity: 'none', stopBits: 1, rtscts: false, autoOpen: false });
    sp.open(err => {
      if (err) {
        const status = { open: false, path: null, error: err.message };
        setStatus(status);
        resolve(status);
        return;
      }
      port = sp;
      sp.on('data', onData);
      sp.on('error', e => setStatus({ open: sp.isOpen, path, error: e.message }));
      sp.on('close', () => {
        if (port === sp) {
          port = null;
          setStatus({ open: false, path: null, error: 'The timer port was closed (unplugged?).' });
        }
      });
      const status = { open: true, path };
      setStatus(status);
      resolve(status);
    });
  });
}

export async function closePort(): Promise<SerialStatus> {
  const sp = port;
  port = null;
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (sp && sp.isOpen) {
    await new Promise<void>(resolve => sp.close(() => resolve()));
  }
  const status = { open: false, path: null };
  setStatus(status);
  return status;
}

export async function writePort(text: string): Promise<{ ok: boolean; error?: string }> {
  const sp = port;
  if (!sp || !sp.isOpen) {
    return { ok: false, error: 'The timer is not connected.' };
  }
  return new Promise(resolve => {
    sp.write(Buffer.from(text, 'latin1'), err => {
      if (err) {
        resolve({ ok: false, error: err.message });
        return;
      }
      sp.drain(() => resolve({ ok: true }));
    });
  });
}

export function portStatus(): SerialStatus {
  return lastStatus;
}
