/**
 * Heat scheduling.
 *
 * The schedule is a "rotation" chart, the same idea the old Pine3n/Pine4 spreadsheets used:
 * the cars are put in a circle of `m` slots (m = number of cars, or the number of lanes if
 * there are fewer cars than lanes: the extra slots are empty lanes). In heat h, lane l gets
 * the car in slot (h + offset[l]) mod m. Because every lane has its own offset, every car runs
 * exactly once in every lane per pass, and a pass is exactly m heats.
 *
 * The offsets are chosen so that the differences between them are spread as evenly as possible,
 * which means each car meets as many different opponents as possible, and a car rarely has to
 * race in two heats in a row. With several passes, each pass gets a different set of offsets
 * so the match-ups change.
 *
 * Heat count = passes x max(cars, lanes). One pass is the minimum (every car in every lane once);
 * small groups get extra passes so they still get a good number of races.
 */

import { DivisionSettings } from './models';

/** Never pick more than this many passes automatically. */
export const MAX_AUTO_PASSES = 3;

export interface SchedulePlan {
  cars: number;
  lanes: number;
  /** Times each car runs in each lane. */
  passes: number;
  heats: number;
  racesPerCar: number;
  /** Empty lanes per pass (only when there are fewer cars than lanes). */
  emptyLanesPerHeat: number;
  /** Automatic mode wanted more passes, but the maximum number of heats stopped it. */
  limitedByMax: boolean;
}

type PlanSettings = Pick<DivisionSettings, 'lanes' | 'minHeats' | 'maxHeats' | 'passesOverride'>;

/**
 * Decide how many passes to run for a group of `cars`.
 *
 * A pass is always max(cars, lanes) heats, so the possible heat counts come in steps of that size
 * (22 cars: 22, 44, 66...). In automatic mode the step closest to the target (`minHeats`) is used,
 * but never more than `maxHeats` (unless a single pass is already more).
 */
export function planSchedule(cars: number, settings: PlanSettings): SchedulePlan {
  const lanes = Math.max(1, Math.floor(settings.lanes));
  if (cars <= 0) {
    return { cars: 0, lanes, passes: 0, heats: 0, racesPerCar: 0, emptyLanesPerHeat: 0, limitedByMax: false };
  }
  const slots = Math.max(cars, lanes);
  let passes: number;
  let limitedByMax = false;
  if (settings.passesOverride > 0) {
    passes = Math.floor(settings.passesOverride);
  } else {
    const wanted = Math.min(MAX_AUTO_PASSES, Math.max(1, Math.round(Math.max(1, settings.minHeats) / slots)));
    passes = wanted;
    while (passes > 1 && passes * slots > settings.maxHeats) {
      passes--;
    }
    limitedByMax = passes < wanted;
  }
  return {
    cars,
    lanes,
    passes,
    heats: passes * slots,
    racesPerCar: passes * lanes,
    emptyLanesPerHeat: slots - cars,
    limitedByMax,
  };
}

/** The schedules that are possible for this many cars: 1, 2, 3... times through each lane. */
export function passOptions(cars: number, lanes: number, maxPasses = 4): SchedulePlan[] {
  if (cars <= 0) {
    return [];
  }
  return Array.from({ length: maxPasses }, (_, i) =>
    planSchedule(cars, { lanes, minHeats: 1, maxHeats: 1, passesOverride: i + 1 }),
  );
}

/**
 * Build the heats for a group of racers.
 * @returns one entry per heat; each entry has one racer id (or null for an empty lane) per lane.
 */
export function generateRotationSchedule(racerIds: string[], lanes: number, passes: number): (string | null)[][] {
  const n = racerIds.length;
  if (n === 0 || passes <= 0 || lanes <= 0) {
    return [];
  }
  const m = Math.max(n, lanes);
  const slots: (string | null)[] = [...racerIds];
  while (slots.length < m) {
    slots.push(null);
  }

  const offsetSets = chooseOffsetSets(m, lanes, passes);
  const heats: (string | null)[][] = [];
  for (const offsets of offsetSets) {
    for (let h = 0; h < m; h++) {
      heats.push(offsets.map(o => slots[(h + o) % m]));
    }
  }
  return heats;
}

/**
 * Pick `passes` offset sets for `lanes` lanes on a circle of `m` slots.
 * Each set starts with 0 and has `lanes` distinct values.
 */
export function chooseOffsetSets(m: number, lanes: number, passes: number): number[][] {
  if (lanes > m) {
    throw new Error(`Cannot schedule ${lanes} lanes with only ${m} slots`);
  }
  // Every heat uses every slot: there is only one possible set.
  if (lanes === m) {
    const all = Array.from({ length: m }, (_, i) => i);
    return Array.from({ length: passes }, (_, p) => rotateLanes(all, p));
  }

  // diffCount[d] = how many times a pair of cars d slots apart has met so far.
  const diffCount = new Array<number>(m).fill(0);
  const result: number[][] = [];
  const candidates = enumerateCandidates(m, lanes);

  for (let p = 0; p < passes; p++) {
    let best: number[] | null = null;
    let bestCost = Number.POSITIVE_INFINITY;
    for (const cand of candidates) {
      const cost = costOf(cand, diffCount, m);
      if (cost < bestCost) {
        bestCost = cost;
        best = cand;
      }
    }
    const chosen = best ?? candidates[0];
    for (const [i, a] of chosen.entries()) {
      for (const [j, b] of chosen.entries()) {
        if (i !== j) {
          diffCount[mod(a - b, m)]++;
        }
      }
    }
    // Rotate which lane gets which offset each pass. It does not change who races whom,
    // but it changes which heat a car runs in each lane, which keeps things varied.
    result.push(rotateLanes(chosen, p));
  }
  return result;
}

const MAX_CANDIDATES = 60000;

function enumerateCandidates(m: number, lanes: number): number[][] {
  const total = binomial(m - 1, lanes - 1);
  const out: number[][] = [];
  if (total <= MAX_CANDIDATES) {
    const combo: number[] = [];
    const walk = (start: number): void => {
      if (combo.length === lanes - 1) {
        out.push([0, ...combo]);
        return;
      }
      for (let v = start; v < m; v++) {
        combo.push(v);
        walk(v + 1);
        combo.pop();
      }
    };
    walk(1);
    return out;
  }
  // Very large groups: sample with a fixed seed so the schedule is repeatable.
  const rand = seededRandom(m * 1000 + lanes);
  const seen = new Set<string>();
  while (out.length < MAX_CANDIDATES) {
    const picked = new Set<number>();
    while (picked.size < lanes - 1) {
      picked.add(1 + Math.floor(rand() * (m - 1)));
    }
    const cand = [0, ...[...picked].sort((a, b) => a - b)];
    const key = cand.join(',');
    if (!seen.has(key)) {
      seen.add(key);
      out.push(cand);
    }
  }
  return out;
}

/**
 * Meeting the same opponents again is worse than a car racing in two heats in a row, so the
 * spread of match-ups always decides first and back-to-back heats only break ties.
 */
const MATCHUP_WEIGHT = 1000;

function costOf(offsets: number[], diffCount: number[], m: number): number {
  const counts = diffCount.slice();
  let backToBack = 0;
  for (const [i, a] of offsets.entries()) {
    for (const [j, b] of offsets.entries()) {
      if (i !== j) {
        const d = mod(a - b, m);
        counts[d]++;
        if (d === 1) {
          backToBack++;
        }
      }
    }
  }
  // Sum of squares: lowest when match-ups are spread evenly over all pairs of cars.
  let cost = 0;
  for (let d = 1; d < m; d++) {
    cost += counts[d] * counts[d];
  }
  return cost * MATCHUP_WEIGHT + backToBack;
}

function rotateLanes(values: number[], by: number): number[] {
  const k = by % values.length;
  return [...values.slice(k), ...values.slice(0, k)];
}

function mod(a: number, m: number): number {
  return ((a % m) + m) % m;
}

function binomial(n: number, k: number): number {
  if (k < 0 || k > n) {
    return 0;
  }
  let r = 1;
  for (let i = 1; i <= k; i++) {
    r = (r * (n - k + i)) / i;
    if (r > Number.MAX_SAFE_INTEGER) {
      return Number.MAX_SAFE_INTEGER;
    }
  }
  return Math.round(r);
}

function seededRandom(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/**
 * Lanes for a tiebreaker heat when the tied cars fit in one heat. The cars use the middle lanes
 * (2 cars on 4 lanes: lanes 2 and 3). A rerun (depth 1, 3, ...) swaps the cars' lanes around.
 */
export function tiebreakHeatLanes(racerIds: string[], lanes: number, depth: number): (string | null)[] {
  const out: (string | null)[] = new Array<string | null>(lanes).fill(null);
  const cars = depth % 2 === 1 ? [...racerIds].reverse() : racerIds;
  const start = Math.max(0, Math.floor((lanes - cars.length) / 2));
  cars.forEach((id, i) => {
    out[start + i] = id;
  });
  return out;
}
