import { Component, HostListener, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { RaceStore, TimerService } from '../core/services';
import { DivisionId, Heat, LaneResult, Racer, Stage, laneLetter } from '../core/race/models';
import {
  allHeats,
  currentHeat,
  isScheduleOutOfDate,
  planFor,
  rosterChange,
} from '../core/race/engine';
import { finalStage, hasAnyResult, isHeatComplete, isStageComplete, mainStage, ordinal } from '../core/race/standings';
import { planSchedule } from '../core/race/scheduler';

interface DraftLane {
  place: number | null;
  dnf: boolean;
  time: number | null;
}

interface HeatRow {
  heat: Heat;
  number: number;
  complete: boolean;
  winner: string | null;
}

const LANE_COLORS: Record<string, string> = {
  red: '#e53935',
  green: '#2e9e44',
  blue: '#1e63d6',
  yellow: '#f2b705',
  orange: '#f57c00',
  purple: '#7b3fbf',
  white: '#9aa4b2',
  black: '#222',
  pink: '#e8509a',
  silver: '#9aa4b2',
  gold: '#c99700',
};

@Component({
  selector: 'app-race',
  templateUrl: './race.component.html',
  styleUrls: ['./race.component.scss'],
  imports: [FormsModule, RouterLink, DecimalPipe],
})
export class RaceComponent {
  protected readonly store = inject(RaceStore);
  protected readonly timer = inject(TimerService);

  /** Route parameter :division. */
  readonly division = input.required<DivisionId>();

  protected readonly laneLetter = laneLetter;
  protected readonly ordinal = ordinal;

  protected readonly state = computed(() => this.store.event().divisions[this.division()] ?? this.store.event().divisions.tt);
  protected readonly settings = computed(() => this.state().settings);
  protected readonly racersById = computed(() => new Map(this.store.event().racers.map(r => [r.id, r])));
  protected readonly registered = computed(() => this.store.event().racers.filter(r => r.division === this.division()).length);
  protected readonly standings = computed(() => this.store.standings(this.division()));
  protected readonly started = computed(() => hasAnyResult(this.state()));

  protected readonly stageRows = computed(() => {
    let n = 0;
    return this.state().stages.map(stage => ({
      stage,
      complete: isStageComplete(stage),
      heats: stage.heats.map<HeatRow>(heat => {
        n++;
        return { heat, number: n, complete: isHeatComplete(heat), winner: this.winnerOf(heat) };
      }),
    }));
  });

  protected readonly totalHeats = computed(() => allHeats(this.state()).length);
  protected readonly doneHeats = computed(() => allHeats(this.state()).filter(h => isHeatComplete(h.heat)).length);

  protected readonly current = computed(() => currentHeat(this.state()));
  protected readonly currentNumber = computed(() => {
    const cur = this.current();
    return cur ? allHeats(this.state()).findIndex(h => h.heat.id === cur.heat.id) + 1 : 0;
  });

  /** The next heat to stage after the one on the track. */
  protected readonly onDeck = computed(() => {
    const cur = this.current();
    const heats = allHeats(this.state());
    const start = cur ? heats.findIndex(h => h.heat.id === cur.heat.id) + 1 : 0;
    const next = heats.slice(start).find(h => !isHeatComplete(h.heat));
    return next ? { ...next, number: heats.indexOf(next) + 1 } : null;
  });

  protected readonly usesTimer = computed(() => this.settings().useTimer && this.timer.timerDivision() === this.division());
  protected readonly pendingForCurrent = computed(() => {
    const p = this.timer.pending();
    const cur = this.current();
    return p && cur && p.division === this.division() && p.heatId === cur.heat.id ? p : null;
  });

  protected readonly outOfDate = computed(
    () => this.started() && isScheduleOutOfDate(this.state(), this.store.event().racers, this.division()),
  );
  protected readonly roster = computed(() => rosterChange(this.state(), this.store.event().racers, this.division()));

  protected readonly main = computed(() => mainStage(this.state()));
  protected readonly final = computed(() => finalStage(this.state()));
  protected readonly mainComplete = computed(() => {
    const m = this.main();
    return !!m && isStageComplete(m);
  });
  protected readonly finalStarted = computed(() => !!this.final()?.heats.some(isHeatComplete));
  protected readonly openTiebreaks =computed(() => this.state().stages.filter(s => s.kind === 'tiebreak' && !isStageComplete(s)));
  protected readonly allDone = computed(() => this.totalHeats() > 0 && this.doneHeats() === this.totalHeats());

  // ---------------------------------------------------------- result entry

  /** What the draft is built from; only changes when the heat, its result or a timer result changes. */
  private readonly draftSource = computed(
    () => {
      const cur = this.current();
      const pending = this.pendingForCurrent();
      const lanes = pending?.lanes ?? cur?.heat.result?.lanes ?? null;
      return {
        key: JSON.stringify([cur?.heat.id, cur?.heat.lanes, lanes, pending?.receivedAt]),
        heat: cur?.heat ?? null,
        lanes,
        fromTimer: !!pending,
      };
    },
    { equal: (a, b) => a.key === b.key },
  );

  protected readonly draft = linkedSignal<DraftLane[]>(() => {
    const src = this.draftSource();
    if (!src.heat) {
      return [];
    }
    return src.heat.lanes.map((_, i) => ({
      place: src.lanes?.[i]?.place ?? null,
      dnf: !!src.lanes?.[i]?.dnf,
      time: src.lanes?.[i]?.time ?? null,
    }));
  });

  protected readonly draftFromTimer = linkedSignal(() => this.draftSource().fromTimer);

  protected readonly presentCount = computed(() => this.current()?.heat.lanes.filter(Boolean).length ?? 0);
  protected readonly placeChoices = computed(() => Array.from({ length: this.presentCount() }, (_, i) => i + 1));

  protected readonly draftProblem = computed<string | null>(() => {
    const cur = this.current();
    if (!cur) {
      return null;
    }
    const d = this.draft();
    const places: number[] = [];
    for (let i = 0; i < cur.heat.lanes.length; i++) {
      if (!cur.heat.lanes[i]) {
        continue;
      }
      if (!d[i] || (!d[i].dnf && d[i].place === null)) {
        return 'Give every car a place (or DNF).';
      }
      if (!d[i].dnf && d[i].place !== null) {
        places.push(d[i].place!);
      }
    }
    places.sort((a, b) => a - b);
    for (let k = 0; k < places.length; k++) {
      const ok = k === 0 ? places[k] === 1 : places[k] === places[k - 1] || places[k] === k + 1;
      if (!ok) {
        return 'Places should be 1, 2, 3… (cars that tie share a place: 1, 1, 3).';
      }
    }
    return null;
  });

  protected readonly hasTie = computed(() => {
    const places = this.draft()
      .filter(d => !d.dnf && d.place !== null)
      .map(d => d.place);
    return new Set(places).size !== places.length;
  });

  protected readonly draftDirty = computed(() => {
    const cur = this.current();
    if (!cur) {
      return false;
    }
    const saved = cur.heat.result?.lanes;
    return this.draft().some((d, i) => {
      const s = saved?.[i];
      return (s?.place ?? null) !== d.place || !!s?.dnf !== d.dnf;
    });
  });

  // ---------------------------------------------------------- winners heat form

  protected finalCount = signal(0);
  protected finalPasses = signal(1);
  protected readonly finalMessage = signal<string | null>(null);
  protected readonly finalPlan = computed(() => {
    const count = this.effectiveFinalCount();
    return planSchedule(count, { ...this.settings(), passesOverride: this.finalPasses() });
  });
  protected readonly effectiveFinalCount = computed(() => {
    const n = this.finalCount() || this.settings().lanes;
    return Math.max(2, Math.min(n, this.main()?.racerIds.length ?? 2));
  });

  protected readonly plan = computed(() => planFor(this.state(), this.registered()));

  // ---------------------------------------------------------- helpers for the template

  protected racer(id: string | null): Racer | undefined {
    return id ? this.racersById().get(id) : undefined;
  }

  protected carLabel(id: string | null): string {
    if (!id) {
      return '—';
    }
    const r = this.racer(id);
    return r ? `#${r.carNumber}` : '(removed)';
  }

  protected laneLabel(i: number): string {
    return this.settings().laneLabels[i] ?? String(i + 1);
  }

  protected laneColor(i: number): string | null {
    return LANE_COLORS[(this.settings().laneLabels[i] ?? '').trim().toLowerCase()] ?? null;
  }

  protected stageClass(stage: Stage): string {
    return stage.kind;
  }

  private winnerOf(heat: Heat): string | null {
    if (!heat.result) {
      return null;
    }
    const winners = heat.lanes.filter((id, i) => id && heat.result?.lanes[i]?.place === 1);
    return winners.length ? winners.map(id => this.carLabel(id)).join(' & ') : null;
  }

  protected isCurrent(heat: Heat): boolean {
    return this.current()?.heat.id === heat.id;
  }

  // ---------------------------------------------------------- actions

  protected selectHeat(heat: Heat): void {
    this.store.selectHeat(this.division(), heat.id);
  }

  protected goNextUnraced(): void {
    this.store.selectHeat(this.division(), null);
  }

  protected step(delta: number): void {
    const heats = allHeats(this.state());
    const idx = heats.findIndex(h => h.heat.id === this.current()?.heat.id);
    const target = heats[idx + delta];
    if (target) {
      this.store.selectHeat(this.division(), target.heat.id);
    }
  }

  protected setPlace(lane: number, place: number | null): void {
    this.draft.update(d => d.map((x, i) => (i === lane ? { ...x, place: x.place === place && !x.dnf ? null : place, dnf: false } : x)));
    this.draftFromTimer.set(false);
  }

  protected setDnf(lane: number): void {
    this.draft.update(d => d.map((x, i) => (i === lane ? { ...x, place: null, dnf: !x.dnf } : x)));
    this.draftFromTimer.set(false);
  }

  /** Keyboard / click-order entry: the next lane pressed gets the next place. */
  protected markNextFinisher(lane: number): void {
    const cur = this.current();
    if (!cur || !cur.heat.lanes[lane]) {
      return;
    }
    const d = this.draft();
    if (d[lane].place !== null || d[lane].dnf) {
      return;
    }
    const next = d.filter(x => x.place !== null).length + 1;
    this.setPlace(lane, next);
  }

  protected undoLastPlace(): void {
    const d = this.draft();
    let maxIdx = -1;
    d.forEach((x, i) => {
      if (x.place !== null && (maxIdx < 0 || x.place >= (d[maxIdx].place ?? 0))) {
        maxIdx = i;
      }
    });
    if (maxIdx >= 0) {
      this.setPlace(maxIdx, null);
    }
  }

  protected clearDraft(): void {
    this.draft.update(d => d.map(x => ({ ...x, place: null, dnf: false })));
    this.draftFromTimer.set(false);
  }

  protected save(): void {
    const cur = this.current();
    if (!cur || this.draftProblem()) {
      return;
    }
    const lanes: LaneResult[] = this.draft().map(d => ({ place: d.dnf ? null : d.place, dnf: d.dnf || undefined, time: d.time }));
    const fromTimer = this.draftFromTimer() || !!this.pendingForCurrent();
    this.store.recordResult(this.division(), cur.heat.id, lanes, fromTimer ? 'timer' : 'manual');
    this.timer.discardPending();
  }

  protected rerun(): void {
    const cur = this.current();
    if (cur?.heat.result && confirm(`Clear the result of heat ${this.currentNumber()} so it can be run again?`)) {
      this.store.clearResult(this.division(), cur.heat.id);
    }
  }

  protected regenerate(): void {
    const msg =
      'Rebuild the schedule from the current registrations?\n\nThis CLEARS ALL RESULTS for this group (including tiebreakers and the winners heat). ' +
      'You can export a backup first from Settings.';
    if (confirm(msg)) {
      this.store.regenerateSchedule(this.division());
    }
  }

  protected startFinal(): void {
    const outcome = this.store.requestFinal(this.division(), this.effectiveFinalCount(), this.finalPasses());
    if (outcome.status === 'not-ready') {
      this.finalMessage.set(outcome.reason);
    } else if (outcome.status === 'waiting-for-tiebreak') {
      this.finalMessage.set('There is a tie for the last spot. Run the tiebreaker heat first; the winners heat starts automatically after it.');
    } else {
      this.finalMessage.set(null);
    }
  }

  protected cancelFinal(): void {
    if (!confirm('Remove the winners heat?')) {
      return;
    }
    if (!this.store.cancelFinal(this.division())) {
      this.finalMessage.set('The winners heat has results, so it cannot be removed.');
    } else {
      this.finalMessage.set(null);
    }
  }

  protected tiebreakNames(stage: Stage): string {
    return stage.racerIds.map(id => {
      const r = this.racer(id);
      return r ? `#${r.carNumber} ${r.name}` : '(removed)';
    }).join(' vs ');
  }

  protected heatNumberOf(stage: Stage): number {
    const first = stage.heats[0];
    return first ? allHeats(this.state()).findIndex(h => h.heat.id === first.id) + 1 : 0;
  }

  @HostListener('document:keydown', ['$event'])
  protected onKey(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    if (target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) {
      return;
    }
    if (e.ctrlKey || e.altKey || e.metaKey) {
      return;
    }
    const lanes = this.settings().lanes;
    if (/^[1-9]$/.test(e.key) && Number(e.key) <= lanes) {
      this.markNextFinisher(Number(e.key) - 1);
      e.preventDefault();
    } else if (e.key === 'Enter') {
      if (target?.tagName === 'BUTTON' || target?.tagName === 'A') {
        return; // let the focused button handle Enter
      }
      this.save();
      e.preventDefault();
    } else if (e.key === 'Backspace') {
      this.undoLastPlace();
      e.preventDefault();
    } else if (e.key === 'Escape') {
      this.clearDraft();
    } else if (e.key === 'ArrowLeft') {
      this.step(-1);
    } else if (e.key === 'ArrowRight') {
      this.step(1);
    }
  }
}
