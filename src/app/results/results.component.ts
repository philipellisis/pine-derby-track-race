import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { RaceStore } from '../core/services';
import { DIVISION_IDS, DivisionId } from '../core/race/models';
import { allHeats } from '../core/race/engine';
import { finalStage, isHeatComplete, ordinal } from '../core/race/standings';

@Component({
  selector: 'app-results',
  templateUrl: './results.component.html',
  styleUrls: ['./results.component.scss'],
  imports: [RouterLink, DecimalPipe],
})
export class ResultsComponent {
  protected readonly store = inject(RaceStore);
  protected readonly ordinal = ordinal;
  protected readonly message = signal<string | null>(null);

  protected readonly divisions = computed(() => {
    const ev = this.store.event();
    return DIVISION_IDS.map(id => {
      const d = ev.divisions[id];
      const heats = allHeats(d);
      const done = heats.filter(h => isHeatComplete(h.heat)).length;
      const standings = this.store.standings(id);
      return {
        id,
        settings: d.settings,
        standings,
        podium: standings.filter(s => s.position <= d.settings.awardPlaces && s.races > 0),
        total: heats.length,
        done,
        complete: heats.length > 0 && done === heats.length,
        hasFinal: !!finalStage(d),
        hasTimes: standings.some(s => s.bestTime !== null),
      };
    });
  });

  protected print(): void {
    window.print();
  }

  protected async exportCsv(id: DivisionId): Promise<void> {
    const r = await this.store.exportResultsCsv(id);
    this.message.set(r.saved ? `Saved ${r.path}` : null);
  }
}
