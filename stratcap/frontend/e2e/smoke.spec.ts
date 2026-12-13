import { expect, test } from '@playwright/test';

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || 'verify@example.com';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || process.env.DEMO_ADMIN_PASSWORD || 'verify-password-1';
const LP_EMAIL = process.env.E2E_LP_EMAIL || 'lp.demo@example.com';
const LP_PASSWORD = process.env.E2E_LP_PASSWORD || process.env.DEMO_LP_PASSWORD || 'lp-demo-password-1';

async function signIn(page: import('@playwright/test').Page, email: string, password: string) {
  await page.goto('/auth/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/auth\/login/);
}

test.describe('StratCap Institutional Smoke Flows', () => {
  test('GP navigates dashboard, funds, private credit, infrastructure, FX and reports without runtime errors', async ({
    page,
  }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);

    await page.goto('/funds');
    await expect(page.getByText('StratCap PE Fund I')).toBeVisible();

    await page.goto('/private-credit');
    await expect(page.getByRole('heading', { name: 'Private Credit Operations' })).toBeVisible();
    await expect(page.getByText('PC-LN-001')).toBeVisible();

    await page.goto('/infrastructure');
    await expect(page.getByRole('heading', { name: 'Infrastructure Assets' })).toBeVisible();
    await expect(page.getByText('INF-SOL-01')).toBeVisible();

    await page.goto('/fx');
    await expect(page.getByRole('heading', { name: 'Multi-Currency & FX Translation' })).toBeVisible();
    await expect(page.getByText('EUR/USD').first()).toBeVisible();

    await page.goto('/reports');
    await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible();
    await expect(page.getByText(/Notice & K-1 Dispatch History/i)).toBeVisible();

    expect(pageErrors).toEqual([]);
  });

  test('LP signs in and views investor-scoped LP Portal overview', async ({ page }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await signIn(page, LP_EMAIL, LP_PASSWORD);
    await page.goto('/lp-portal');
    await expect(page.getByText(/Apex Pension Fund/i).first()).toBeVisible();

    // Investor logins are confined to their portal: GP pages redirect back to it.
    await page.goto('/investors');
    await expect(page).toHaveURL(/\/lp-portal/);
    await expect(page.getByText(/Apex Pension Fund/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});
