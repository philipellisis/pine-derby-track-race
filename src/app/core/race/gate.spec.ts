import {
  INITIAL_GATE,
  gatePhase,
  isEcho,
  isGateClosedSignal,
  isUnsupportedReply,
  onGateReading,
  onResultLine,
  parseGateReply,
} from './gate';

describe('start gate', () => {
  it('reads the RG reply: 1 = closed, 0 = open', () => {
    expect(parseGateReply('1')).toBe('closed');
    expect(parseGateReply(' 0 ')).toBe('open');
    expect(parseGateReply('A=3.001!')).toBeNull();
    expect(parseGateReply('10')).toBeNull();
  });

  it('goes armed -> racing -> finished -> armed through a heat', () => {
    let s = onGateReading(INITIAL_GATE, 'closed', 1000);
    expect(gatePhase(s)).toBe('armed');

    s = onGateReading(s, 'open', 2000);
    expect(gatePhase(s)).toBe('racing');
    expect(s.raceStartedAt).toBe(2000);

    // Further "open" readings change nothing (the race clock keeps its start).
    expect(onGateReading(s, 'open', 2500)).toBe(s);

    s = onResultLine(s, 5000);
    expect(gatePhase(s)).toBe('finished');
    expect(s.raceStartedAt).toBe(2000);

    s = onGateReading(s, 'closed', 9000);
    expect(gatePhase(s)).toBe('armed');
    expect(s.raceStartedAt).toBeNull();
    expect(s.resultAt).toBeNull();
  });

  it('does not start the race clock if the gate was already open when first seen', () => {
    const s = onGateReading(INITIAL_GATE, 'open', 1000);
    expect(gatePhase(s)).toBe('gate-open');
    expect(gatePhase(onResultLine(s, 2000))).toBe('finished');
  });

  it('stays armed if results are forced with the gate closed', () => {
    const s = onGateReading(INITIAL_GATE, 'closed', 1000);
    expect(gatePhase(onResultLine(s, 2000))).toBe('armed');
  });

  it('starts out unknown', () => {
    expect(gatePhase(INITIAL_GATE)).toBe('unknown');
  });

  it('recognises the echo and the "not supported" reply of older K1 firmware', () => {
    // From a K1 version 1.09D: RG is echoed back, then answered with X.
    expect(isEcho('RG', 'RG')).toBe(true);
    expect(isEcho(' rg ', 'RG')).toBe(true);
    expect(isEcho('RV', 'RG')).toBe(false);
    expect(isUnsupportedReply('X')).toBe(true);
    expect(isUnsupportedReply('1')).toBe(false);
    expect(parseGateReply('X')).toBeNull();
  });

  it('works from the "@" alone on timers without RG: ready -> finished -> ready', () => {
    expect(isGateClosedSignal('@')).toBe(true);
    expect(isGateClosedSignal(' @ ')).toBe(true);
    expect(isGateClosedSignal('A=3.001! B=3.002"')).toBe(false);

    let s = onGateReading(INITIAL_GATE, 'closed', 1000);
    expect(gatePhase(s)).toBe('armed');
    // The gate opening is never seen, so the results move straight to finished.
    s = onResultLine(s, 4000, false);
    expect(gatePhase(s)).toBe('finished');
    expect(s.raceStartedAt).toBeNull();
    s = onGateReading(s, 'closed', 9000);
    expect(gatePhase(s)).toBe('armed');
  });
});
