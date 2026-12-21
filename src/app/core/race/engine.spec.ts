import { DivisionState, LaneResult, Racer, createEmptyEvent } from './models';
import {
  allHeats,
  cancelFinal,
  isScheduleOutOfDate,
  nextHeat,
  recordResult,
  requestFinal,
  scheduleRacers,
  shuffleOrder,
  syncMainStage,
  useCarNumberOrder,
} from './engine';
import { computeStandings, finalStage, mainStage } from './standings';

function racers(n: number, division: 'tt' | 'sparks' = 'tt'): Racer[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `r${i + 1}`,
    division,
    carNumber: i + 1,
    name: `Racer ${i + 1}`,
    createdAt: 0,
  }));
}

function freshDivision(): DivisionState {
  return createEmptyEvent().divisions.tt;
}

/** Record every remaining heat, placing cars by a fixed "speed" (lower = faster). */
function runAll(division: DivisionState, speed: (racerId: string) => number): void {
  for (let guard = 0; guard < 500; guard++) {
    const next = nextHeat(division);
    if (!next) {
      return;
    }
    const present = next.heat.lanes
      .map((id, lane) => ({ id, lane }))
      .filter((x): x is { id: string; lane: number } => x.id !== null)
      .sort((a, b) => speed(a.id) - speed(b.id));
    const lanes: LaneResult[] = next.heat.lanes.map(() => ({ place: null }));
    let place = 0;
    let lastSpeed: number | null = null;
    present.forEach((x, k) => {
      const s = speed(x.id);
      if (s !== lastSpeed) {
        place = k + 1;
        lastSpeed = s;
      }
      lanes[x.lane] = { place };
    });
    recordResult(division, next.heat.id, lanes, 'manual');
  }
  throw new Error('runAll did not finish');
}

describe('engine', () => {
  it('builds and rebuilds the schedule as racers register', () => {
    const d = freshDivision();
    syncMainStage(d, racers(5), 'tt');
    expect(mainStage(d)?.heats.length).toBe(15); // 5 cars -> 3 passes (default: aim for 20 heats)
    syncMainStage(d, racers(13), 'tt');
    expect(mainStage(d)?.heats.length).toBe(26); // 13 cars -> 2 passes
    syncMainStage(d, racers(30), 'tt');
    expect(mainStage(d)?.heats.length).toBe(30); // 30 cars -> 1 pass
    syncMainStage(d, [], 'tt');
    expect(d.stages.length).toBe(0);
  });

  it('locks the schedule once results are recorded', () => {
    const d = freshDivision();
    syncMainStage(d, racers(8), 'tt');
    const first = nextHeat(d)!;
    recordResult(d, first.heat.id, [{ place: 1 }, { place: 2 }, { place: 3 }, { place: 4 }], 'manual');
    const before = mainStage(d)!.heats.length;
    expect(syncMainStage(d, racers(9), 'tt')).toBe(false);
    expect(mainStage(d)!.heats.length).toBe(before);
    expect(isScheduleOutOfDate(d, racers(9), 'tt')).toBe(true);
  });

  it('ranks by lowest total points', () => {
    const d = freshDivision();
    const list = racers(8);
    syncMainStage(d, list, 'tt');
    runAll(d, id => Number(id.slice(1))); // r1 fastest
    const standings = computeStandings(d, list);
    expect(standings.map(s => s.racerId).slice(0, 3)).toEqual(['r1', 'r2', 'r3']);
    expect(standings.every(s => s.races === 12)).toBe(true); // 8 cars: 3 times in each of 4 lanes
    expect(d.stages.filter(s => s.kind === 'tiebreak').length).toBe(0);
  });

  it('adds a tiebreaker for a tie in the trophy places, then uses it', () => {
    const d = freshDivision();
    const list = racers(4);
    syncMainStage(d, list, 'tt');
    // r1 and r2 always dead-heat for first. Run just the main heats.
    const main = mainStage(d)!;
    for (const heat of main.heats) {
      const ranked = heat.lanes.map(id => ({ r1: 1, r2: 1, r3: 3, r4: 4 })[id ?? ''] ?? null);
      recordResult(d, heat.id, ranked.map(p => ({ place: p })), 'manual');
    }
    const tiebreaks = d.stages.filter(s => s.kind === 'tiebreak');
    expect(tiebreaks.length).toBe(1);
    expect([...tiebreaks[0].racerIds].sort()).toEqual(['r1', 'r2']);
    expect(tiebreaks[0].heats.length).toBe(1);
    expect(nextHeat(d)?.stage.id).toBe(tiebreaks[0].id);
    const st = computeStandings(d, list);
    expect(st[0].tied).toBe(true);
    expect(st[0].tiebreakPending).toBe(true);

    // The tiebreak dead-heats again: a rerun is added with the cars in different lanes.
    const tbHeat = tiebreaks[0].heats[0];
    recordResult(d, tbHeat.id, tbHeat.lanes.map(id => ({ place: id ? 1 : null })), 'manual');
    const rerun = d.stages.filter(s => s.kind === 'tiebreak' && s.parentId === tiebreaks[0].id);
    expect(rerun.length).toBe(1);
    expect(rerun[0].heats[0].lanes).not.toEqual(tbHeat.lanes);
  });

  it('decides a tie with the tiebreaker result', () => {
    const d = freshDivision();
    const list = racers(4);
    syncMainStage(d, list, 'tt');
    let tiebreakRun = false;
    // Dead heat in the main heats; r2 wins the tiebreak.
    for (let guard = 0; guard < 100; guard++) {
      const next = nextHeat(d);
      if (!next) {
        break;
      }
      tiebreakRun ||= next.stage.kind === 'tiebreak';
      const speed: Record<string, number> =
        next.stage.kind === 'tiebreak' ? { r2: 1, r1: 2 } : { r1: 1, r2: 1, r3: 3, r4: 4 };
      const lanes = next.heat.lanes.map(id => (id ? { place: 0 } : { place: null }));
      const order = next.heat.lanes
        .map((id, lane) => ({ id, lane }))
        .filter((x): x is { id: string; lane: number } => !!x.id)
        .sort((a, b) => speed[a.id] - speed[b.id]);
      let place = 0;
      let last = -1;
      order.forEach((x, k) => {
        if (speed[x.id] !== last) {
          place = k + 1;
          last = speed[x.id];
        }
        lanes[x.lane] = { place };
      });
      recordResult(d, next.heat.id, lanes, 'manual');
    }
    expect(tiebreakRun).toBe(true);
    const st = computeStandings(d, list);
    expect(st.slice(0, 2).map(s => s.racerId)).toEqual(['r2', 'r1']);
    expect(st[0].position).toBe(1);
    expect(st[1].position).toBe(2);
    expect(st[0].tied).toBe(false);
  });

  it('ignores ties outside the trophy places', () => {
    const d = freshDivision();
    const list = racers(8);
    syncMainStage(d, list, 'tt');
    runAll(d, id => ({ r7: 7, r8: 7 })[id] ?? Number(id.slice(1)));
    expect(d.stages.filter(s => s.kind === 'tiebreak').length).toBe(0);
  });

  it('runs a winners heat with the top N and ranks them first', () => {
    const d = freshDivision();
    const list = racers(10);
    syncMainStage(d, list, 'tt');
    runAll(d, id => Number(id.slice(1)));
    expect(requestFinal(d, 4, 1)).toEqual({ status: 'created' });
    const final = finalStage(d)!;
    expect(final.racerIds).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(final.heats.length).toBe(4);
    // In the final, r4 turns out to be fastest.
    runAll(d, id => ({ r4: 0 })[id] ?? Number(id.slice(1)));
    const st = computeStandings(d, list);
    expect(st[0].racerId).toBe('r4');
    expect(st.slice(0, 4).every(s => s.finalist)).toBe(true);
    expect(st[4].racerId).toBe('r5');
    expect(st[4].position).toBe(5);
  });

  it('keeps finalists in race-heat order until the winners heat has been run', () => {
    const d = freshDivision();
    const list = racers(10);
    syncMainStage(d, list, 'tt');
    runAll(d, id => Number(id.slice(1)));
    requestFinal(d, 4, 1);
    const before = computeStandings(d, list);
    expect(before.slice(0, 4).map(s => [s.racerId, s.position, s.tied])).toEqual([
      ['r1', 1, false],
      ['r2', 2, false],
      ['r3', 3, false],
      ['r4', 4, false],
    ]);
    // Half way through the winners heat nothing gets a tiebreaker yet.
    const final = finalStage(d)!;
    const heat = final.heats[0];
    recordResult(d, heat.id, heat.lanes.map(() => ({ place: 1 })), 'manual'); // 4-way dead heat
    expect(d.stages.filter(s => s.kind === 'tiebreak').length).toBe(0);
    expect(computeStandings(d, list)[0].racerId).toBe('r1');
  });

  it('labels a race-heat tiebreaker without "(winners heat)"', () => {
    const d = freshDivision();
    const list = racers(4);
    syncMainStage(d, list, 'tt');
    for (const heat of mainStage(d)!.heats) {
      recordResult(d, heat.id, heat.lanes.map(id => ({ place: ({ r1: 1, r2: 1, r3: 3, r4: 4 })[id ?? ''] ?? null })), 'manual');
    }
    const tb = d.stages.find(s => s.kind === 'tiebreak')!;
    expect(tb.label).toBe('Tiebreaker for 1st–2nd place');
  });

  it('breaks a tie at the winners heat cutoff before starting it', () => {
    const d = freshDivision();
    d.settings.awardPlaces = 2; // so the 3rd/4th tie only matters for the cutoff
    const list = racers(4); // 4 cars on 4 lanes: everyone is in every heat
    syncMainStage(d, list, 'tt');
    // r3 and r4 dead-heat every time: tied for 3rd/4th.
    runAll(d, id => ({ r1: 1, r2: 2, r3: 3, r4: 3 })[id] ?? 9);
    expect(d.stages.filter(s => s.kind === 'tiebreak').length).toBe(0);
    expect(requestFinal(d, 3, 1)).toEqual({ status: 'waiting-for-tiebreak' });
    const tb = d.stages.find(s => s.kind === 'tiebreak')!;
    expect([...tb.racerIds].sort()).toEqual(['r3', 'r4']);
    expect(finalStage(d)).toBeUndefined();
    // r4 wins the tiebreak: the winners heat is created automatically with r4 in it.
    const heat = tb.heats[0];
    recordResult(d, heat.id, heat.lanes.map(id => (id === 'r4' ? { place: 1 } : id ? { place: 2 } : { place: null })), 'manual');
    expect(finalStage(d)?.racerIds).toEqual(['r1', 'r2', 'r4']);
  });

  it('drops an unraced tiebreaker when the winners heat will decide it', () => {
    const d = freshDivision();
    const list = racers(4);
    syncMainStage(d, list, 'tt');
    for (const heat of mainStage(d)!.heats) {
      recordResult(d, heat.id, heat.lanes.map(id => ({ place: ({ r1: 1, r2: 1, r3: 3, r4: 4 })[id ?? ''] ?? null })), 'manual');
    }
    expect(d.stages.filter(s => s.kind === 'tiebreak').length).toBe(1);
    expect(requestFinal(d, 3, 1)).toEqual({ status: 'created' });
    expect(d.stages.filter(s => s.kind === 'tiebreak').length).toBe(0);
    expect(finalStage(d)?.racerIds.sort()).toEqual(['r1', 'r2', 'r3']);
  });

  it('can cancel a winners heat that has not started', () => {
    const d = freshDivision();
    const list = racers(6);
    syncMainStage(d, list, 'tt');
    runAll(d, id => Number(id.slice(1)));
    requestFinal(d, 3, 1);
    expect(finalStage(d)).toBeDefined();
    expect(cancelFinal(d)).toBe(true);
    expect(finalStage(d)).toBeUndefined();
  });

  it('treats DNF as last place on the track', () => {
    const d = freshDivision();
    const list = racers(4);
    syncMainStage(d, list, 'tt');
    const first = allHeats(d)[0];
    recordResult(d, first.heat.id, [{ place: 1 }, { place: null, dnf: true }, { place: 2 }, { place: 3 }], 'manual');
    const dnfRacer = first.heat.lanes[1]!;
    const st = computeStandings(d, list);
    expect(st.find(s => s.racerId === dnfRacer)?.points).toBe(4);
  });

  describe('shuffled race order', () => {
    /** Repeatable random numbers for the tests. */
    function seeded(seed: number): () => number {
      let x = seed;
      return () => {
        x = (x * 1103515245 + 12345) % 2147483648;
        return x / 2147483648;
      };
    }

    it('builds the schedule in the shuffled order and can go back to car-number order', () => {
      const d = freshDivision();
      const list = racers(12);
      syncMainStage(d, list, 'tt');
      const byCar = mainStage(d)!.racerIds;
      expect(byCar).toEqual(list.map(r => r.id));

      expect(shuffleOrder(d, list, 'tt', seeded(7))).toBe(true);
      const shuffled = mainStage(d)!.racerIds;
      expect(shuffled).toEqual(d.racerOrder);
      expect([...shuffled].sort()).toEqual([...byCar].sort());
      expect(shuffled).not.toEqual(byCar);
      // Nothing changes on a later sync: the order is kept.
      expect(syncMainStage(d, list, 'tt')).toBe(false);
      expect(isScheduleOutOfDate(d, list, 'tt')).toBe(false);

      expect(useCarNumberOrder(d, list, 'tt')).toBe(true);
      expect(d.racerOrder).toBeNull();
      expect(mainStage(d)!.racerIds).toEqual(byCar);
    });

    it('puts late registrations in the order and drops removed cars', () => {
      const d = freshDivision();
      const list = racers(10);
      syncMainStage(d, list, 'tt');
      shuffleOrder(d, list, 'tt', seeded(3));
      const before = [...d.racerOrder!];

      const changed = [...list.filter(r => r.id !== before[4]), ...racers(13).slice(10)];
      syncMainStage(d, changed, 'tt', seeded(11));
      const after = d.racerOrder!;
      expect(after.length).toBe(12);
      expect(after).not.toContain(before[4]);
      expect(after).toEqual(expect.arrayContaining(['r11', 'r12', 'r13']));
      // The cars that were already there keep their order.
      expect(after.filter(id => before.includes(id))).toEqual(before.filter(id => id !== before[4]));
      expect(mainStage(d)!.racerIds).toEqual(after);
      expect(scheduleRacers(d, changed, 'tt').map(r => r.id)).toEqual(after);
    });

    it('cannot shuffle once racing has started', () => {
      const d = freshDivision();
      const list = racers(8);
      syncMainStage(d, list, 'tt');
      const first = nextHeat(d)!;
      recordResult(d, first.heat.id, [{ place: 1 }, { place: 2 }, { place: 3 }, { place: 4 }], 'manual');
      const ids = mainStage(d)!.racerIds;
      expect(shuffleOrder(d, list, 'tt')).toBe(false);
      expect(d.racerOrder).toBeNull();
      expect(mainStage(d)!.racerIds).toEqual(ids);
    });
  });
});
