import { expect, test, type Locator, type Page } from "@playwright/test";
import sharp from "sharp";
import { devSignIn } from "../e2e/helpers";

// PROFILE_PHOTOS_ENABLED=true npx playwright test -c playwright.previews.config.ts tests/previews/ui-review.spec.ts
// Screens for reviewing the Notifications, Overview and My account redesign, on the isolated e2e data.
test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);

const OUT = "artifacts/ui-review";
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const FIXTURE = "http://127.0.0.1:3299";
const PROFILE = { email: "profile.person@caedm.ca", password: "e2e profile password" };

async function shot(page: Page, name: string, fullPage = true) {
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage });
}
const part = (l: Locator, name: string) => l.screenshot({ path: `${OUT}/${name}.png` });

test("notifications and policies", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await devSignIn(page);
  await page.goto("/notifications");
  await page.waitForLoadState("networkidle");
  await shot(page, "notifications-desktop-default");

  const brief = page.getByRole("switch", { name: "Email me a daily news brief" });
  await brief.check();
  await page.getByLabel("Delivery time").selectOption("07:30");
  await page.getByRole("button", { name: "Weekdays only" }).click();
  await page.locator("#brief-world").uncheck();
  await page.getByRole("radio", { name: /Critical and high priority/ }).check();
  await page.getByText("Only some topics (optional)", { exact: true }).click();
  await page.getByRole("switch", { name: /Limit high-priority alerts/ }).check();
  await expect(page.getByTestId("save-bar")).toContainText("unsaved changes");
  await shot(page, "notifications-brief-enabled-unsaved");
  await part(page.locator("#brief"), "notifications-brief-enabled-card");
  await page.getByRole("button", { name: "Save my notifications" }).click();
  await expect(page.getByTestId("save-bar")).toContainText("Saved.");
  await shot(page, "notifications-saved");

  await brief.uncheck();
  await part(page.locator("#brief"), "notifications-brief-disabled-card");
  await brief.check();

  await page.goto("/settings#notification-policies");
  await part(page.locator("#notification-policies"), "settings-notification-policies");

  await page.setViewportSize(MOBILE);
  await page.goto("/notifications");
  await shot(page, "notifications-mobile");
});

test("overview", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await devSignIn(page);
  await page.waitForLoadState("networkidle");
  await shot(page, "overview-desktop");
  await part(page.locator("section[aria-labelledby=priority-heading]"), "overview-priority-news");
  await part(page.locator("section[aria-labelledby=latest-heading]"), "overview-latest-news");
  await page.getByRole("navigation", { name: "Latest news by topic" }).getByRole("link", { name: /Partners/ }).click();
  await expect(page).toHaveURL(/topic=partners/);
  await part(page.locator("section[aria-labelledby=latest-heading]"), "overview-latest-news-partners-tab");
  await part(page.locator("section[aria-labelledby=monitoring-heading]"), "overview-monitoring-normal");

  await page.setViewportSize(MOBILE);
  await page.goto("/");
  await shot(page, "overview-mobile");
});

test("overview when a source starts failing", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await devSignIn(page);
  await page.goto("/sources/new");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Organization name").fill("Fixture Parish Network");
  await page.getByLabel("Website").fill(`${FIXTURE}/`);
  await page.getByLabel(/News feed/).fill(`${FIXTURE}/outage-feed/`);
  await page.getByRole("button", { name: "Add source" }).click();
  await expect(page).toHaveURL(/\/sources\?saved=1/);
  await page.request.get(`${FIXTURE}/__outage`);
  const card = page.getByTestId("source-card").filter({ has: page.getByRole("heading", { name: "Fixture Parish Network", exact: true }) });
  for (let i = 0; i < 3; i++) {
    await card.getByRole("button", { name: "Check now" }).click();
    await expect(card.getByText(/Check failed/)).toBeVisible();
    await page.reload();
  }
  await page.goto("/");
  await expect(page.getByTestId("monitoring-status")).toHaveAttribute("data-tone", "warn");
  await shot(page, "overview-monitoring-warning");
  await part(page.locator("main header").first(), "overview-header-warning");
  await part(page.locator("section[aria-labelledby=monitoring-heading]"), "overview-monitoring-warning-card");
});

test("my account", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  await page.locator("#email").fill(PROFILE.email);
  await page.locator("#password").fill(PROFILE.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible({ timeout: 90_000 }); // first page compiles on a fresh dev server
  await page.goto("/account");
  await shot(page, "account-initials");

  await page.getByLabel("Display name").fill("Casey Morgan");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByText("Saved. You're now shown as Casey Morgan.")).toBeVisible();
  await shot(page, "account-name-updated");

  // A synthetic picture: no real person's photo.
  const photo = await sharp({ create: { width: 1200, height: 900, channels: 3, background: { r: 0, g: 84, b: 147 } } })
    .composite([
      {
        input: Buffer.from(
          '<svg width="1200" height="900"><rect width="1200" height="900" fill="#d9e6f2"/><circle cx="600" cy="360" r="170" fill="#860038"/><rect x="330" y="560" width="540" height="420" rx="270" fill="#860038"/><circle cx="1000" cy="150" r="90" fill="#E5C047"/></svg>',
        ),
      },
    ])
    .jpeg()
    .toBuffer();
  await page.locator("#avatar-file").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: photo });
  const dialog = page.getByRole("dialog", { name: "Position your photo" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("slider", { name: "Zoom" }).fill("1.4");
  await shot(page, "account-photo-editing", false);
  await dialog.getByRole("button", { name: "Save photo" }).click();
  await expect(page.getByText("Your profile picture was updated.")).toBeVisible();
  await expect(page.getByTestId("avatar-preview").locator("img")).toHaveJSProperty("naturalWidth", 256);
  await expect(page.getByTestId("user-box").first().locator("img")).toHaveJSProperty("naturalWidth", 256);
  await shot(page, "account-with-photo");

  await page.setViewportSize(MOBILE);
  await page.goto("/account");
  await shot(page, "account-mobile");

  // Colleagues see the photo and name in Team management.
  const admin = await (await page.context().browser()!.newContext({ viewport: DESKTOP })).newPage();
  await devSignIn(admin);
  await admin.goto("/team");
  await admin.waitForLoadState("networkidle");
  await part(admin.getByRole("row").filter({ hasText: PROFILE.email }), "team-row-with-photo");
  await admin.context().close();
});
