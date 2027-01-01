import { defineConfig } from '@playwright/test';

// Browser checks against a made-up town served by `wayline serve` (tests/visual/demo-server.mjs), run on every pull
// request. They look at what people see and where it sits, not at pixels, so they don't fail at random.
const port = process.env.WAYLINE_DEMO_PORT ?? '8199';

/** Safari's engine at both sizes, and Firefox, which has no phone size. */
const otherEngines = [
  { name: 'webkit-desktop', use: { browserName: 'webkit' as const, viewport: { width: 1280, height: 800 } } },
  {
    name: 'webkit-phone',
    use: { browserName: 'webkit' as const, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  },
  {
    name: 'firefox',
    // The map needs WebGL, which a runner with no graphics card only gives when told to.
    use: { browserName: 'firefox' as const, viewport: { width: 1280, height: 800 }, launchOptions: { firefoxUserPrefs: { 'webgl.force-enabled': true } } },
  },
];

export default defineConfig({
  testDir: './tests/visual',
  testMatch: ['checks.spec.ts', 'directions.spec.ts', 'accessibility.spec.ts', 'place-sheet.spec.ts', 'parking.spec.ts'],
  timeout: 30_000,
  expect: { timeout: 10_000 },
  workers: 2,
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  use: {
    baseURL: `http://127.0.0.1:${port}/`,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node tests/visual/demo-server.mjs',
    url: `http://127.0.0.1:${port}/api/wayline/v1/meta`,
    timeout: 60_000,
    reuseExistingServer: !process.env.CI,
    stdout: 'pipe',
  },
  // The pull request's own check runs Chromium. WAYLINE_ENGINES=other runs the same checks in the other two engines
  // (.github/workflows/browser-engines.yml).
  projects: process.env.WAYLINE_ENGINES === 'other' ? otherEngines : [
    {
      name: 'desktop',
      use: { browserName: 'chromium', viewport: { width: 1280, height: 800 }, launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } },
    },
    {
      name: 'phone',
      use: {
        browserName: 'chromium', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
        launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
      },
    },
  ],
});
