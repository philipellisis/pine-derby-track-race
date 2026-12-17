/**
 * Scoring, standings and tiebreakers.
 *
 * Scoring is the same as the old spreadsheets: a car scores its finishing place in every heat
 * (1st = 1 point, 2nd = 2 ...) and the lowest total wins. A DNF scores as last place on the track
 * (points = number of lanes). Because every car races the same number of times in a stage,
 * totals can be compared directly; while a stage is still running the standings are ordered by
 * average points per race so cars that have raced less are not favoured.
 *
 * When two or more cars have the same score, and it matters (a trophy place, or the cutoff for the
 * winners heat), a tiebreaker stage is created for exactly those cars. The tiebreaker decides the
 * order between them only. A tiebreaker can itself tie, which creates another tiebreaker.
 */

import type { DivisionState, Heat, Racer, Stage } from './models';

export interface RacerScore {
  points: number;
  races: number;
  times: number[];
}

export interface RankGroup {
  racerIds: string[];
  /** Set when this group is a tie that no completed tiebreaker has decided. */
  unresolvedStageId?: string;
  /** Set when a tiebreaker for this group exists but has not finished. */
  pendingTiebreakId?: string;
}

export interface StandingRow {
  racerId: string;
  racer: Racer | undefined;
  position: number;
  points: number;
  races: number;
  bestTime: number | null;
  avgTime: number | null;
  finalist: boolean;
  finalPoints: number | null;
  /** Tied with other cars and not (yet) decided by a tiebreaker. */
  tied: boolean;
  tiebreakPending: boolean;
}

export interface NeededTiebreak {
  parentStageId: string;
  racerIds: string[];
  startPosition: number;
  reason: 'award' | 'cutoff';
}

export function isHeatComplete(heat: Heat): boolean {
  return heat.result !== null;
}

export function isStageComplete(stage: Stage): boolean {
  return stage.heats.length > 0 && stage.heats.every(isHeatComplete);
}

export function hasAnyResult(division: DivisionState): boolean {
  return division.stages.some(s => s.heats.some(isHeatComplete));
}

export function mainStage(division: DivisionState): Stage | undefined {
  return division.stages.find(s => s.kind === 'main');
}

export function finalStage(division: DivisionState): Stage | undefined {
  return division.stages.find(s => s.kind === 'final');
}

/** Points, race count and times for every racer in one stage. */
export function scoreStage(stage: Stage, lanes: number): Map<string, RacerScore> {
  const scores = new Map<string, RacerScore>();
  for (const id of stage.racerIds) {
    scores.set(id, { points: 0, races: 0, times: [] });
  }
  for (const heat of stage.heats) {
    if (!heat.result) {
      continue;
    }
    heat.lanes.forEach((racerId, lane) => {
      if (!racerId) {
        return;
      }
      const score = scores.get(racerId);
      const lr = heat.result?.lanes[lane];
      if (!score || !lr) {
        return;
      }
      if (lr.dnf || lr.place === null) {
        score.points += lanes;
      } else {
        score.points += lr.place;
      }
      score.races++;
      if (typeof lr.time === 'number' && lr.time > 0 && !lr.dnf) {
        score.times.push(lr.time);
      }
    });
  }
  return scores;
}

/** -1 if a ranks ahead of b, 1 if behind, 0 if level. */
function compareScores(a: RacerScore, b: RacerScore): number {
  if (a.races === 0 || b.races === 0) {
    if (a.races === 0 && b.races === 0) {
      return 0;
    }
    return a.races === 0 ? 1 : -1;
  }
  // Compare averages without dividing: a.points/a.races vs b.points/b.races.
  const lhs = a.points * b.races;
  const rhs = b.points * a.races;
  return lhs === rhs ? 0 : lhs < rhs ? -1 : 1;
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const s = new Set(a);
  return b.every(x => s.has(x));
}

/** The newest tiebreaker attached to `parent` for exactly these racers. */
export function findTiebreak(division: DivisionState, parentId: string, racerIds: string[]): Stage | undefined {
  const matches = division.stages.filter(
    s => s.kind === 'tiebreak' && s.parentId === parentId && sameSet(s.racerIds, racerIds),
  );
  return matches.sort((a, b) => b.createdAt - a.createdAt)[0];
}

/**
 * Order `racerIds` by their results in `stage`, using completed tiebreakers to split ties.
 */
export function rankWithinStage(division: DivisionState, stage: Stage, racerIds: string[]): RankGroup[] {
  const lanes = division.settings.lanes;
  const scores = scoreStage(stage, lanes);
  const empty: RacerScore = { points: 0, races: 0, times: [] };
  const ids = [...racerIds].sort((a, b) => compareScores(scores.get(a) ?? empty, scores.get(b) ?? empty));

  const groups: RankGroup[] = [];
  let i = 0;
  while (i < ids.length) {
    let j = i + 1;
    while (j < ids.length && compareScores(scores.get(ids[i]) ?? empty, scores.get(ids[j]) ?? empty) === 0) {
      j++;
    }
    const group = ids.slice(i, j);
    if (group.length === 1) {
      groups.push({ racerIds: group });
    } else {
      const tb = findTiebreak(division, stage.id, group);
      if (tb && isStageComplete(tb)) {
        groups.push(...rankWithinStage(division, tb, group));
      } else {
        groups.push({ racerIds: group, unresolvedStageId: stage.id, pendingTiebreakId: tb?.id });
      }
    }
    i = j;
  }
  return groups;
}

/** Overall ranking for the division: winners-heat finishers first (if any), then everyone else. */
export function overallRanking(division: DivisionState): RankGroup[] {
  const main = mainStage(division);
  if (!main) {
    return [];
  }
  const mainGroups = rankWithinStage(division, main, main.racerIds);
  const final = finalStage(division);
  if (!final) {
    return mainGroups;
  }
  const finalists = new Set(final.racerIds);
  let top = rankWithinStage(division, final, final.racerIds);
  if (!isStageComplete(final)) {
    // Until the winners heat is finished, cars level on winners-heat points keep their
    // race-heat order. A tie only counts (and gets a tiebreaker) once it is finished.
    const mainIndex = new Map<string, number>();
    mainGroups.forEach((g, i) => g.racerIds.forEach(id => mainIndex.set(id, i)));
    top = top.flatMap(g => splitByMainOrder(g, mainIndex));
  }
  const rest = mainGroups
    .map(g => ({ ...g, racerIds: g.racerIds.filter(id => !finalists.has(id)) }))
    .filter(g => g.racerIds.length > 0);
  return [...top, ...rest];
}

function splitByMainOrder(group: RankGroup, mainIndex: Map<string, number>): RankGroup[] {
  if (group.racerIds.length < 2) {
    return [group];
  }
  const idx = (id: string) => mainIndex.get(id) ?? Number.MAX_SAFE_INTEGER;
  const sorted = [...group.racerIds].sort((a, b) => idx(a) - idx(b));
  const out: RankGroup[] = [];
  for (const id of sorted) {
    const last = out[out.length - 1];
    if (last && idx(last.racerIds[0]) === idx(id)) {
      last.racerIds.push(id);
    } else {
      out.push({ racerIds: [id] });
    }
  }
  return out;
}

export function computeStandings(division: DivisionState, racers: Racer[]): StandingRow[] {
  const main = mainStage(division);
  if (!main) {
    return [];
  }
  const byId = new Map(racers.map(r => [r.id, r]));
  const lanes = division.settings.lanes;
  const mainScores = scoreStage(main, lanes);
  const final = finalStage(division);
  const finalScores = final ? scoreStage(final, lanes) : null;

  const rows: StandingRow[] = [];
  let position = 1;
  for (const group of overallRanking(division)) {
    // Nobody is "tied" before they have raced.
    const tied = group.racerIds.length > 1 && group.racerIds.some(id => (mainScores.get(id)?.races ?? 0) > 0);
    for (const id of group.racerIds) {
      const s = mainScores.get(id) ?? { points: 0, races: 0, times: [] };
      const fs = finalScores?.get(id);
      rows.push({
        racerId: id,
        racer: byId.get(id),
        position,
        points: s.points,
        races: s.races,
        bestTime: s.times.length ? Math.min(...s.times) : null,
        avgTime: s.times.length ? s.times.reduce((a, b) => a + b, 0) / s.times.length : null,
        finalist: !!fs,
        finalPoints: fs ? fs.points : null,
        tied,
        tiebreakPending: tied && !!group.pendingTiebreakId,
      });
    }
    position += group.racerIds.length;
  }
  return rows;
}

interface RelevantTie {
  group: RankGroup;
  startPosition: number;
  reason: 'award' | 'cutoff';
}

/** Undecided ties that matter: they touch a trophy place or straddle the winners-heat cutoff. */
function relevantTies(division: DivisionState): RelevantTie[] {
  const awardPlaces = Math.max(0, division.settings.awardPlaces);
  const cutoff = !finalStage(division) && division.pendingFinal ? division.pendingFinal.count : null;
  const out: RelevantTie[] = [];
  let pos = 1;
  for (const group of overallRanking(division)) {
    const size = group.racerIds.length;
    if (size > 1 && group.unresolvedStageId) {
      const last = pos + size - 1;
      if (cutoff !== null && last <= cutoff) {
        // Everyone in this tie makes the winners heat, which will decide their order.
      } else if (cutoff !== null && pos <= cutoff) {
        out.push({ group, startPosition: pos, reason: 'cutoff' });
      } else if (pos <= awardPlaces) {
        out.push({ group, startPosition: pos, reason: 'award' });
      }
    }
    pos += size;
  }
  return out;
}

/**
 * Ties that need a tiebreaker right now and do not have one yet.
 * A tie only counts once every heat of the stage that produced it has been run.
 */
export function findNeededTiebreaks(division: DivisionState): NeededTiebreak[] {
  const main = mainStage(division);
  if (!main || !isStageComplete(main)) {
    return [];
  }
  const needed: NeededTiebreak[] = [];
  for (const tie of relevantTies(division)) {
    const g = tie.group;
    if (g.pendingTiebreakId || !g.unresolvedStageId) {
      continue;
    }
    const stage = division.stages.find(s => s.id === g.unresolvedStageId);
    if (stage && isStageComplete(stage)) {
      needed.push({
        parentStageId: stage.id,
        racerIds: g.racerIds,
        startPosition: tie.startPosition,
        reason: tie.reason,
      });
    }
  }
  return needed;
}

/**
 * Tiebreakers that have not been raced and no longer decide anything (for example a result
 * was corrected and the tie went away, or a winners heat now decides those places).
 */
export function findObsoleteTiebreaks(division: DivisionState): Stage[] {
  const stillNeeded = new Set(
    relevantTies(division)
      .map(t => t.group.pendingTiebreakId)
      .filter((id): id is string => !!id),
  );
  return division.stages.filter(
    s => s.kind === 'tiebreak' && !s.heats.some(isHeatComplete) && !stillNeeded.has(s.id),
  );
}

/**
 * The top `count` cars for a winners heat, or null if a tie at the cutoff is not decided yet.
 */
export function selectFinalists(division: DivisionState, count: number): string[] | null {
  const main = mainStage(division);
  if (!main || !isStageComplete(main)) {
    return null;
  }
  const out: string[] = [];
  for (const g of rankWithinStage(division, main, main.racerIds)) {
    if (out.length >= count) {
      break;
    }
    if (out.length + g.racerIds.length > count && g.racerIds.length > 1) {
      return null; // tie straddles the cutoff
    }
    out.push(...g.racerIds);
  }
  return out.slice(0, count);
}

/** Depth of a tiebreaker chain (0 = tiebreaker of a main/final stage). */
export function tiebreakDepth(division: DivisionState, stage: Stage): number {
  let depth = 0;
  let parent = division.stages.find(s => s.id === stage.parentId);
  while (parent && parent.kind === 'tiebreak') {
    depth++;
    parent = division.stages.find(s => s.id === parent?.parentId);
  }
  return depth;
}

export function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
