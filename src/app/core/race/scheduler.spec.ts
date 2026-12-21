import { generateRotationSchedule, passOptions, planSchedule, tiebreakHeatLanes } from './scheduler';

const settings = (lanes: number) => ({ lanes, minHeats: 12, maxHeats: 40, passesOverride: 0 });

function ids(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `car${i + 1}`);
}

describe('planSchedule', () => {
  it('runs nothing with no cars', () => {
    expect(planSchedule(0, settings(4)).heats).toBe(0);
  });

  it('gives small groups extra passes so they still race a good amount', () => {
    expect(planSchedule(4, settings(4))).toMatchObject({ passes: 3, heats: 12, racesPerCar: 12 });
    expect(planSchedule(6, settings(4))).toMatchObject({ passes: 2, heats: 12, racesPerCar: 8 });
    expect(planSchedule(3, settings(3))).toMatchObject({ passes: 3, heats: 9, racesPerCar: 9 });
    expect(planSchedule(2, settings(4))).toMatchObject({ passes: 3, heats: 12, emptyLanesPerHeat: 2 });
  });

  it('keeps large groups to one pass (one heat per car)', () => {
    expect(planSchedule(20, settings(4))).toMatchObject({ passes: 1, heats: 20, racesPerCar: 4 });
    expect(planSchedule(40, settings(4))).toMatchObject({ passes: 1, heats: 40, racesPerCar: 4 });
    expect(planSchedule(40, settings(3))).toMatchObject({ passes: 1, heats: 40, racesPerCar: 3 });
  });

  it('never goes over the maximum when it has a choice', () => {
    for (let n = 1; n <= 45; n++) {
      const plan = planSchedule(n, settings(4));
      expect(plan.passes).toBeGreaterThanOrEqual(1);
      if (plan.passes > 1) {
        expect(plan.heats).toBeLessThanOrEqual(40);
      }
    }
  });

  it('picks the heat count closest to the target, and says when the maximum holds it back', () => {
    const sparks = (minHeats: number, maxHeats: number) => planSchedule(22, { lanes: 3, minHeats, maxHeats, passesOverride: 0 });
    expect(sparks(30, 60).heats).toBe(22); // 22 is closer to 30 than 44
    expect(sparks(40, 60).heats).toBe(44);
    expect(sparks(40, 40)).toMatchObject({ heats: 22, limitedByMax: true });
    expect(sparks(20, 40)).toMatchObject({ heats: 22, limitedByMax: false });
  });

  it('lists the possible schedules for a group', () => {
    expect(passOptions(22, 3).map(p => p.heats)).toEqual([22, 44, 66, 88]);
    expect(passOptions(22, 3).map(p => p.racesPerCar)).toEqual([3, 6, 9, 12]);
    expect(passOptions(0, 3)).toEqual([]);
  });

  it('respects a manual pass count', () => {
    expect(planSchedule(20, { ...settings(4), passesOverride: 2 })).toMatchObject({ passes: 2, heats: 40 });
  });
});

describe('generateRotationSchedule', () => {
  for (const lanes of [3, 4]) {
    for (const passes of [1, 2, 3]) {
      it(`${lanes} lanes, ${passes} pass(es): every car runs every lane equally, no car twice in a heat`, () => {
        for (let n = 1; n <= 42; n++) {
          const heats = generateRotationSchedule(ids(n), lanes, passes);
          expect(heats.length).toBe(passes * Math.max(n, lanes));
          const laneCounts = new Map<string, number[]>();
          for (const heat of heats) {
            expect(heat.length).toBe(lanes);
            const present = heat.filter((x): x is string => x !== null);
            expect(new Set(present).size).toBe(present.length);
            heat.forEach((car, lane) => {
              if (car) {
                const counts = laneCounts.get(car) ?? new Array<number>(lanes).fill(0);
                counts[lane]++;
                laneCounts.set(car, counts);
              }
            });
          }
          expect(laneCounts.size).toBe(n);
          for (const counts of laneCounts.values()) {
            expect(counts).toEqual(new Array<number>(lanes).fill(passes));
          }
        }
      });
    }
  }

  function maxMeetings(heats: (string | null)[][]): number {
    const meet = new Map<string, number>();
    for (const heat of heats) {
      const present = heat.filter((x): x is string => x !== null).sort();
      for (let i = 0; i < present.length; i++) {
        for (let j = i + 1; j < present.length; j++) {
          const key = `${present[i]}|${present[j]}`;
          meet.set(key, (meet.get(key) ?? 0) + 1);
        }
      }
    }
    return Math.max(0, ...meet.values());
  }

  it('4 lanes: with 13+ cars no two cars meet more than once in a pass', () => {
    for (let n = 13; n <= 40; n++) {
      expect(maxMeetings(generateRotationSchedule(ids(n), 4, 1))).toBe(1);
    }
  });

  it('3 lanes: with 7+ cars no two cars meet more than once in a pass', () => {
    for (let n = 7; n <= 40; n++) {
      expect(maxMeetings(generateRotationSchedule(ids(n), 3, 1))).toBe(1);
    }
  });

  it('avoids back-to-back heats for the same car when the group is big enough', () => {
    for (const n of [16, 20, 30, 40]) {
      const heats = generateRotationSchedule(ids(n), 4, 1);
      for (let h = 1; h < heats.length; h++) {
        const prev = new Set(heats[h - 1]);
        expect(heats[h].some(c => c !== null && prev.has(c))).toBe(false);
      }
    }
  });

  it('is repeatable', () => {
    expect(generateRotationSchedule(ids(17), 4, 2)).toEqual(generateRotationSchedule(ids(17), 4, 2));
  });
});

describe('tiebreakHeatLanes', () => {
  it('centers a 2-car tiebreak on a 4 lane track', () => {
    expect(tiebreakHeatLanes(['a', 'b'], 4, 0)).toEqual([null, 'a', 'b', null]);
  });

  it('moves cars to different lanes on a rerun', () => {
    const first = tiebreakHeatLanes(['a', 'b'], 4, 0);
    const rerun = tiebreakHeatLanes(['a', 'b'], 4, 1);
    expect(rerun.indexOf('a')).not.toBe(first.indexOf('a'));
    expect(rerun.filter(Boolean).length).toBe(2);
  });
});
