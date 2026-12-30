import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import type { AxeResults } from 'axe-core';
import { driver, openCafe, openTown, signUp, slowerMainStreet, startDrive } from './town';

// Runs axe, an automatic accessibility checker, on the main screens in light and dark: missing names, wrong roles,
// low contrast and the like. It can't judge everything, so a pass here doesn't replace trying a screen reader.
const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const rules = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const openView = (page: Page, view: string) =>
  page.evaluate((name) => document.querySelector<HTMLElement>(`[data-view-link="${name}"]`)?.click(), view);

const screens: Record<string, (page: Page) => Promise<unknown>> = {
  'start screen': async (page) => {
    await page.locator('#search-input').click();
    await expect(page.locator('#area-weather')).toBeVisible();
  },
  'search results': async (page) => {
    await page.locator('#search-input').fill('Harbour');
    await page.locator('#search-input').press('Enter');
    await expect(page.locator('#results-panel').getByText('Harbour Market').first()).toBeVisible();
  },
  'place page': openCafe,
  directions: async (page) => {
    await openView(page, 'route');
    await expect(page.locator('#route-from')).toBeVisible();
  },
  'form for reporting a turn': async (page) => {
    await page.goto('./#stop=0.020000,0.020898||Main Street&stop=0.014610,0.037966||Harbour Road&mode=car');
    await page.getByRole('button', { name: 'Details' }).first().click();
    await page.locator('.step-report').first().click();
    await expect(page.getByRole('dialog', { name: 'Report this turn' })).toBeVisible();
  },
  'saved turns': async (page) => {
    // Says in the job's log why the dialog didn't open, if it doesn't.
    page.on('pageerror', (error) => console.log('page error:', error.message));
    page.on('console', (message) => { if (message.type() === 'error') console.log('console:', message.text()); });
    page.on('requestfailed', (request) => console.log('request failed:', request.url(), request.failure()?.errorText));
    page.on('request', (request) => { if (/report-turn|contribute/.test(request.url())) console.log('asked for:', request.url()); });
    page.on('response', (response) => { if (!response.ok() && response.url().includes('/assets/')) console.log('answered', response.status(), response.url()); });
    await page.evaluate(() => localStorage.setItem('wayline-turn-reports', JSON.stringify([
      { point: [0, 0], instruction: 'Turn left onto Harbour Road', mode: 'CAR' },
      { point: [0.01, 0], instruction: 'Turn right onto Mill Lane', mode: 'BIKE' },
    ])));
    await page.reload();
    await openTown(page);
    await openView(page, 'route');
    await page.evaluate(() => document.addEventListener('click', (event) => {
      const at = event.target as Element;
      console.error('click reached', at.tagName, at.id, at.className, event.clientX, event.clientY, at.closest('button')?.className ?? '(no button)');
    }, true));
    await page.evaluate(() => {
      for (const type of ['pointerdown', 'mousedown', 'focusout', 'pointerup', 'mouseup']) {
        document.addEventListener(type, (event) => {
          const at = event.target as Element;
          const box = document.querySelector('.saved-turns-open')!.getBoundingClientRect();
          console.error(type, at.tagName, at.id, at.getAttribute('class'), 'button at', Math.round(box.x), Math.round(box.y), box.height,
            'under pointer', event instanceof MouseEvent ? document.elementFromPoint(event.clientX, event.clientY)?.tagName : '-');
        }, true);
      }
    });
    console.log('saved turns button:', await page.locator('.saved-turns-open').evaluate((button) => {
      const box = button.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      const chain = [];
      for (let at: Element | null = button; at && chain.length < 5; at = at.parentElement) {
        const rect = at.getBoundingClientRect(), style = getComputedStyle(at);
        chain.push(`${at.tagName}#${at.id}.${at.className} y=${Math.round(rect.y)} h=${Math.round(rect.height)} scroll=${at.scrollTop} ${style.overflowY} ${style.position}`);
      }
      return `x=${Math.round(box.x)} y=${Math.round(box.y)} w=${Math.round(box.width)} h=${Math.round(box.height)} hit=${hit?.tagName}#${hit?.id}.${hit?.className} | ${chain.join(' < ')} | window ${innerWidth}x${innerHeight}`;
    }));
    await page.getByRole('button', { name: '2 saved turns to report' }).click();
    await page.waitForTimeout(2000);
    console.log('saved turns after the click:', await page.evaluate(() => [...document.querySelectorAll('dialog')]
      .filter((dialog) => dialog.open || dialog.id === 'contribute').map((dialog) => dialog.id + (dialog.open ? ' open' : ' shut')).join(', ') || 'no dialog'));
    await expect(page.getByRole('dialog', { name: 'Saved turns' })).toBeVisible();
  },
  layers: async (page) => {
    await page.locator('#map-type-toggle').focus();
    await page.locator('#map-layer-quick').getByText('More').dispatchEvent('click');
    await expect(page.locator('#map-details-panel')).toBeVisible();
  },
  'saved lists': async (page) => {
    await openView(page, 'saved');
    await expect(page.locator('#view-saved')).toBeVisible();
  },
  settings: async (page) => {
    await page.evaluate(() => document.querySelector<HTMLDialogElement>('#settings')?.showModal());
    await expect(page.getByRole('group', { name: 'Alerts while driving' })).toBeVisible();
  },
  'driving guidance': async (page) => {
    const drive = await driver(page);
    await slowerMainStreet(page);
    await page.reload();
    const guidance = await startDrive(page);
    await drive([0.0236, 0.02], 13.5);
    await expect(guidance.locator('.nav-alert')).toBeVisible();
  },
  account: async (page) => {
    await page.locator('#account-button').click();
    await expect(page.locator('#account')).toBeVisible();
  },
};

// Each section of the account settings, with everything in it opened.
for (const [address, name] of [['profile', 'profile settings'], ['connections', 'connected accounts'], ['sync', 'synced lists'], ['security', 'sign-in settings']]) {
  screens[name] = async (page) => {
    await signUp(page);
    await page.evaluate((section) => { location.hash = `account=${section}`; }, address);
    await expect(page.locator('.account-settings-section > h3')).toBeVisible();
    if (address === 'connections') await expect(page.getByRole('button', { name: 'Set up Mangrove' })).toBeVisible();
    if (address === 'sync') await expect(page.locator('.account-sync').getByText('Your saved lists sync')).toBeVisible();
    await page.locator('.account-row-action[aria-controls]').evaluateAll((buttons) => buttons.forEach((button) => (button as HTMLElement).click()));
  };
}

for (const [name, open] of Object.entries(screens)) {
  test(`the ${name} has no accessibility problems axe can find`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route(/\/api\/wayline\/v1\/weather(\?|$)/, (route) => route.fulfill({
      json: { temperature_c: 3, symbol: 'cloudy', attribution: [] },
    }));
    await openTown(page);
    await open(page);
    await page.evaluate(axe);
    for (const theme of ['light', 'dark']) {
      await page.evaluate((next) => { document.documentElement.dataset.theme = next; }, theme);
      await page.waitForTimeout(400);
      const found = await page.evaluate(async (only) => {
        const { violations } = await (window as unknown as { axe: { run(options: object): Promise<AxeResults> } }).axe
          .run({ runOnly: only, elementRef: true });
        // The WebGL map's pins are drawn on its canvas, which takes the clicks. The buttons over them are for the
        // keyboard and screen readers alone and let every click through, so a pointer target's size isn't theirs.
        const keyboardOnly = (element?: HTMLElement) => !!element?.matches('.map-pin-key') && getComputedStyle(element).pointerEvents === 'none';
        return violations.flatMap(({ id, impact, nodes }) => nodes
          .filter(({ element }) => !(id === 'target-size' && keyboardOnly(element)))
          .map(({ target, any, all, none }) =>
            `${impact} ${id}: ${target.join(' ')} (${[...any, ...all, ...none].map(({ message }) => message).join('; ')})`));
      }, rules);
      expect.soft(found, `${name}, ${theme}`).toEqual([]);
    }
  });
}
