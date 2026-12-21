import { Injectable, computed, inject, signal } from '@angular/core';
import { ElectronService } from './electron/electron.service';
import {
  DIVISION_IDS,
  DivisionId,
  DivisionSettings,
  DivisionState,
  EventData,
  LaneResult,
  Racer,
  TimerSettings,
  createEmptyEvent,
  laneLetter,
  newId,
  normalizeEvent,
} from '../race/models';
import * as engine from '../race/engine';
import { computeStandings, hasAnyResult, StandingRow } from '../race/standings';

const SAVE_DEBOUNCE_MS = 150;

/**
 * Single source of truth for the event. Every change goes through update(), which works on a copy,
 * keeps the schedules in step with registration, and saves to disk.
 */
@Injectable({ providedIn: 'root' })
export class RaceStore {
  private readonly electron = inject(ElectronService);

  readonly event = signal<EventData>(createEmptyEvent());
  readonly loaded = signal(false);
  readonly saveError = signal<string | null>(null);
  readonly lastSavedAt = signal<number | null>(null);

  readonly racers = computed(() => this.event().racers);

  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  async init(): Promise<void> {
    try {
      const text = await this.electron.loadData();
      const data = text ? normalizeEvent(JSON.parse(text)) : createEmptyEvent();
      for (const id of DIVISION_IDS) {
        engine.syncMainStage(data.divisions[id], data.racers, id);
      }
      this.event.set(data);
    } catch (e) {
      console.error('Could not load the saved race data', e);
      this.saveError.set(`Could not read the saved data: ${String(e)}. Starting with an empty event; the old file is untouched until you make a change.`);
    } finally {
      this.loaded.set(true);
    }
  }

  division(id: DivisionId): DivisionState {
    return this.event().divisions[id];
  }

  standings(id: DivisionId): StandingRow[] {
    const ev = this.event();
    return computeStandings(ev.divisions[id], ev.racers);
  }

  divisionRacers(id: DivisionId): Racer[] {
    return engine.divisionRacers(this.event().racers, id);
  }

  /** Apply a change to a copy of the event, then publish and save it. */
  update(mutator: (draft: EventData) => void): void {
    const draft = structuredClone(this.event());
    mutator(draft);
    for (const id of DIVISION_IDS) {
      engine.syncMainStage(draft.divisions[id], draft.racers, id);
    }
    draft.updatedAt = Date.now();
    this.event.set(draft);
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => void this.saveNow(), SAVE_DEBOUNCE_MS);
  }

  async saveNow(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      await this.electron.saveData(JSON.stringify(this.event(), null, 1));
      this.saveError.set(null);
      this.lastSavedAt.set(Date.now());
    } catch (e) {
      this.saveError.set(`Saving failed: ${String(e)}`);
    }
  }

  // ---------------------------------------------------------------- registration

  nextCarNumber(division: DivisionId): number {
    const used = this.event().racers.filter(r => r.division === division).map(r => r.carNumber);
    return used.length ? Math.max(...used) + 1 : 1;
  }

  /** @returns an error message, or null when the racer was added. */
  addRacer(division: DivisionId, carNumber: number, name: string, note = ''): string | null {
    const error = this.validateRacer(division, carNumber, name, null);
    if (error) {
      return error;
    }
    this.update(ev => {
      ev.racers.push({
        id: newId('r'),
        division,
        carNumber,
        name: name.trim(),
        note: note.trim() || undefined,
        createdAt: Date.now(),
      });
    });
    return null;
  }

  updateRacer(id: string, patch: Partial<Pick<Racer, 'carNumber' | 'name' | 'note' | 'division'>>): string | null {
    const current = this.event().racers.find(r => r.id === id);
    if (!current) {
      return 'Racer not found.';
    }
    const next = { ...current, ...patch };
    const error = this.validateRacer(next.division, next.carNumber, next.name, id);
    if (error) {
      return error;
    }
    this.update(ev => {
      const r = ev.racers.find(x => x.id === id);
      if (r) {
        r.carNumber = next.carNumber;
        r.name = next.name.trim();
        r.note = next.note?.trim() || undefined;
        r.division = next.division;
      }
    });
    return null;
  }

  removeRacer(id: string): void {
    this.update(ev => {
      ev.racers = ev.racers.filter(r => r.id !== id);
    });
  }

  /** Put a group in a random race order. Only before racing starts. */
  shuffleOrder(division: DivisionId): void {
    this.update(ev => engine.shuffleOrder(ev.divisions[division], ev.racers, division));
  }

  /** Put a group back in car-number order. Only before racing starts. */
  useCarNumberOrder(division: DivisionId): void {
    this.update(ev => engine.useCarNumberOrder(ev.divisions[division], ev.racers, division));
  }

  racerHasResults(id: string): boolean {
    const racer = this.event().racers.find(r => r.id === id);
    return !!racer && engine.racerHasResults(this.event().divisions[racer.division], id);
  }

  validateRacer(division: DivisionId, carNumber: number, name: string, ignoreId: string | null): string | null {
    if (!name.trim()) {
      return 'Enter the racer’s name.';
    }
    if (!Number.isInteger(carNumber) || carNumber < 1 || carNumber > 9999) {
      return 'Car number must be a whole number from 1 to 9999.';
    }
    const clash = this.event().racers.find(r => r.division === division && r.carNumber === carNumber && r.id !== ignoreId);
    if (clash) {
      return `Car #${carNumber} is already registered to ${clash.name}.`;
    }
    return null;
  }

  // ---------------------------------------------------------------- racing

  recordResult(division: DivisionId, heatId: string, lanes: LaneResult[], source: 'manual' | 'timer'): void {
    this.update(ev => {
      const d = ev.divisions[division];
      engine.recordResult(d, heatId, lanes, source);
      d.selectedHeatId = null; // move on to the next heat
    });
  }

  clearResult(division: DivisionId, heatId: string): void {
    this.update(ev => {
      const d = ev.divisions[division];
      engine.clearResult(d, heatId);
      d.selectedHeatId = heatId;
    });
  }

  selectHeat(division: DivisionId, heatId: string | null): void {
    this.update(ev => {
      ev.divisions[division].selectedHeatId = heatId;
    });
  }

  regenerateSchedule(division: DivisionId): void {
    this.update(ev => engine.regenerateSchedule(ev.divisions[division], ev.racers, division));
  }

  requestFinal(division: DivisionId, count: number, passes: number): engine.FinalRequestOutcome {
    let outcome: engine.FinalRequestOutcome = { status: 'not-ready', reason: '' };
    this.update(ev => {
      outcome = engine.requestFinal(ev.divisions[division], count, passes);
    });
    return outcome;
  }

  cancelFinal(division: DivisionId): boolean {
    let ok = false;
    this.update(ev => {
      ok = engine.cancelFinal(ev.divisions[division]);
    });
    return ok;
  }

  // ---------------------------------------------------------------- settings

  updateDivisionSettings(division: DivisionId, patch: Partial<DivisionSettings>): void {
    this.update(ev => {
      const s = ev.divisions[division].settings;
      if (hasAnyResult(ev.divisions[division])) {
        // The heats already raced were built for this many lanes.
        delete patch.lanes;
      }
      Object.assign(s, patch);
      s.lanes = clampInt(s.lanes, 2, 8);
      s.awardPlaces = clampInt(s.awardPlaces, 0, 20);
      s.minHeats = clampInt(s.minHeats, 1, 500);
      s.maxHeats = clampInt(s.maxHeats, 1, 500);
      s.passesOverride = clampInt(s.passesOverride, 0, 6);
      while (s.laneLabels.length < s.lanes) {
        s.laneLabels.push(String(s.laneLabels.length + 1));
      }
      s.laneLabels = s.laneLabels.slice(0, s.lanes);
      engine.afterResultsChanged(ev.divisions[division]);
    });
  }

  updateTimerSettings(patch: Partial<TimerSettings>): void {
    this.update(ev => Object.assign(ev.timer, patch));
  }

  setEventName(name: string): void {
    this.update(ev => {
      ev.eventName = name;
    });
  }

  // ---------------------------------------------------------------- data

  async exportBackup(): Promise<{ saved: boolean; path?: string }> {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    return this.electron.exportFile(`grand-prix-backup-${stamp}.json`, JSON.stringify(this.event(), null, 1), [
      { name: 'Grand Prix backup', extensions: ['json'] },
    ]);
  }

  /** @returns a message for the user, or null if they cancelled. */
  async importBackup(): Promise<string | null> {
    const file = await this.electron.importFile([{ name: 'Grand Prix backup', extensions: ['json'] }]);
    if (!file) {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(file.content);
    } catch {
      return 'That file is not a Grand Prix backup (it is not valid JSON).';
    }
    const data = normalizeEvent(parsed);
    this.update(ev => Object.assign(ev, data));
    return `Loaded ${data.racers.length} racers from ${file.path}.`;
  }

  clearAllResults(): void {
    this.update(ev => {
      for (const id of DIVISION_IDS) {
        engine.regenerateSchedule(ev.divisions[id], ev.racers, id);
      }
    });
  }

  newEvent(keepSettings: boolean): void {
    this.update(ev => {
      const fresh = createEmptyEvent();
      if (keepSettings) {
        for (const id of DIVISION_IDS) {
          fresh.divisions[id].settings = ev.divisions[id].settings;
        }
        fresh.timer = ev.timer;
      }
      Object.assign(ev, fresh);
    });
  }

  resultsCsv(division: DivisionId): string {
    const ev = this.event();
    const d = ev.divisions[division];
    const rows: (string | number)[][] = [];
    rows.push(['Position', 'Car', 'Name', 'Note', 'Points', 'Races', 'Winners heat points', 'Best time', 'Average time', 'Status']);
    for (const s of this.standings(division)) {
      rows.push([
        s.position,
        s.racer?.carNumber ?? '',
        s.racer?.name ?? '(removed)',
        s.racer?.note ?? '',
        s.points,
        s.races,
        s.finalPoints ?? '',
        s.bestTime?.toFixed(4) ?? '',
        s.avgTime?.toFixed(4) ?? '',
        s.tied ? (s.tiebreakPending ? 'Tied - tiebreaker pending' : 'Tied') : '',
      ]);
    }
    rows.push([]);
    rows.push(['Heat', 'Stage', ...Array.from({ length: d.settings.lanes }, (_, i) => `Lane ${d.settings.laneLabels[i]} (${laneLetter(i)})`)]);
    const byId = new Map(ev.racers.map(r => [r.id, r]));
    let n = 0;
    for (const stage of d.stages) {
      for (const heat of stage.heats) {
        n++;
        rows.push([
          n,
          stage.label,
          ...heat.lanes.map((id, i) => {
            if (!id) {
              return '';
            }
            const r = byId.get(id);
            const lr = heat.result?.lanes[i];
            const res = !lr ? '' : lr.dnf ? ' DNF' : lr.place ? ` P${lr.place}` : '';
            const time = lr?.time ? ` ${lr.time.toFixed(4)}s` : '';
            return `#${r?.carNumber ?? '?'} ${r?.name ?? ''}${res}${time}`;
          }),
        ]);
      }
    }
    return rows.map(r => r.map(csvCell).join(',')).join('\r\n');
  }

  async exportResultsCsv(division: DivisionId): Promise<{ saved: boolean; path?: string }> {
    const name = this.event().divisions[division].settings.name.replace(/[^a-z0-9]+/gi, '-');
    return this.electron.exportFile(`${name}-results.csv`, this.resultsCsv(division), [{ name: 'CSV', extensions: ['csv'] }]);
  }
}

function clampInt(v: number, min: number, max: number): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
