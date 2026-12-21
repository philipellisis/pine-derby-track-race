import { ElectronApplication, Page, _electron as electron } from 'playwright';
import { test, expect } from '@playwright/test';
import * as PATH from 'path';
import * as fs from 'fs';
import * as os from 'os';

/**
 * Drives the real Electron app through a small race: registration, a T&T heat recorded from the
 * simulated timer, a Sparks heat entered with the keyboard, and the results page.
 * The app is pointed at a temporary data folder so a real event is never touched.
 */
test.describe('Awana Grand Prix', () => {
  let app: ElectronApplication;
  let page: Page;
  let dataDir: string;
  const shots = PATH.join(__dirname, 'screenshots');

  test.beforeAll(async () => {
    dataDir = fs.mkdtempSync(PATH.join(os.tmpdir(), 'grand-prix-e2e-'));
    fs.mkdirSync(shots, { recursive: true });
    app = await electron.launch({
      args: [PATH.join(__dirname, '../app/main.js')],
      env: { ...process.env, GRAND_PRIX_DATA_DIR: dataDir },
    });
    page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test.afterAll(async () => {
    await app?.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test('window opens without crashing', async () => {
    const state = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      return { visible: w.isVisible(), crashed: w.webContents.isCrashed() };
    });
    expect(state.crashed).toBeFalsy();
    await expect(page.locator('h2', { hasText: 'Register a car' })).toBeVisible();
  });

  async function register(group: 'T&T' | 'Sparks', names: string[]): Promise<void> {
    await page.locator('.segmented button', { hasText: group }).click();
    for (const name of names) {
      await page.locator('input[name="name"]').fill(name);
      await page.locator('button', { hasText: 'Add car' }).click();
      await expect(page.locator('.pill.ok', { hasText: name })).toBeVisible();
    }
  }

  test('registers T&T and Sparks cars on the same screen', async () => {
    await register('T&T', ['Avery Adams', 'Blake Brown', 'Casey Clark', 'Dana Diaz', 'Emery Evans', 'Finley Ford']);
    await register('Sparks', ['Gray Green', 'Harper Hill', 'Indy Irwin', 'Jules Jones']);
    const tt = page.locator('.list-card').nth(0);
    const sparks = page.locator('.list-card').nth(1);
    await expect(tt.locator('tbody tr')).toHaveCount(6);
    await expect(sparks.locator('tbody tr')).toHaveCount(4);
    // 6 cars on 4 lanes -> 3 passes -> 18 heats; 4 cars on 3 lanes -> 3 passes -> 12 heats
    await expect(tt.locator('.plan')).toContainText('18 heats');
    await expect(sparks.locator('.plan')).toContainText('12 heats');
    await page.screenshot({ path: PATH.join(shots, '1-registration.png') });
  });

  test('connects to the simulated timer', async () => {
    await page.locator('nav a', { hasText: 'Settings' }).click();
    await page.locator('select.port-select').selectOption('SIMULATOR');
    await page.locator('button', { hasText: 'Connect' }).click();
    await expect(page.locator('.timer-status')).toContainText('Simulator');
    await page.locator('button', { hasText: 'Version' }).click();
    await expect(page.locator('.log')).toContainText('Simulated Micro Wizard K1');
    await page.screenshot({ path: PATH.join(shots, '2-settings-timer.png') });
  });

  test('heat settings change the schedule and explain when the maximum holds it back', async () => {
    const card = page.locator('section.card', { has: page.locator('h2', { hasText: /^T&T$/ }) });
    const preview = card.locator('.plan-preview');
    await expect(preview).toContainText('6 cars → 18 heats'); // 3x each lane by default
    await card.getByLabel('Target heats (automatic)').fill('12');
    await expect(preview).toContainText('6 cars → 12 heats');
    await card.getByLabel('Maximum heats (automatic)').fill('10');
    await expect(preview).toContainText('6 cars → 6 heats');
    await expect(card.locator('.limit-warning')).toContainText('raise the maximum to 12');
    await card.locator('.chip', { hasText: '2× each lane' }).click();
    await expect(preview).toContainText('6 cars → 12 heats');
    await expect(card.getByLabel('Target heats (automatic)')).toBeDisabled();
    await page.screenshot({ path: PATH.join(shots, '2b-settings-schedule.png') });
    // Back to the defaults for the rest of the run.
    await card.locator('.chip', { hasText: 'Automatic' }).click();
    await card.getByLabel('Target heats (automatic)').fill('20');
    await card.getByLabel('Maximum heats (automatic)').fill('40');
    await expect(preview).toContainText('6 cars → 18 heats');
  });

  test('records a T&T heat from the timer', async () => {
    await page.locator('nav a', { hasText: 'T&T race' }).click();
    await expect(page.locator('.heat-title h1')).toContainText('Heat 1');
    await expect(page.locator('.lane:not(.empty)')).toHaveCount(4);
    await page.locator('button', { hasText: 'Simulate race' }).click();
    await expect(page.locator('.timer-bar')).toContainText('Timer result received', { timeout: 10000 });
    await expect(page.locator('.lane .time').first()).toBeVisible();
    await page.screenshot({ path: PATH.join(shots, '3-tt-timer-result.png') });
    await page.locator('button', { hasText: 'Save result' }).click();
    await expect(page.locator('.heat-title h1')).toContainText('Heat 2');
    await expect(page.locator('.heat-row.done')).toHaveCount(1);
  });

  test('enters a Sparks heat with the keyboard', async () => {
    await page.locator('nav a', { hasText: 'Sparks race' }).click();
    await expect(page.locator('.heat-title h1')).toContainText('Heat 1');
    await page.locator('.heat-title').click(); // focus the page, not an input
    await page.keyboard.press('2');
    await page.keyboard.press('3');
    await page.keyboard.press('1');
    await expect(page.locator('.place-display.p1')).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(page.locator('.heat-title h1')).toContainText('Heat 2');
    await page.screenshot({ path: PATH.join(shots, '4-sparks-race.png') });
  });

  test('runs the rest of the T&T heats and offers a winners heat', async () => {
    await page.locator('nav a', { hasText: 'T&T race' }).click();
    const done = page.locator('.done-card');
    const title = page.locator('.heat-title h1');
    for (let i = 0; i < 40 && (await done.count()) === 0; i++) {
      const before = await title.innerText();
      // Finish order: lanes 1, 2, 3, 4 (empty lanes ignored by the keyboard entry)
      await page.locator('.heat-title').click();
      for (const k of ['1', '2', '3', '4']) {
        await page.keyboard.press(k);
      }
      await page.keyboard.press('Enter');
      // Wait for the app to move on before the next heat.
      await expect
        .poll(async () => (await done.count()) > 0 || (await title.innerText().catch(() => before)) !== before, { timeout: 10000 })
        .toBeTruthy();
    }
    await expect(page.locator('h2', { hasText: 'All heats are done' })).toBeVisible();
    await expect(page.locator('h3', { hasText: 'Winners heat' })).toBeVisible();
    await page.screenshot({ path: PATH.join(shots, '5-tt-done.png') });
    await page.locator('button', { hasText: 'Start winners heat' }).click();
    // Either the winners heat starts, or a tie for the last spot gets a tiebreaker first.
    await expect(page.locator('.stage-title.final, .banner.info').first()).toBeVisible();
    await expect(page.locator('.heat-title .stage-name')).toContainText(/Winners heat|Tiebreaker/);
    await page.screenshot({ path: PATH.join(shots, '6-tt-winners-heat.png') });
  });

  test('shows results and saved the data to disk', async () => {
    await page.locator('nav a', { hasText: 'Results' }).click();
    await expect(page.locator('.division').first()).toContainText('T&T');
    await page.screenshot({ path: PATH.join(shots, '7-results.png') });
    await expect
      .poll(() => fs.existsSync(PATH.join(dataDir, 'race-data.json')), { timeout: 15000 })
      .toBeTruthy();
    const saved = JSON.parse(fs.readFileSync(PATH.join(dataDir, 'race-data.json'), 'utf8'));
    expect(saved.racers.length).toBe(10);
  });
});
