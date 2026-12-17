import { Injectable, NgZone, computed, effect, inject, signal } from '@angular/core';
import { ElectronService, PortInfo, SerialStatus } from './electron/electron.service';
import { RaceStore } from './race-store.service';
import { DIVISION_IDS, DivisionId, LaneResult, laneLetter } from '../race/models';
import { currentHeat } from '../race/engine';
import { TimerResult, isResultLine, parseTimerLine, placesForHeat } from '../race/timer-parser';

export const SIMULATOR_PORT = 'SIMULATOR';

export interface TimerLogEntry {
  at: number;
  kind: 'in' | 'out' | 'info' | 'error';
  text: string;
}

/** A timer result waiting for the operator to accept it. */
export interface PendingTimerResult {
  division: DivisionId;
  heatId: string;
  parsed: TimerResult;
  lanes: LaneResult[];
  receivedAt: number;
}

const MAX_LOG = 300;
const COMMAND_GAP_MS = 150;

/**
 * Talks to the Micro Wizard timer through the main process, and feeds its results into the
 * heat that is currently up in the division that uses the timer (T&T by default).
 */
@Injectable({ providedIn: 'root' })
export class TimerService {
  private readonly electron = inject(ElectronService);
  private readonly store = inject(RaceStore);
  private readonly zone = inject(NgZone);

  readonly available = this.electron.isElectron;
  readonly ports = signal<PortInfo[]>([]);
  readonly status = signal<SerialStatus>({ open: false, path: null });
  readonly simulating = signal(false);
  readonly connected = computed(() => this.status().open || this.simulating());
  readonly portLabel = computed(() => (this.simulating() ? 'Simulator' : (this.status().path ?? '')));
  readonly log = signal<TimerLogEntry[]>([]);
  readonly pending = signal<PendingTimerResult | null>(null);
  readonly lastResultAt = signal<number | null>(null);
  readonly busy = signal(false);

  /** Lanes the simulator treats as masked (mirrors the M commands it was sent). */
  private simMasked = new Set<number>();
  private lastPreparedKey = '';
  private commandQueue: Promise<void> = Promise.resolve();

  constructor() {
    const api = this.electron.api;
    if (api) {
      api.serial.onLine(line => this.zone.run(() => this.handleLine(line)));
      api.serial.onStatus(status => this.zone.run(() => this.onStatus(status)));
      void api.serial.status().then(s => this.zone.run(() => this.status.set(s)));
    }

    // Before each heat, tell the timer which lanes are empty so it does not wait for them.
    effect(() => {
      const division = this.timerDivision();
      const connected = this.connected();
      const maskEmpty = this.store.event().timer.maskEmptyLanes;
      if (!division || !connected) {
        this.lastPreparedKey = '';
        return;
      }
      const d = this.store.event().divisions[division];
      const heat = currentHeat(d)?.heat;
      if (!heat) {
        return;
      }
      const key = `${heat.id}|${heat.lanes.map(x => (x ? 1 : 0)).join('')}|${maskEmpty}`;
      if (key !== this.lastPreparedKey) {
        this.lastPreparedKey = key;
        if (maskEmpty) {
          void this.prepareLanes(heat.lanes.map(x => x !== null));
        }
      }
    });
  }

  /** The division whose results come from the timer. */
  timerDivision(): DivisionId | null {
    const ev = this.store.event();
    return DIVISION_IDS.find(id => ev.divisions[id].settings.useTimer) ?? null;
  }

  private onStatus(status: SerialStatus): void {
    const was = this.status();
    this.status.set(status);
    if (status.error) {
      this.addLog('error', status.error);
    } else if (status.open && !was.open) {
      this.addLog('info', `Connected to ${status.path}`);
    } else if (!status.open && was.open) {
      this.addLog('info', 'Disconnected');
    }
  }

  addLog(kind: TimerLogEntry['kind'], text: string): void {
    this.log.update(entries => [...entries.slice(-(MAX_LOG - 1)), { at: Date.now(), kind, text }]);
  }

  clearLog(): void {
    this.log.set([]);
  }

  async refreshPorts(): Promise<void> {
    if (!this.electron.api) {
      return;
    }
    try {
      this.ports.set(await this.electron.api.serial.list());
    } catch (e) {
      this.addLog('error', `Could not list serial ports: ${String(e)}`);
    }
  }

  async connect(path: string): Promise<boolean> {
    this.busy.set(true);
    try {
      await this.disconnect();
      if (path === SIMULATOR_PORT) {
        this.simulating.set(true);
        this.simMasked.clear();
        this.addLog('info', 'Simulator connected. Use "Simulate race" on the race screen.');
        this.store.updateTimerSettings({ lastPort: path });
        return true;
      }
      if (!this.electron.api) {
        this.addLog('error', 'The serial port is only available in the desktop app.');
        return false;
      }
      const baud = this.store.event().timer.baudRate;
      const status = await this.electron.api.serial.open(path, baud);
      this.status.set(status);
      if (!status.open) {
        this.addLog('error', `Could not open ${path}: ${status.error ?? 'unknown error'}`);
        return false;
      }
      this.store.updateTimerSettings({ lastPort: path });
      this.lastPreparedKey = '';
      // Ask for the version so the log shows the timer is really there.
      await this.send('RV');
      return true;
    } finally {
      this.busy.set(false);
    }
  }

  async disconnect(): Promise<void> {
    if (this.simulating()) {
      this.simulating.set(false);
      this.addLog('info', 'Simulator disconnected');
    }
    if (this.status().open && this.electron.api) {
      this.status.set(await this.electron.api.serial.close());
    }
    this.lastPreparedKey = '';
  }

  /** Send one command (line ending added). Commands are queued with a short gap between them. */
  send(command: string): Promise<void> {
    const run = async (): Promise<void> => {
      const text = command.trim().toUpperCase();
      if (!text) {
        return;
      }
      this.addLog('out', text);
      if (this.simulating()) {
        this.simulatorCommand(text);
      } else if (this.electron.api && this.status().open) {
        const result = await this.electron.api.serial.write(text + this.lineEnding());
        if (!result.ok) {
          this.addLog('error', result.error ?? 'Write failed');
        }
      } else {
        this.addLog('error', 'Not connected to the timer.');
      }
      await new Promise(r => setTimeout(r, COMMAND_GAP_MS));
    };
    this.commandQueue = this.commandQueue.then(run, run);
    return this.commandQueue;
  }

  private lineEnding(): string {
    switch (this.store.event().timer.lineEnding) {
      case 'CRLF':
        return '\r\n';
      case 'LF':
        return '\n';
      case 'NONE':
        return '';
      default:
        return '\r';
    }
  }

  /** Unmask all lanes, then mask the empty ones. */
  async prepareLanes(occupied: boolean[]): Promise<void> {
    await this.send('MG');
    for (let i = 0; i < occupied.length; i++) {
      if (!occupied[i]) {
        await this.send(`M${laneLetter(i)}`);
      }
    }
  }

  /** Make the timer report now (a car crashed or did not finish). */
  forceResults(): Promise<void> {
    return this.send('RA');
  }

  // ------------------------------------------------------------------ incoming data

  handleLine(line: string): void {
    this.addLog('in', line);
    if (!isResultLine(line)) {
      return;
    }
    const division = this.timerDivision();
    if (!division) {
      this.addLog('info', 'Result received, but no division is set to use the timer.');
      return;
    }
    const d = this.store.event().divisions[division];
    const current = currentHeat(d);
    if (!current) {
      this.addLog('info', 'Result received, but there is no heat waiting to be run.');
      return;
    }
    const parsed = parseTimerLine(line, d.settings.lanes);
    if (!parsed) {
      return;
    }
    const occupied = current.heat.lanes.map(x => x !== null);
    const places = placesForHeat(parsed, occupied);
    const lanes: LaneResult[] = current.heat.lanes.map((racerId, i) => {
      if (!racerId) {
        return { place: null };
      }
      const place = places[i];
      return place === null ? { place: null, dnf: true, time: null } : { place, time: parsed.times[i] };
    });
    this.lastResultAt.set(Date.now());
    if (this.store.event().timer.autoAccept) {
      this.store.recordResult(division, current.heat.id, lanes, 'timer');
      this.pending.set(null);
      this.addLog('info', 'Result saved automatically.');
    } else {
      this.pending.set({ division, heatId: current.heat.id, parsed, lanes, receivedAt: Date.now() });
    }
  }

  acceptPending(): void {
    const p = this.pending();
    if (!p) {
      return;
    }
    this.store.recordResult(p.division, p.heatId, p.lanes, 'timer');
    this.pending.set(null);
  }

  discardPending(): void {
    this.pending.set(null);
  }

  // ------------------------------------------------------------------ simulator

  private simulatorCommand(cmd: string): void {
    const reply = (text: string): void => {
      setTimeout(() => this.zone.run(() => this.handleLine(text)), 80);
    };
    if (cmd === 'MG') {
      this.simMasked.clear();
    } else if (/^M[A-H]$/.test(cmd)) {
      this.simMasked.add(cmd.charCodeAt(1) - 65);
    } else if (cmd === 'RV') {
      reply('Simulated Micro Wizard K1 timer (no hardware)');
    } else if (cmd === 'RG') {
      reply('1');
    } else if (cmd === 'RA' || cmd === 'RX') {
      this.simulateRace(0);
    } else if (cmd === 'RM') {
      const lanes = 4;
      const mask = Array.from({ length: 6 }, (_, i) => (this.simMasked.has(i) ? 1 : 0)).join('');
      reply(`${lanes} ${mask} 0 0 1`);
    }
  }

  /** Pretend the gate dropped: send back times for the lanes that are not masked. */
  simulateRace(delayMs = 1500): void {
    const division = this.timerDivision();
    const lanes = division ? this.store.event().divisions[division].settings.lanes : 4;
    setTimeout(() => {
      this.zone.run(() => {
        const times = Array.from({ length: lanes }, (_, i) =>
          this.simMasked.has(i) ? null : Math.round((2.9 + Math.random() * 0.6) * 10000) / 10000,
        );
        const order = times
          .map((t, i) => ({ t, i }))
          .filter((x): x is { t: number; i: number } => x.t !== null)
          .sort((a, b) => a.t - b.t);
        const marks = '!"#$%&';
        const placeOf = new Map(order.map((x, k) => [x.i, k]));
        const parts = times.map((t, i) => (t === null ? `${laneLetter(i)}=0.0000` : `${laneLetter(i)}=${t.toFixed(4)}${marks[placeOf.get(i) ?? 0]}`));
        this.handleLine(parts.join(' '));
      });
    }, delayMs);
  }
}
