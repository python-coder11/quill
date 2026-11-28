import { defineConfig, devices } from '@playwright/test';

const url = process.env.QUILL_E2E_URL ?? 'http://localhost:3000';
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

export default defineConfig({
  testDir: './tests',
  workers: 1,
  use: {
    baseURL: url,
    trace: 'retain-on-failure',
    launchOptions: { executablePath },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'pnpm dev',
    url: new URL('/api/health', url).href,
    reuseExistingServer: !process.env.CI,
    timeout: 90_000,
  },
});
