import { Injectable, NgZone, computed, effect, inject, signal } from '@angular/core';
import { ElectronService, PortInfo, SerialStatus } from './electron/electron.service';
import { RaceStore } from './race-store.service';
import { DIVISION_IDS, DivisionId, LaneResult, laneLetter } from '../race/models';
import { currentHeat } from '../race/engine';
import { TimerResult, isResultLine, parseTimerLine, placesForHeat } from '../race/timer-parser';
import {
  GatePhase,
  GateReading,
  INITIAL_GATE,
  gatePhase,
  isEcho,
  isGateClosedSignal,
  isUnsupportedReply,
  onGateReading,
  onResultLine,
  parseGateReply,
} from '../race/gate';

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

/** How often the gate loop runs, and how often it asks the timer for the start switch (RG). */
const TICK_MS = 100;
const GATE_POLL_MS = 500;
/** An RG with no reply after this long counts as unanswered. */
const GATE_REPLY_TIMEOUT_MS = 1500;
/** After this many unanswered RGs in a row, assume the timer does not support it and stop asking. */
const GATE_MAX_MISSES = 4;
/**
 * No RG is sent while cars are on the track, so nothing but the race goes over the cable. If no
 * results arrive in this long (a car stopped, or the gate was reset), polling starts again.
 */
const QUIET_DURING_RACE_MS = 10_000;

/** What the timer is doing, for the race screen. */
export type TimerPhase =
  | GatePhase
  /** Not connected. */
  | 'off'
  /** Gate status is turned off in Settings, or nothing is known about the gate (no RG, no "@" yet). */
  | 'no-gate';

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

  /** Start gate status (from RG replies). */
  readonly gate = signal(INITIAL_GATE);
  /** False once the timer has left several RGs unanswered. */
  readonly gateSupported = signal(true);
  /** Current time, updated while a race is running so the race clock moves. */
  readonly clock = signal(Date.now());
  readonly phase = computed<TimerPhase>(() => {
    if (!this.connected()) {
      return 'off';
    }
    if (!this.store.event().timer.pollGate) {
      return 'no-gate';
    }
    const gate = this.gate();
    if (!this.gateSupported() && gate.gate === 'unknown') {
      // No RG on this timer, and no "@" (gate closed) seen yet.
      return 'no-gate';
    }
    return gatePhase(gate);
  });
  /**
   * True while the app can ask the timer where the gate is (RG). False on timers without RG: then
   * only the "@" sent when the gate closes is known, and the gate opening is never seen.
   */
  readonly gatePolled = computed(() => this.store.event().timer.pollGate && this.gateSupported());
  /** Seconds since the gate opened, while cars are on the track. */
  readonly raceSeconds = computed(() => {
    const started = this.gate().raceStartedAt;
    return started === null ? null : Math.max(0, (this.clock() - started) / 1000);
  });

  /** An RG that has been sent and not answered yet. */
  private gateRequest: { sentAt: number; quiet: boolean } | null = null;
  private gateMisses = 0;
  private lastGatePollAt = 0;
  /** Simulator start switch: closed until "Simulate race". */
  private simGateClosed = true;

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

    // Outside Angular, so the loop only redraws the screen when it changes something.
    this.zone.runOutsideAngular(() => setInterval(() => this.gateTick(), TICK_MS));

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
    if (status.open !== was.open) {
      this.resetGate();
    }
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
        this.simGateClosed = true;
        this.resetGate();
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
      this.resetGate();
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
    this.resetGate();
  }

  // ------------------------------------------------------------------ start gate

  /** Forget the gate status and start asking again (after connecting, or turning it back on). */
  resetGate(): void {
    this.gate.set(INITIAL_GATE);
    this.gateSupported.set(true);
    this.gateRequest = null;
    this.gateMisses = 0;
  }

  private gateTick(): void {
    const now = Date.now();
    const phase = this.phase();
    if (phase === 'racing') {
      this.zone.run(() => this.clock.set(now));
    }
    if (this.gateRequest && now - this.gateRequest.sentAt > GATE_REPLY_TIMEOUT_MS) {
      const quiet = this.gateRequest.quiet;
      this.gateRequest = null;
      if (quiet && ++this.gateMisses >= GATE_MAX_MISSES) {
        this.zone.run(() => this.gateNotSupported('The timer does not answer RG (start switch status)'));
      }
    }
    if (!this.gatePolled() || phase === 'off' || this.gateRequest || now - this.lastGatePollAt < GATE_POLL_MS) {
      return;
    }
    const started = this.gate().raceStartedAt;
    if (phase === 'racing' && started !== null && now - started < QUIET_DURING_RACE_MS) {
      return;
    }
    this.lastGatePollAt = now;
    this.zone.run(() => void this.send('RG', true));
  }

  /** Stop asking for the gate status, and say why (once). */
  private gateNotSupported(reason: string): void {
    if (!this.gateSupported()) {
      return;
    }
    this.gateSupported.set(false);
    this.addLog('info', `${reason}, so the start gate status is not shown. The race screen works as before.`);
  }

  private applyGateReading(reading: GateReading): void {
    const before = this.gate();
    const after = onGateReading(before, reading, Date.now());
    if (after === before) {
      return;
    }
    this.gate.set(after);
    this.clock.set(Date.now());
    if (after.gate === 'closed') {
      this.addLog('info', 'Start gate closed: the timer is ready.');
    } else if (after.raceStartedAt !== null) {
      this.addLog('info', 'Start gate opened: cars are on the track.');
    } else {
      this.addLog('info', 'The start gate is open. Close it to reset the timer.');
    }
  }

  /**
   * Send one command (line ending added). Commands are queued with a short gap between them.
   * Quiet commands (the gate polling) are not written to the log.
   */
  send(command: string, quiet = false): Promise<void> {
    const run = async (): Promise<void> => {
      const text = command.trim().toUpperCase();
      if (!text) {
        return;
      }
      if (text === 'RG') {
        this.gateRequest = { sentAt: Date.now(), quiet };
      }
      if (!quiet) {
        this.addLog('out', text);
      }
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
    const request = this.gateRequest;
    if (request) {
      // Replies to the gate polling stay out of the log; replies to an RG typed by hand go in it.
      if (isEcho(line, 'RG')) {
        if (!request.quiet) {
          this.addLog('in', line);
        }
        return;
      }
      const reading = parseGateReply(line);
      if (reading || isUnsupportedReply(line)) {
        if (!request.quiet) {
          this.addLog('in', line);
        }
        this.gateRequest = null;
        this.gateMisses = 0;
        if (reading) {
          this.applyGateReading(reading);
        } else {
          this.gateNotSupported('The timer answers RG (start switch status) with “X”: this timer does not support it');
        }
        return;
      }
    }
    this.addLog('in', line);
    if (isGateClosedSignal(line)) {
      this.applyGateReading('closed');
      return;
    }
    if (!isResultLine(line)) {
      return;
    }
    const polled = this.gatePolled();
    this.gate.update(g => onResultLine(g, Date.now(), polled));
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
      reply(this.simGateClosed ? '1' : '0');
    } else if (cmd === 'RA' || cmd === 'RX') {
      this.simulateResults(0);
    } else if (cmd === 'RM') {
      const lanes = 4;
      const mask = Array.from({ length: 6 }, (_, i) => (this.simMasked.has(i) ? 1 : 0)).join('');
      reply(`${lanes} ${mask} 0 0 1`);
    }
  }

  /** Pretend the gate dropped: results arrive a few seconds later, then the gate is closed again. */
  simulateRace(): void {
    this.simGateClosed = false;
    this.simulateResults(3000);
    setTimeout(() => {
      this.simGateClosed = true;
      // Like the K1, say so when the start switch closes.
      this.zone.run(() => this.handleLine('@'));
    }, 6000);
  }

  /** Send back times for the lanes that are not masked. */
  private simulateResults(delayMs: number): void {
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
