import { TestBed } from '@angular/core/testing';
import { TimerService } from './timer.service';

describe('TimerService with an older K1 (no RG, sends "@" when the gate closes)', () => {
  function setup(): TimerService {
    const timer = TestBed.inject(TimerService);
    timer.simulating.set(true); // "connected"
    return timer;
  }

  /** As if the gate polling had just sent RG. */
  function pollSent(timer: TimerService): void {
    timer['gateRequest'] = { sentAt: Date.now(), quiet: true };
  }

  it('turns RG off on the "X" reply, then follows the gate from "@" and the results', () => {
    const timer = setup();
    expect(timer.phase()).toBe('unknown');

    // What a K1 1.09D sends back for RG: the echo, then X. Neither goes in the log.
    pollSent(timer);
    timer.handleLine('RG');
    timer.handleLine('X');
    expect(timer.gateSupported()).toBe(false);
    expect(timer.gatePolled()).toBe(false);
    expect(timer.phase()).toBe('no-gate');
    expect(timer.log().map(e => e.text)).toEqual([expect.stringContaining('does not support it')]);

    // A second X (a poll that was already on its way) does not log the message again.
    pollSent(timer);
    timer.handleLine('X');
    expect(timer.log().length).toBe(1);

    timer.handleLine('@');
    expect(timer.phase()).toBe('armed');

    timer.handleLine('A=3.0496! B=3.3068" C=3.3571# D=3.4157$');
    expect(timer.phase()).toBe('finished');

    timer.handleLine('@');
    expect(timer.phase()).toBe('armed');
  });

  it('stops polling once RG is known not to work', () => {
    const timer = setup();
    pollSent(timer);
    timer.handleLine('X');
    timer.handleLine('@');
    timer['lastGatePollAt'] = 0;
    timer['gateTick']();
    expect(timer['gateRequest']).toBeNull();
  });
});
