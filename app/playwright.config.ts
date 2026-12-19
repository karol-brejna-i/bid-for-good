import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 8140);
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  outputDir: 'test-results/e2e-' + PORT,
  use: { baseURL: 'http://127.0.0.1:' + PORT, trace: 'retain-on-failure', locale: 'pl-PL', timezoneId: 'Europe/Warsaw' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    // A fresh synthetic database for every run.
    command: 'node scripts/reset.ts && node src/server.ts',
    url: 'http://127.0.0.1:' + PORT + '/api/health',
    reuseExistingServer: false,
    env: { NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: 'data/e2e-' + PORT, PUBLIC_BASE_URL: 'http://127.0.0.1:' + PORT, LOGIN_REQUESTS_PER_EMAIL_PER_15MIN: '100', LOGIN_RESEND_COOLDOWN_SEC: '0',
      // Synthetic account with a valid checksum, for the transfer fallback specs. Not the beneficiary's account.
      TRANSFER_ACCOUNT: '91999999990000000000001234', TRANSFER_RECIPIENT: 'Fundusz Demo' },
  },
});
