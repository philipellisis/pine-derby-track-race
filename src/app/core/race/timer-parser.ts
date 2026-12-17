/**
 * Parser for Micro Wizard Fast Track (K1 etc.) race result lines.
 *
 * From the K1 manual:
 *   Old format (N0):  A=3.001! B=3.002 C=3.003 D=3.004 E=3.005 F=3.006 <LF><CR>
 *   New format (N1):  A=3.001! B=3.002" C=3.003# D=3.004$ E=3.005% F=3.006& <CR><LF>
 * The character after a time is the finishing place: ! = 1st, " = 2nd, # = 3rd, $ = 4th, % = 5th ...
 * In the old format only the winner is marked. Two lanes with the same mark are a tie.
 *
 * When there is no place mark the place is worked out from the times. A time of 0 (or a lane
 * that is not in the line) means the car did not finish.
 */

const PLACE_MARKS = '!"#$%&\'(';
/** Typographic quotes some terminals/manuals use for the 2nd place mark. */
const ALT_SECOND = ['\u201C', '\u201D'];

export interface TimerLaneReading {
  /** 0-based lane index (A = 0). */
  lane: number;
  time: number | null;
  /** Place from the timer's punctuation, if it sent one. */
  markedPlace: number | null;
}

export interface TimerResult {
  raw: string;
  readings: TimerLaneReading[];
  /** Place for each lane index 0..lanes-1 (null = did not finish / not reported). */
  places: (number | null)[];
  times: (number | null)[];
}

const LANE_PATTERN = /([A-H])\s*=\s*(\d+(?:\.\d*)?)\s*([!"#$%&'(\u201C\u201D])?/g;

/** True if the line looks like race results rather than a reply to a command. */
export function isResultLine(line: string): boolean {
  return /[A-H]\s*=\s*\d/.test(line);
}

export function parseTimerLine(line: string, laneCount: number): TimerResult | null {
  if (!isResultLine(line)) {
    return null;
  }
  const readings: TimerLaneReading[] = [];
  for (const m of line.matchAll(LANE_PATTERN)) {
    const lane = m[1].charCodeAt(0) - 65;
    const valueText = m[2];
    const value = parseFloat(valueText);
    const mark = m[3];
    let markedPlace: number | null = null;
    if (mark) {
      markedPlace = ALT_SECOND.includes(mark) ? 2 : PLACE_MARKS.indexOf(mark) + 1;
    }
    // Some place-only timers send "A=1 B=3 ..." (no decimal point): treat those as places.
    if (!valueText.includes('.') && markedPlace === null && value >= 1 && value <= 8) {
      readings.push({ lane, time: null, markedPlace: value });
      continue;
    }
    readings.push({ lane, time: value > 0 ? value : null, markedPlace: value > 0 ? markedPlace : null });
  }
  if (readings.length === 0) {
    return null;
  }

  const times: (number | null)[] = new Array<number | null>(laneCount).fill(null);
  const marked: (number | null)[] = new Array<number | null>(laneCount).fill(null);
  for (const r of readings) {
    if (r.lane < laneCount) {
      times[r.lane] = r.time;
      marked[r.lane] = r.markedPlace;
    }
  }

  return { raw: line, readings, places: resolvePlaces(times, marked), times };
}

/**
 * Use the timer's place marks when every finisher has one (new format). Otherwise rank by time
 * (old format only marks the winner), keeping equal times as a tie.
 */
function resolvePlaces(times: (number | null)[], marked: (number | null)[]): (number | null)[] {
  const finishers = times.map((t, i) => (t !== null || marked[i] !== null ? i : -1)).filter(i => i >= 0);
  const allMarked = finishers.length > 0 && finishers.every(i => marked[i] !== null);
  if (allMarked) {
    return marked.slice();
  }
  const places: (number | null)[] = new Array<number | null>(times.length).fill(null);
  const timed = finishers.filter(i => times[i] !== null).sort((a, b) => (times[a] ?? 0) - (times[b] ?? 0));
  timed.forEach((laneIdx, k) => {
    const prev = k > 0 ? timed[k - 1] : -1;
    places[laneIdx] = prev >= 0 && times[prev] === times[laneIdx] ? (places[prev] ?? k + 1) : k + 1;
  });
  return places;
}

/**
 * Fit timer places to the cars actually in the heat: empty lanes are dropped and the remaining
 * places are renumbered 1, 2, 3 (keeping ties), so a masked lane never takes up a place.
 */
export function placesForHeat(result: TimerResult, occupied: boolean[]): (number | null)[] {
  const out: (number | null)[] = occupied.map(() => null);
  const ranked = occupied
    .map((occ, i) => ({ i, p: occ ? result.places[i] : null }))
    .filter(x => x.p !== null)
    .sort((a, b) => (a.p ?? 0) - (b.p ?? 0));
  let place = 0;
  let lastRaw: number | null = null;
  ranked.forEach((x, k) => {
    if (x.p !== lastRaw) {
      place = k + 1;
      lastRaw = x.p;
    }
    out[x.i] = place;
  });
  return out;
}
