/**
 * Operations on a division's race state. These functions mutate the DivisionState they are given:
 * the RaceStore hands them a fresh copy and then saves it.
 */

import { DivisionId, DivisionState, Heat, HeatResult, LaneResult, Racer, Stage, newId } from './models';
import { generateRotationSchedule, planSchedule, SchedulePlan, tiebreakHeatLanes } from './scheduler';
import {
  findNeededTiebreaks,
  findObsoleteTiebreaks,
  finalStage,
  hasAnyResult,
  isHeatComplete,
  mainStage,
  ordinal,
  selectFinalists,
  tiebreakDepth,
} from './standings';

/** Racers in a division in schedule order (by car number, then name). */
export function divisionRacers(racers: Racer[], division: DivisionId): Racer[] {
  return racers
    .filter(r => r.division === division)
    .sort((a, b) => a.carNumber - b.carNumber || a.name.localeCompare(b.name));
}

/**
 * Racers in the order the schedule uses: the shuffled order if the group has been shuffled,
 * otherwise car-number order. Does not change anything (syncMainStage keeps racerOrder up to date).
 */
export function scheduleRacers(division: DivisionState, racers: Racer[], id: DivisionId): Racer[] {
  const byCar = divisionRacers(racers, id);
  if (!division.racerOrder) {
    return byCar;
  }
  const byId = new Map(byCar.map(r => [r.id, r]));
  const ordered: Racer[] = [];
  for (const rid of division.racerOrder) {
    const r = byId.get(rid);
    if (r) {
      ordered.push(r);
      byId.delete(rid);
    }
  }
  return [...ordered, ...byCar.filter(r => byId.has(r.id))];
}

/** Put the group in a random race order (only before racing starts). @returns false if it is locked. */
export function shuffleOrder(division: DivisionState, racers: Racer[], id: DivisionId, random: () => number = Math.random): boolean {
  if (hasAnyResult(division)) {
    return false;
  }
  const ids = divisionRacers(racers, id).map(r => r.id);
  // Fisher-Yates shuffle.
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  division.racerOrder = ids;
  syncMainStage(division, racers, id, random);
  return true;
}

/** Go back to car-number order (only before racing starts). @returns false if it is locked. */
export function useCarNumberOrder(division: DivisionState, racers: Racer[], id: DivisionId): boolean {
  if (hasAnyResult(division)) {
    return false;
  }
  division.racerOrder = null;
  syncMainStage(division, racers, id);
  return true;
}

/**
 * Keep a shuffled order in step with registration: removed cars drop out, and cars registered
 * after the shuffle go in at a random spot (not all at the end, where a late family would be
 * side by side again).
 */
function reconcileOrder(division: DivisionState, racers: Racer[], id: DivisionId, random: () => number): void {
  if (!division.racerOrder) {
    return;
  }
  const current = divisionRacers(racers, id);
  const currentIds = new Set(current.map(r => r.id));
  const seen = new Set<string>();
  const order: string[] = [];
  for (const rid of division.racerOrder) {
    if (currentIds.has(rid) && !seen.has(rid)) {
      seen.add(rid);
      order.push(rid);
    }
  }
  for (const r of current) {
    if (!seen.has(r.id)) {
      order.splice(Math.floor(random() * (order.length + 1)), 0, r.id);
    }
  }
  if (!sameOrder(order, division.racerOrder)) {
    division.racerOrder = order;
  }
}

export function planFor(division: DivisionState, racerCount: number): SchedulePlan {
  return planSchedule(racerCount, division.settings);
}

function makeHeats(lanesList: (string | null)[][]): Heat[] {
  return lanesList.map(lanes => ({ id: newId('h'), lanes, result: null }));
}

function buildMainStage(division: DivisionState, racerIds: string[]): Stage {
  const plan = planSchedule(racerIds.length, division.settings);
  return {
    id: newId('s'),
    kind: 'main',
    label: 'Race heats',
    racerIds,
    heats: makeHeats(generateRotationSchedule(racerIds, division.settings.lanes, plan.passes)),
    passes: plan.passes,
    createdAt: Date.now(),
  };
}

/** True when the registered racers no longer match the schedule that has results in it. */
export function isScheduleOutOfDate(division: DivisionState, racers: Racer[], id: DivisionId): boolean {
  const main = mainStage(division);
  const ids = scheduleRacers(division, racers, id).map(r => r.id);
  if (!main) {
    return ids.length > 0;
  }
  return !sameOrder(main.racerIds, ids);
}

export interface RosterChange {
  added: Racer[];
  removed: string[];
}

export function rosterChange(division: DivisionState, racers: Racer[], id: DivisionId): RosterChange {
  const main = mainStage(division);
  const current = divisionRacers(racers, id);
  const scheduled = new Set(main?.racerIds ?? []);
  const currentIds = new Set(current.map(r => r.id));
  return {
    added: current.filter(r => !scheduled.has(r.id)),
    removed: [...scheduled].filter(rid => !currentIds.has(rid)),
  };
}

/**
 * Keep the schedule in step with registration. Until the first result is recorded the schedule
 * is rebuilt whenever racers or settings change. After that it is locked (the race screen
 * offers to regenerate it, which clears the results).
 */
export function syncMainStage(
  division: DivisionState,
  racers: Racer[],
  id: DivisionId,
  random: () => number = Math.random,
): boolean {
  reconcileOrder(division, racers, id, random);
  if (hasAnyResult(division)) {
    return false;
  }
  const ids = scheduleRacers(division, racers, id).map(r => r.id);
  const main = mainStage(division);
  const plan = planSchedule(ids.length, division.settings);
  const upToDate =
    main &&
    division.stages.length === 1 &&
    sameOrder(main.racerIds, ids) &&
    main.passes === plan.passes &&
    main.heats.every(h => h.lanes.length === division.settings.lanes);
  if (upToDate || (!main && ids.length === 0 && division.stages.length === 0)) {
    return false;
  }
  division.stages = ids.length ? [buildMainStage(division, ids)] : [];
  division.pendingFinal = null;
  division.selectedHeatId = null;
  return true;
}

/** Throw away all results and build a new schedule from the current registrations (keeping a shuffled order). */
export function regenerateSchedule(division: DivisionState, racers: Racer[], id: DivisionId): void {
  division.stages = [];
  division.pendingFinal = null;
  division.selectedHeatId = null;
  syncMainStage(division, racers, id);
}

export function allHeats(division: DivisionState): { stage: Stage; heat: Heat; index: number }[] {
  const out: { stage: Stage; heat: Heat; index: number }[] = [];
  for (const stage of division.stages) {
    stage.heats.forEach((heat, index) => out.push({ stage, heat, index }));
  }
  return out;
}

export function findHeat(division: DivisionState, heatId: string): { stage: Stage; heat: Heat; index: number } | undefined {
  return allHeats(division).find(h => h.heat.id === heatId);
}

/** The next heat to run: the first one without a result. */
export function nextHeat(division: DivisionState): { stage: Stage; heat: Heat; index: number } | undefined {
  return allHeats(division).find(h => !isHeatComplete(h.heat));
}

/** The heat the race screen is on: the one the user picked, otherwise the next one to run. */
export function currentHeat(division: DivisionState): { stage: Stage; heat: Heat; index: number } | undefined {
  if (division.selectedHeatId) {
    const picked = findHeat(division, division.selectedHeatId);
    if (picked) {
      return picked;
    }
  }
  return nextHeat(division);
}

/** 1-based number of a heat across all stages of the division. */
export function heatNumber(division: DivisionState, heatId: string): number {
  return allHeats(division).findIndex(h => h.heat.id === heatId) + 1;
}

export function recordResult(division: DivisionState, heatId: string, lanes: LaneResult[], source: HeatResult['source']): void {
  const found = findHeat(division, heatId);
  if (!found) {
    throw new Error('Heat not found');
  }
  found.heat.result = { lanes: normalizeLaneResults(found.heat, lanes), source, recordedAt: Date.now() };
  afterResultsChanged(division);
}

export function clearResult(division: DivisionState, heatId: string): void {
  const found = findHeat(division, heatId);
  if (!found) {
    return;
  }
  found.heat.result = null;
  afterResultsChanged(division);
}

/** Empty lanes never have a place; cars without a place are DNF. */
function normalizeLaneResults(heat: Heat, lanes: LaneResult[]): LaneResult[] {
  return heat.lanes.map((racerId, i) => {
    const lr = lanes[i] ?? { place: null };
    if (!racerId) {
      return { place: null, time: lr.time ?? null };
    }
    if (lr.dnf || lr.place === null || lr.place < 1) {
      return { place: null, dnf: true, time: lr.time ?? null };
    }
    return { place: Math.floor(lr.place), time: lr.time ?? null };
  });
}

/** Create any tiebreakers that are now needed, drop ones no longer needed, start a waiting final. */
export function afterResultsChanged(division: DivisionState): void {
  for (const obsolete of findObsoleteTiebreaks(division)) {
    division.stages = division.stages.filter(s => s.id !== obsolete.id);
  }
  for (const need of findNeededTiebreaks(division)) {
    addTiebreak(division, need.parentStageId, need.racerIds, need.startPosition, need.reason);
  }
  if (division.pendingFinal && !finalStage(division)) {
    const finalists = selectFinalists(division, division.pendingFinal.count);
    if (finalists) {
      createFinal(division, finalists, division.pendingFinal.passes);
    }
  }
}

function addTiebreak(
  division: DivisionState,
  parentId: string,
  racerIds: string[],
  startPosition: number,
  reason: 'award' | 'cutoff',
): Stage {
  const lanes = division.settings.lanes;
  const stage: Stage = {
    id: newId('s'),
    kind: 'tiebreak',
    parentId,
    label: '',
    racerIds: [...racerIds],
    heats: [],
    passes: 1,
    createdAt: Date.now(),
  };
  const depth = tiebreakDepth(division, stage);
  const last = startPosition + racerIds.length - 1;
  const where = isUnderFinal(division, parentId) ? ' (winners heat)' : '';
  stage.label =
    reason === 'cutoff'
      ? `Tiebreaker for a winners heat spot (${ordinal(startPosition)}–${ordinal(last)})`
      : `Tiebreaker for ${ordinal(startPosition)}–${ordinal(last)} place${where}`;
  if (depth > 0) {
    stage.label += ` – rerun ${depth}`;
  }
  // Keep tied cars in their current order (by car number) for lane assignment.
  if (racerIds.length <= lanes) {
    stage.heats = makeHeats([tiebreakHeatLanes(racerIds, lanes, depth)]);
  } else {
    stage.heats = makeHeats(generateRotationSchedule(racerIds, lanes, 1));
  }
  division.stages.push(stage);
  return stage;
}

/** True if the stage is the winners heat or a tiebreaker (of a tiebreaker...) of it. */
function isUnderFinal(division: DivisionState, stageId: string | undefined): boolean {
  let stage = division.stages.find(s => s.id === stageId);
  while (stage) {
    if (stage.kind === 'final') {
      return true;
    }
    const parentId: string | undefined = stage.parentId;
    stage = parentId ? division.stages.find(s => s.id === parentId) : undefined;
  }
  return false;
}

export type FinalRequestOutcome =
  | { status: 'created' }
  | { status: 'waiting-for-tiebreak' }
  | { status: 'not-ready'; reason: string };

/**
 * Ask for a winners heat with the top `count` cars. If a tie straddles the cutoff, a tiebreaker
 * is added first and the winners heat is created automatically when it is decided.
 */
export function requestFinal(division: DivisionState, count: number, passes: number): FinalRequestOutcome {
  const main = mainStage(division);
  if (!main || main.heats.some(h => !isHeatComplete(h))) {
    return { status: 'not-ready', reason: 'Finish all race heats first.' };
  }
  if (finalStage(division)) {
    return { status: 'not-ready', reason: 'There is already a winners heat.' };
  }
  if (count < 2 || count > main.racerIds.length) {
    return { status: 'not-ready', reason: `Pick between 2 and ${main.racerIds.length} cars.` };
  }
  division.pendingFinal = { count, passes: Math.max(1, passes) };
  afterResultsChanged(division);
  return finalStage(division) ? { status: 'created' } : { status: 'waiting-for-tiebreak' };
}

function createFinal(division: DivisionState, finalists: string[], passes: number): void {
  const lanes = division.settings.lanes;
  division.stages.push({
    id: newId('s'),
    kind: 'final',
    label: `Winners heat – top ${finalists.length}`,
    racerIds: finalists,
    heats: makeHeats(generateRotationSchedule(finalists, lanes, passes)),
    passes,
    createdAt: Date.now(),
  });
  division.pendingFinal = null;
  // Award ties among the finalists are now decided by the winners heat.
  for (const obsolete of findObsoleteTiebreaks(division)) {
    division.stages = division.stages.filter(s => s.id !== obsolete.id);
  }
}

/** Remove the winners heat (only allowed before any of it has been raced). */
export function cancelFinal(division: DivisionState): boolean {
  const final = finalStage(division);
  division.pendingFinal = null;
  if (final && final.heats.some(isHeatComplete)) {
    return false;
  }
  const removeIds = new Set<string>();
  if (final) {
    removeIds.add(final.id);
    // ...and any tiebreakers hanging off it.
    let grew = true;
    while (grew) {
      grew = false;
      for (const s of division.stages) {
        if (s.parentId && removeIds.has(s.parentId) && !removeIds.has(s.id)) {
          removeIds.add(s.id);
          grew = true;
        }
      }
    }
  }
  division.stages = division.stages.filter(s => !removeIds.has(s.id));
  afterResultsChanged(division);
  return true;
}

export function racerHasResults(division: DivisionState, racerId: string): boolean {
  return division.stages.some(s => s.heats.some(h => h.result && h.lanes.includes(racerId)));
}

function sameOrder(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
