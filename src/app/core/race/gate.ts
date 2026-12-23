/**
 * Start gate status, worked out from the timer's start switch.
 *
 * From the K1 manual: "RG Returns start switch condition. The timer will return a "1" if the
 * start switch is closed and "0" if the switch is open." The switch is closed while the cars wait
 * behind the gate (the timer is armed), opens when the gate drops (timing starts), and closing it
 * again resets the timer for the next race.
 *
 * Older K1 firmware (1.09D, 2004) does not support RG, but sends "@" by itself when the start
 * switch closes (the timer is armed). It sends nothing when the gate opens, so with those timers the
 * app can show "ready" and "finished" but not "cars on the track".
 *
 * The timer sends nothing as each car crosses the line: it sends one results line when every lane
 * that is not masked has finished (or on RA / its automatic reset). So the app can show "ready",
 * "cars on the track" and "finished", but not each car as it finishes.
 */

export type GateReading = 'closed' | 'open';

export interface GateState {
  gate: 'unknown' | GateReading;
  /** When the gate was seen opening after being closed: the race clock starts here. */
  raceStartedAt: number | null;
  /** When the results line for this race arrived. */
  resultAt: number | null;
}

export type GatePhase =
  /** No gate reading yet. */
  | 'unknown'
  /** Gate closed: cars loaded, timer armed. */
  | 'armed'
  /** Gate opened, no results yet: cars on the track. */
  | 'racing'
  /** Results received, gate still open: close it to reset the timer. */
  | 'finished'
  /** Gate open, but the app did not see it open (connected mid-race or after one). */
  | 'gate-open';

export const INITIAL_GATE: GateState = { gate: 'unknown', raceStartedAt: null, resultAt: null };

/**
 * Older K1 firmware (seen on version 1.09D, 2004) echoes the command back and then answers RG
 * with "X" whatever the gate position: it does not support RG.
 */
export function isUnsupportedReply(line: string): boolean {
  return line.trim() === 'X';
}

/** The "@" the K1 sends by itself when the start switch closes: the timer is armed for the next race. */
export function isGateClosedSignal(line: string): boolean {
  return line.trim() === '@';
}

/** The K1 echoes each command back before answering it. */
export function isEcho(line: string, command: string): boolean {
  return line.trim().toUpperCase() === command;
}

/** The timer's reply to RG, or null if the line is something else. */
export function parseGateReply(line: string): GateReading | null {
  const t = line.trim();
  return t === '1' ? 'closed' : t === '0' ? 'open' : null;
}

export function onGateReading(state: GateState, reading: GateReading, now: number): GateState {
  if (reading === 'closed') {
    return state.gate === 'closed' ? state : { gate: 'closed', raceStartedAt: null, resultAt: null };
  }
  if (state.gate === 'open') {
    return state;
  }
  return state.gate === 'closed'
    ? { gate: 'open', raceStartedAt: now, resultAt: null }
    : { gate: 'open', raceStartedAt: null, resultAt: null };
}

/**
 * @param gateIsPolled true when the app is asking the timer for the gate (RG). Then a result with
 *   the gate closed means results were forced before the race, and the timer stays armed. Without
 *   polling the app never sees the gate open, so a result always means the race has been run.
 */
export function onResultLine(state: GateState, now: number, gateIsPolled = true): GateState {
  if (state.gate === 'closed' && gateIsPolled) {
    // e.g. Force results pressed with the gate still closed: the timer stays armed.
    return state;
  }
  // Without polling the gate opening was never seen, so there is no race clock.
  return { gate: 'open', raceStartedAt: gateIsPolled ? (state.raceStartedAt ?? now) : state.raceStartedAt, resultAt: now };
}

export function gatePhase(state: GateState): GatePhase {
  switch (state.gate) {
    case 'closed':
      return 'armed';
    case 'open':
      return state.resultAt !== null ? 'finished' : state.raceStartedAt !== null ? 'racing' : 'gate-open';
    default:
      return 'unknown';
  }
}
