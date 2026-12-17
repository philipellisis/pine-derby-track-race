import { Component, computed, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { RaceStore, TimerService } from './core/services';
import { DIVISION_IDS } from './core/race/models';

@Component({
  selector: 'app-root',
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.scss'],
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
})
export class AppComponent {
  protected readonly store = inject(RaceStore);
  protected readonly timer = inject(TimerService);

  protected readonly divisions = computed(() => {
    const ev = this.store.event();
    return DIVISION_IDS.map(id => ({
      id,
      name: ev.divisions[id].settings.name,
      lanes: ev.divisions[id].settings.lanes,
      count: ev.racers.filter(r => r.division === id).length,
    }));
  });

  protected readonly timerVisible = computed(() => this.timer.timerDivision() !== null);
}
