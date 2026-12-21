# Awana Grand Prix

Desktop app (Angular 22 + Electron 45) for running an Awana Grand Prix:

- **Registration** of T&T cars (4-lane wooden track) and Sparks cars (3-lane Hot Wheels track) on one screen.
- **Automatic heat schedules** that rebuild as cars are registered, sized to the number of cars.
- **Race screens**, one per group, for entering results by hand or from the **Micro Wizard K1 timer** over its serial port.
- **Automatic tiebreaker heats** when a tie affects a trophy place.
- An optional **winners heat** with the top N cars.
- **Results** page (print / CSV export). Everything autosaves to disk after every change.

Built on the [angular-electron](https://github.com/belnadris/angular-electron) template. The serial set-up follows the
PinOne Config Tool (main-process `serialport`, `ipcMain.handle`, a `contextBridge` preload).

## Running it

```bash
npm install          # also builds the serialport native module for Electron
npm start            # development: Angular dev server + Electron with hot reload
npm run electron:build   # makes release/awana-grand-prix.exe (portable, no install needed)
```

Node 22 or 24 is required (see `package.json` engines).

## Race day

1. **Registration.** Pick the group (T&T or Sparks), type the name, check the car number (it fills in the next free
   number), press Enter. The lists show how many heats each group will run.
2. **Settings & timer.** Choose the timer's COM port (the USB serial adapter) and press **Connect**. The log should show
   the timer's reply to `RV` (its version). Use **Simulator** to rehearse without the track.
3. **T&T race / Sparks race.** The screen shows the heat on the track (big car numbers per lane) and the heat
   **on deck**, so the next cars can be staged.
   - With the timer: drop the gate; the places and times appear; check them and press **Save result** (or turn on
     *Save timer results automatically*). **Force results** sends `RA` when a car stops on the track.
   - By hand: click the place buttons, or press the lane numbers in finishing order (e.g. `3 1 2`) then `Enter`.
     `Backspace` undoes, `←`/`→` move between heats. DNF counts as last place.
   - To fix a heat, click it in the list on the left, change the places and press **Update result**, or **Re-run heat**.
4. When the heats are done, ties for trophy places get a **tiebreaker heat** automatically. Optionally start a
   **winners heat** with the top N cars.
5. **Results** shows the podium and full standings for both groups; print it or export CSV.

## How heats are scheduled

Each group uses a rotation chart, the same idea as the old Pine3n/Pine4 spreadsheets: in every *pass*, each car runs
exactly once in every lane, so no car gets a lucky lane. The lane offsets are chosen by searching for the set that
spreads the match-ups most evenly. With 13 or more cars on 4 lanes (7 or more on 3 lanes), no two cars meet twice in a
pass, and a car is not put in two heats in a row when that can be avoided.

Because every car runs each lane the same number of times, a group's heat count comes in steps of the number of cars
(22 cars: 22, 44 or 66 heats; nothing in between). In **Automatic** mode the step closest to the *Target heats* is
used, but never more than *Maximum heats*; Settings warns when the maximum is what's holding it back. You can also
click a fixed choice (*1× each lane · 22 heats*, *2× each lane · 44 heats* …) for each group.

Small groups get more passes so they still race plenty, large groups get one pass so the day doesn't drag. Defaults
(target 20, maximum 40):

| Cars | 4-lane heats | Races per car | 3-lane heats | Races per car |
|-----:|-----:|-----:|-----:|-----:|
| 3 | 12 | 12 | 9 | 9 |
| 4 | 12 | 12 | 12 | 9 |
| 6 | 18 | 12 | 18 | 9 |
| 8 | 24 | 12 | 24 | 9 |
| 9 | 18 | 8 | 18 | 6 |
| 12 | 24 | 8 | 24 | 6 |
| 13 | 26 | 8 | 26 | 6 |
| 14 | 14 | 4 | 14 | 3 |
| 20 | 20 | 4 | 20 | 3 |
| 30 | 30 | 4 | 30 | 3 |
| 40 | 40 | 4 | 40 | 3 |

The schedule keeps updating as cars register **until the first result is saved**; after that it is locked, and the race
screen warns if registrations change and offers to rebuild (which clears that group's results).

## Scoring, ties and the winners heat

- A car scores its place in every heat (1st = 1 point …), lowest total wins: the spreadsheet scoring. A DNF scores as
  last place on the track (4 on T&T, 3 on Sparks). Ties within a heat share the place (1, 1, 3).
- When a stage is finished and cars are level on points **in a trophy place** (Settings → *Trophy places*, default 3),
  a tiebreaker heat with just those cars is added. It decides only their order. A tie in the tiebreaker adds another
  (with the cars' lanes swapped). Ties outside the trophy places are left as ties.
- **Winners heat** (optional): after the race heats, choose the top N cars (default = number of lanes) and how many
  times through each lane. Those cars race a fresh rotation and their winners-heat points decide the top N places.
  A tie straddling the cut-off gets a tiebreaker first, and the winners heat starts automatically when it is decided.
  Tiebreakers that the winners heat would settle anyway are dropped.

## Track timer (Micro Wizard K1)

From the K1 manual: 9600 baud, 8-N-1, no flow control. Results arrive as lines like
`A=3.001! B=3.002" C=3.003# D=3.004$` (the mark after the time is the place: `!` 1st, `"` 2nd, `#` 3rd, `$` 4th).
The parser handles the new (`N1`) format, the old (`N0`) format where only the winner is marked (places are then worked
out from the times), ties, and `0.000` for a car that did not finish.

Before each heat the app sends `MG` (unmask all lanes) then `MA`/`MB`/… for empty lanes, so the timer doesn't wait for
lanes with no car. Turn this off in Settings if your timer doesn't support lane masks.

Things to check with the real timer, since the app was tested against the simulator only:

- **Line ending.** Commands are sent followed by CR by default. If `RV` gets no reply, try CRLF or none in Settings.
- **Result format.** Watch the log after a race. If the timer sends something other than `A=… B=…`, the log shows it
  exactly; send `N1` once to switch it to the new format.
- **Lane order.** Lane 1 in the app = lane A on the timer. If they are reversed, use the timer's `RL` command, or
  rename the lanes in Settings.

## Data

Saved after every change to `%APPDATA%\Awana Grand Prix\race-data.json` (the previous session's copy is kept as
`race-data.previous.json`). Settings → Data has backup export/import, *Clear all results* and *New event*.

## Development

| Command | What it does |
|---|---|
| `npm start` | Dev mode with hot reload |
| `npm test` | Unit tests (Vitest): scheduler, scoring/tiebreaks, timer parser |
| `npm run e2e` | Builds, then drives the real Electron app with Playwright (uses a temporary data folder and the timer simulator) |
| `npm run lint` | ESLint |
| `npm run electron:build` | Portable Windows exe in `release/` |

Layout:

| Folder | Contents |
|---|---|
| `app/` | Electron main process: `main.ts`, `serial.ts` (timer port), `store.ts` (saving), `preload.ts` (bridge) |
| `src/app/core/race/` | Race logic with no UI: `scheduler.ts`, `standings.ts`, `engine.ts`, `timer-parser.ts`, `models.ts` |
| `src/app/core/services/` | `RaceStore` (state + autosave), `TimerService` (timer, simulator), `ElectronService` |
| `src/app/registration`, `race`, `results`, `settings` | The screens |

`GRAND_PRIX_DATA_DIR=<folder>` makes the app use a different data folder (used by the e2e tests).
