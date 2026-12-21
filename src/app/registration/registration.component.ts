import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { RaceStore } from '../core/services';
import { DIVISION_IDS, DivisionId, Racer } from '../core/race/models';
import { divisionRacers, planFor } from '../core/race/engine';
import { hasAnyResult } from '../core/race/standings';

interface EditState {
  id: string;
  carNumber: number;
  name: string;
  note: string;
  division: DivisionId;
  error: string | null;
}

@Component({
  selector: 'app-registration',
  templateUrl: './registration.component.html',
  styleUrls: ['./registration.component.scss'],
  imports: [FormsModule, RouterLink],
})
export class RegistrationComponent {
  protected readonly store = inject(RaceStore);
  private readonly nameInput = viewChild<ElementRef<HTMLInputElement>>('nameInput');

  protected readonly divisionIds = DIVISION_IDS;
  protected readonly division = signal<DivisionId>('tt');
  protected name = '';
  protected note = '';
  protected carNumber: number | null = null;
  protected readonly error = signal<string | null>(null);
  protected readonly lastAdded = signal<string | null>(null);
  protected readonly editing = signal<EditState | null>(null);
  protected filter = '';

  protected readonly lists = computed(() => {
    const ev = this.store.event();
    return DIVISION_IDS.map(id => {
      const racers = divisionRacers(ev.racers, id);
      const d = ev.divisions[id];
      return {
        id,
        settings: d.settings,
        racers,
        plan: planFor(d, racers.length),
        locked: hasAnyResult(d),
        shuffled: !!d.racerOrder,
      };
    });
  });

  constructor() {
    this.carNumber = this.store.nextCarNumber(this.division());
  }

  protected divisionName(id: DivisionId): string {
    return this.store.event().divisions[id].settings.name;
  }

  protected lanes(id: DivisionId): number {
    return this.store.event().divisions[id].settings.lanes;
  }

  protected setDivision(id: DivisionId): void {
    this.division.set(id);
    this.carNumber = this.store.nextCarNumber(id);
    this.error.set(null);
    this.focusName();
  }

  protected add(): void {
    const car = Number(this.carNumber);
    const err = this.store.addRacer(this.division(), car, this.name, this.note);
    this.error.set(err);
    if (err) {
      return;
    }
    this.lastAdded.set(`Added #${car} ${this.name.trim()} to ${this.divisionName(this.division())}.`);
    this.name = '';
    this.note = '';
    this.carNumber = this.store.nextCarNumber(this.division());
    this.focusName();
  }

  private focusName(): void {
    setTimeout(() => this.nameInput()?.nativeElement.focus());
  }

  protected visible(racers: Racer[]): Racer[] {
    const f = this.filter.trim().toLowerCase();
    if (!f) {
      return racers;
    }
    return racers.filter(r => r.name.toLowerCase().includes(f) || String(r.carNumber).includes(f) || (r.note ?? '').toLowerCase().includes(f));
  }

  protected shuffle(id: DivisionId): void {
    this.store.shuffleOrder(id);
  }

  protected useCarNumberOrder(id: DivisionId): void {
    this.store.useCarNumberOrder(id);
  }

  protected startEdit(r: Racer): void {
    this.editing.set({ id: r.id, carNumber: r.carNumber, name: r.name, note: r.note ?? '', division: r.division, error: null });
  }

  protected saveEdit(): void {
    const e = this.editing();
    if (!e) {
      return;
    }
    const err = this.store.updateRacer(e.id, {
      carNumber: Number(e.carNumber),
      name: e.name,
      note: e.note,
      division: e.division,
    });
    if (err) {
      this.editing.set({ ...e, error: err });
    } else {
      this.editing.set(null);
    }
  }

  protected cancelEdit(): void {
    this.editing.set(null);
  }

  protected remove(r: Racer): void {
    const raced = this.store.racerHasResults(r.id);
    const msg = raced
      ? `#${r.carNumber} ${r.name} already has race results.\n\nRemoving them takes them out of the standings. Their heats stay as they are (the race screen will offer to rebuild the schedule).\n\nRemove anyway?`
      : `Remove #${r.carNumber} ${r.name}?`;
    if (confirm(msg)) {
      this.store.removeRacer(r.id);
      if (this.editing()?.id === r.id) {
        this.editing.set(null);
      }
    }
  }
}
