import { enableProdMode, inject, provideAppInitializer, provideZoneChangeDetection } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideRouter, withComponentInputBinding, withHashLocation } from '@angular/router';

import { AppComponent } from './app/app.component';
import { APP_CONFIG } from './environments/environment';
import { RaceStore } from './app/core/services';
import { RegistrationComponent } from './app/registration/registration.component';
import { RaceComponent } from './app/race/race.component';
import { ResultsComponent } from './app/results/results.component';
import { SettingsComponent } from './app/settings/settings.component';

if (APP_CONFIG.production) {
  enableProdMode();
}

bootstrapApplication(AppComponent, {
  providers: [
    provideZoneChangeDetection(),
    provideAppInitializer(() => inject(RaceStore).init()),
    provideRouter(
      [
        { path: '', redirectTo: 'registration', pathMatch: 'full' },
        { path: 'registration', component: RegistrationComponent, title: 'Registration – Awana Grand Prix' },
        { path: 'race/:division', component: RaceComponent, title: 'Race – Awana Grand Prix' },
        { path: 'results', component: ResultsComponent, title: 'Results – Awana Grand Prix' },
        { path: 'settings', component: SettingsComponent, title: 'Settings & Timer – Awana Grand Prix' },
        { path: '**', redirectTo: 'registration' },
      ],
      withComponentInputBinding(),
      // file:// URLs in the packaged app need hash routing so a reload finds index.html.
      withHashLocation(),
    ),
  ],
}).catch(err => console.error(err));
