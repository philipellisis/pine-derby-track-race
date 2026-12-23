import { Component, ElementRef, OnInit, computed, effect, inject, signal, viewChild } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ElectronService, RaceStore, SIMULATOR_PORT, TimerService } from '../core/services';
import { DIVISION_IDS, DivisionId, DivisionSettings, LineEnding } from '../core/race/models';
import { passOptions, planSchedule } from '../core/race/scheduler';
import { hasAnyResult } from '../core/race/standings';

interface QuickCommand {
  cmd: string;
  label: string;
  title: string;
}

@Component({
  selector: 'app-settings',
  templateUrl: './settings.component.html',
  styleUrls: ['./settings.component.scss'],
  imports: [FormsModule, DatePipe],
})
export class SettingsComponent implements OnInit {
  protected readonly store = inject(RaceStore);
  protected readonly timer = inject(TimerService);
  private readonly electron = inject(ElectronService);
  private readonly logBox = viewChild<ElementRef<HTMLElement>>('logBox');

  protected readonly SIMULATOR = SIMULATOR_PORT;
  protected readonly isElectron = this.electron.isElectron;
  protected selectedPort = '';
  protected command = '';
  protected readonly dataLocation = signal<string>('');
  protected readonly message = signal<string | null>(null);
  protected readonly lineEndings: LineEnding[] = ['CR', 'CRLF', 'LF', 'NONE'];

  protected readonly quickCommands: QuickCommand[] = [
    { cmd: 'RV', label: 'Version', title: 'RV: firmware version and serial number' },
    { cmd: 'RG', label: 'Start gate', title: 'RG: 1 = start switch closed, 0 = open' },
    { cmd: 'RM', label: 'Read mode', title: 'RM: lanes, masks, reverse, eliminator, format' },
    { cmd: 'RF', label: 'Features', title: 'RF: feature bits' },
    { cmd: 'MG', label: 'Unmask lanes', title: 'MG: clear all lane masks' },
    { cmd: 'RA', label: 'Force results', title: 'RA: end the race and send results now' },
    { cmd: 'N1', label: 'New format', title: 'N1: send place marks for every lane (recommended)' },
    { cmd: 'RE', label: 'Normal mode', title: 'RE: leave Eliminator mode' },
  ];

  protected readonly divisions = computed(() => {
    const ev = this.store.event();
    return DIVISION_IDS.map(id => {
      const d = ev.divisions[id];
      const cars = ev.racers.filter(r => r.division === id).length;
      const plan = planSchedule(cars, d.settings);
      return {
        id,
        settings: d.settings,
        started: hasAnyResult(d),
        cars,
        plan,
        /** Heats per pass: the step size of the possible heat counts. */
        step: Math.max(cars, d.settings.lanes),
        /** What automatic mode would pick without the maximum. */
        unlimited: planSchedule(cars, { ...d.settings, maxHeats: Number.MAX_SAFE_INTEGER }),
        options: passOptions(cars, d.settings.lanes),
        examples: [4, 8, 12, 20, 30, 40].map(n => ({ n, plan: planSchedule(n, d.settings) })),
      };
    });
  });

  constructor() {
    // Keep the console scrolled to the newest line.
    effect(() => {
      this.timer.log();
      const el = this.logBox()?.nativeElement;
      if (el) {
        setTimeout(() => (el.scrollTop = el.scrollHeight));
      }
    });
  }

  ngOnInit(): void {
    this.selectedPort = this.timer.status().path ?? this.store.event().timer.lastPort ?? '';
    if (this.timer.simulating()) {
      this.selectedPort = SIMULATOR_PORT;
    }
    void this.refresh();
    if (this.electron.api) {
      void this.electron.api.store.location().then(p => this.dataLocation.set(p));
    }
  }

  protected async refresh(): Promise<void> {
    await this.timer.refreshPorts();
    const ports = this.timer.ports();
    if (!this.selectedPort && ports.length) {
      // Prefer something that looks like a USB serial adapter.
      const usb = ports.find(p => /usb|serial|prolific|ftdi|ch34|cp210/i.test(`${p.manufacturer} ${p.friendlyName}`));
      this.selectedPort = (usb ?? ports[0]).path;
    }
  }

  protected async connect(): Promise<void> {
    if (this.selectedPort) {
      await this.timer.connect(this.selectedPort);
    }
  }

  protected async sendCommand(): Promise<void> {
    const cmd = this.command.trim();
    if (!cmd) {
      return;
    }
    this.command = '';
    await this.timer.send(cmd);
  }

  protected updateDivision(id: DivisionId, patch: Partial<DivisionSettings>): void {
    if (patch.useTimer) {
      // Only one group can use the timer at a time.
      for (const other of DIVISION_IDS) {
        if (other !== id && this.store.event().divisions[other].settings.useTimer) {
          this.store.updateDivisionSettings(other, { useTimer: false });
        }
      }
    }
    this.store.updateDivisionSettings(id, patch);
  }

  protected laneLabelsText(s: DivisionSettings): string {
    return s.laneLabels.join(', ');
  }

  protected setLaneLabels(id: DivisionId, text: string): void {
    const labels = text
      .split(',')
      .map(x => x.trim())
      .filter(Boolean);
    this.updateDivision(id, { laneLabels: labels });
  }

  protected async exportBackup(): Promise<void> {
    const r = await this.store.exportBackup();
    this.message.set(r.saved ? `Backup saved to ${r.path}` : null);
  }

  protected async importBackup(): Promise<void> {
    if (!confirm('Load a backup? Everything currently in the app is replaced by the backup.')) {
      return;
    }
    const msg = await this.store.importBackup();
    if (msg) {
      this.message.set(msg);
    }
  }

  /** Start gate status for the header, or null when there is nothing to show. */
  protected gateLabel(): string | null {
    switch (this.timer.phase()) {
      case 'armed':
        return 'Gate closed · ready';
      case 'racing':
        return 'Gate open · racing';
      case 'finished':
        return 'Gate open · race finished';
      case 'gate-open':
        return 'Gate open';
      case 'unknown':
        return 'Checking gate…';
      default:
        return null;
    }
  }

  protected setPollGate(on: boolean): void {
    this.store.updateTimerSettings({ pollGate: on });
    this.timer.resetGate();
  }

  protected clearResults(): void {
    if (confirm('Clear ALL race results for both groups? Registrations are kept and the schedules are rebuilt.')) {
      this.store.clearAllResults();
      this.message.set('Results cleared.');
    }
  }

  protected newEvent(): void {
    if (confirm('Start a new event? All racers and results are deleted (settings are kept). Export a backup first if you want to keep them.')) {
      this.store.newEvent(true);
      this.message.set('New event started.');
    }
  }

  protected openFolder(): void {
    void this.electron.api?.store.openFolder();
  }

  protected portDescription(p: { path: string; manufacturer?: string; friendlyName?: string }): string {
    const name = p.friendlyName || p.manufacturer;
    return name && !name.includes(p.path) ? `${p.path} – ${name}` : (name ?? p.path);
  }
}
