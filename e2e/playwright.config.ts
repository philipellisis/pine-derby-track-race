/** @type {import('@playwright/test').PlaywrightTestConfig} */
const config = {
  testDir: '.',
  timeout: 120000,
  outputDir: './tracing',
  // The tests share one app window and run in order.
  workers: 1,
  fullyParallel: false,
  use: {
    trace: 'retain-on-failure',
  },
};

// eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
module.exports = config;
