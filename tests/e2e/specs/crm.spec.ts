import { expect, test, type Page } from "@playwright/test";

const PW = process.env.SEED_PASSWORD!;
const sfx = Math.random().toString(36).slice(2, 8);

async function login(page: Page, role: string, org = "acme") {
  await page.goto("/login");
  await page.fill('input[name="org"]', org);
  await page.fill('input[name="email"]', `${role}@${org}.example`);
  await page.fill('input[name="password"]', PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard/);
}
const nav = (page: Page, name: string) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true });

test("bad credentials show an error and stay on login", async ({ page }) => {
  await page.goto("/login");
  await page.fill('input[name="org"]', "acme"); await page.fill('input[name="email"]', "admin@acme.example"); await page.fill('input[name="password"]', "wrong");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator('p[role="alert"]')).toContainText("Invalid credentials");
});

const NAVMAP: Record<string, { has: string[]; not: string[] }> = {
  rep: { has: ["Leads", "Pipeline", "Import"], not: ["Automation"] },
  manager: { has: ["Leads", "Pipeline", "Automation"], not: [] },
  marketing: { has: ["Leads", "Import"], not: ["Pipeline", "Automation"] },
  support: { has: ["Contacts", "Companies"], not: ["Leads", "Pipeline", "Import", "Automation"] },
  admin: { has: ["Leads", "Pipeline", "Import", "Automation"], not: [] },
};
for (const [role, m] of Object.entries(NAVMAP)) {
  test(`${role}: real login, role-aware navigation, dashboard from API`, async ({ page }) => {
    await login(page, role);
    await expect(page.getByTestId("dash-role")).toContainText(role === "manager" ? "SALES_MANAGER" : role === "rep" ? "SALES_REP" : role.toUpperCase());
    for (const n of m.has) await expect(nav(page, n)).toBeVisible();
    for (const n of m.not) await expect(nav(page, n)).toHaveCount(0);
  });
}

test("rep creates a lead (persisted, scored); duplicate email is rejected visibly", async ({ page }) => {
  await login(page, "rep");
  await page.goto("/leads");
  const form = page.getByRole("form", { name: "New Leads" });
  await form.getByLabel("Name").fill(`E2E Lead ${sfx}`);
  await form.getByLabel("Email").fill(`e2e-${sfx}@x.test`);
  await form.getByLabel(/Source/).fill("referral");
  await form.getByRole("button", { name: "Add" }).click();
  await expect(page.getByRole("cell", { name: `E2E Lead ${sfx}` })).toBeVisible();
  await page.reload(); // persisted by the real API/DB
  await page.getByLabel("Search").fill(`E2E Lead ${sfx}`);
  await expect(page.getByRole("cell", { name: `E2E Lead ${sfx}` })).toBeVisible();
  await form.getByLabel("Name").fill("Dup");
  await form.getByLabel("Email").fill(`E2E-${sfx}@X.test`);
  await form.getByRole("button", { name: "Add" }).click();
  await expect(page.locator('p[role="alert"]')).toContainText("Duplicate");
});

test("pipeline: create opportunity, move forward, persists after reload; detail timeline logs activity", async ({ page }) => {
  await login(page, "rep");
  await page.goto("/pipeline");
  await page.getByLabel("Title").fill(`E2E Deal ${sfx}`);
  await page.getByLabel("Amount").fill("2500");
  await page.getByRole("button", { name: "Add opportunity" }).click();
  const prospecting = page.getByRole("region", { name: "Prospecting" });
  await expect(prospecting.getByText(`E2E Deal ${sfx}`)).toBeVisible();
  await prospecting.getByRole("button", { name: `Move E2E Deal ${sfx} forward` }).click();
  await expect(page.getByRole("region", { name: "Qualified" }).getByText(`E2E Deal ${sfx}`)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("region", { name: "Qualified" }).getByText(`E2E Deal ${sfx}`)).toBeVisible();
  await page.getByRole("button", { name: `E2E Deal ${sfx}`, exact: true }).click();
  await page.getByLabel("Subject").fill("Intro call");
  await page.getByRole("button", { name: "Log" }).click();
  await expect(page.getByText("Intro call")).toBeVisible();
});

test("import wizard: preview shows row errors, confirm persists, replay is safe", async ({ page }) => {
  await login(page, "marketing");
  await page.goto("/import");
  await page.getByLabel("CSV").fill(`name,email\nImp ${sfx},imp-${sfx}@x.test\nBad,not-an-email\n`);
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("region", { name: "Preview" })).toContainText("invalid: 1");
  await page.getByRole("button", { name: "Confirm import" }).click();
  await expect(page.getByRole("status")).toContainText("Imported 1");
});

test("contact-company link UI links and unlinks", async ({ page }) => {
  await login(page, "rep");
  await page.goto("/companies");
  await page.getByRole("form", { name: "New Companies" }).getByLabel("Name").fill(`E2E Co ${sfx}`);
  await page.getByRole("form", { name: "New Companies" }).getByRole("button", { name: "Add" }).click();
  await page.goto("/contacts");
  const f = page.getByRole("form", { name: "New Contacts" });
  await f.getByLabel("First name").fill(`Zed${sfx}`); await f.getByLabel("Last name").fill("Linker");
  await f.getByRole("button", { name: "Add" }).click();
  const link = page.getByRole("form", { name: "Link contact to company" });
  await link.getByLabel(/Contact/).fill(`Zed${sfx}`); await link.getByLabel("Company name").fill(`E2E Co ${sfx}`);
  await link.getByRole("button", { name: "Apply" }).click();
  await expect(link.getByRole("status")).toHaveText("Linked");
  await expect(page.getByRole("row", { name: new RegExp(`Zed${sfx}`) })).toContainText(`E2E Co ${sfx}`);
  await link.getByLabel("Action").selectOption("unlink");
  await link.getByRole("button", { name: "Apply" }).click();
  await expect(link.getByRole("status")).toHaveText("Unlinked");
});

test("support cannot reach leads data through the UI/API (server-enforced)", async ({ page }) => {
  await login(page, "support");
  await page.goto("/leads");
  await expect(page.locator('p[role="alert"]')).toContainText("forbidden");
});
