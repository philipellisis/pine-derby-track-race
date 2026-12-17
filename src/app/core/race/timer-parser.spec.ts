import { isResultLine, parseTimerLine, placesForHeat } from './timer-parser';

describe('parseTimerLine', () => {
  it('reads the new (N1) format with place marks', () => {
    const r = parseTimerLine('A=3.001! B=3.002" C=3.003# D=3.004$ E=3.005% F=3.006&', 4);
    expect(r?.times).toEqual([3.001, 3.002, 3.003, 3.004]);
    expect(r?.places).toEqual([1, 2, 3, 4]);
  });

  it('uses the place marks even when they disagree with lane order', () => {
    const r = parseTimerLine('A=3.412$ B=3.101! C=3.250# D=3.200"', 4);
    expect(r?.places).toEqual([4, 1, 3, 2]);
  });

  it('reads the old (N0) format, where only the winner is marked, from the times', () => {
    const r = parseTimerLine('A=3.300 B=3.100! C=3.200 D=3.400', 4);
    expect(r?.places).toEqual([3, 1, 2, 4]);
  });

  it('keeps a tie as a tie', () => {
    const r = parseTimerLine('A=3.100! B=3.100! C=3.200# D=3.300$', 4);
    expect(r?.places).toEqual([1, 1, 3, 4]);
    const old = parseTimerLine('A=3.100 B=3.100 C=3.200 D=3.300', 4);
    expect(old?.places).toEqual([1, 1, 3, 4]);
  });

  it('treats a zero time as did-not-finish', () => {
    const r = parseTimerLine('A=3.100! B=0.000 C=3.200" D=3.300#', 4);
    expect(r?.places).toEqual([1, null, 2, 3]);
    expect(r?.times[1]).toBeNull();
  });

  it('handles typographic quote for second place', () => {
    const r = parseTimerLine('A=3.001! B=3.002\u201D C=3.003#', 3);
    expect(r?.places).toEqual([1, 2, 3]);
  });

  it('ignores lanes beyond the track', () => {
    const r = parseTimerLine('A=3.001! B=3.002" C=3.003# D=3.004$', 3);
    expect(r?.places).toEqual([1, 2, 3]);
  });

  it('ignores replies that are not results', () => {
    expect(isResultLine('K1 v2.1 SN 12345')).toBe(false);
    expect(parseTimerLine('1', 4)).toBeNull();
    expect(parseTimerLine('6 000011 0 0 0', 4)).toBeNull();
  });
});

describe('placesForHeat', () => {
  it('renumbers places around empty lanes', () => {
    // Lane B is empty, the timer still reported something for it.
    const r = parseTimerLine('A=3.3# B=3.1! C=3.2" D=3.4$', 4);
    expect(r).not.toBeNull();
    expect(placesForHeat(r!, [true, false, true, true])).toEqual([2, null, 1, 3]);
  });

  it('keeps ties when renumbering', () => {
    const r = parseTimerLine('A=3.1! B=3.1! C=3.3# D=3.2"', 4);
    expect(placesForHeat(r!, [true, true, true, false])).toEqual([1, 1, 3, null]);
  });
});
