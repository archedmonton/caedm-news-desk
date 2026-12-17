import { expect, test } from "@playwright/test";
import pkg from "../../package.json";
import { devSignIn } from "./helpers";

// Seeded in tests/e2e/seed-fixtures.ts (importing it would run the seeding).
const E2E_SUCCESSOR = { email: "successor.person@caedm.ca", name: "Riley Successor" };

test.describe.configure({ mode: "serial" });

test("everyone can see the version and release history on About", async ({ page }) => {
  await devSignIn(page, "Dev Member");
  await expect(page.getByRole("link", { name: new RegExp(`About v${pkg.version.replace(/\./g, "\.")}`) }).first()).toBeVisible();
  await page.goto("/about");
  await expect(page.getByTestId("app-version")).toHaveText(pkg.version);
  await expect(page.getByTestId("release").first()).toContainText("Current");
});

test("developer tools are hidden from administrators who aren't developers", async ({ page }) => {
  await devSignIn(page, "Dev Administrator");
  await expect(page.getByRole("link", { name: "Developer tools" })).toHaveCount(0);
  expect((await page.goto("/developer"))?.status()).toBe(404);
  expect((await page.goto("/developer/announcements"))?.status()).toBe(404);
});

test("a developer views News Desk as a Manager, then returns", async ({ page }) => {
  await devSignIn(page, "Ruban Peppin");
  await page.getByRole("link", { name: "Developer tools" }).first().click();
  await page.getByRole("button", { name: "View as Manager" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  const banner = page.getByTestId("view-as-banner");
  await expect(banner).toContainText("Manager");
  // A manager has no Team management or developer tools, and the server agrees.
  await expect(page.getByRole("link", { name: "Team management" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Developer tools" })).toHaveCount(0);
  expect((await page.goto("/team"))?.status()).toBe(404);
  await page.goto("/account");
  await expect(page.getByText("Change story priorities")).toBeVisible();
  await expect(page.getByText("Invite staff, change roles and handle access requests")).toHaveCount(0);

  await banner.getByRole("button", { name: "Return to my view" }).click();
  await expect(page.getByRole("heading", { name: "Developer tools" })).toBeVisible();
  await expect(page.getByTestId("view-as-banner")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Team management" })).toBeVisible();
});

test("a developer previews, tests and sends an announcement", async ({ page }) => {
  await devSignIn(page, "Ruban Peppin");
  await page.goto("/developer/announcements");
  await expect(page.getByLabel("Subject")).toHaveValue("CAEDM News Desk is ready for testing");

  await page.getByRole("button", { name: "Preview" }).click();
  const preview = page.frameLocator("[data-testid=announcement-preview]");
  await expect(preview.getByText("Hello Ruban,")).toBeVisible();
  await expect(preview.getByText("Getting started")).toBeVisible();

  await page.getByRole("button", { name: "Send a test to me" }).click();
  await expect(page.getByText(/^Test sent to ruban\.peppin@caedm\.ca\./)).toBeVisible();

  await page.getByLabel("Subject").fill("News Desk testing starts today");
  await page.getByRole("radio", { name: /^People I choose/ }).check();
  await page.getByTestId("recipient-list").getByText(E2E_SUCCESSOR.email).click();
  await page.getByRole("button", { name: "Send to 1 person…" }).click();
  await page.getByRole("button", { name: "Confirm: send to 1 person" }).click();
  await expect(page.getByText("Sent to 1 person.", { exact: false })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "News Desk testing starts today" })).toContainText("People I choose (1)");

  await page.goto("/outbox?kind=announcement");
  await expect(page.getByRole("row").filter({ hasText: E2E_SUCCESSOR.email })).toContainText("News Desk testing starts today");
});

test("a developer gives a successor developer access, then removes it", async ({ page }) => {
  await devSignIn(page, "Ruban Peppin");
  await page.goto("/developer");
  await page.getByLabel("Person").selectOption({ label: `${E2E_SUCCESSOR.name} (${E2E_SUCCESSOR.email}, Member)` });
  await page.getByRole("button", { name: "Give developer access" }).click();
  await expect(page.getByText(`${E2E_SUCCESSOR.name} is now a developer.`, { exact: false })).toBeVisible();
  const row = page.getByTestId("developers").getByRole("row").filter({ hasText: E2E_SUCCESSOR.email });
  await expect(row).toBeVisible();

  await row.getByRole("button", { name: "Remove developer access" }).click();
  await row.getByRole("button", { name: "Confirm remove" }).click();
  await expect(page.getByText(`${E2E_SUCCESSOR.name} no longer has developer access.`, { exact: false })).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("developers").getByRole("row").filter({ hasText: E2E_SUCCESSOR.email })).toHaveCount(0);
});
