import { expect, test } from "@playwright/test";
import { devSignIn } from "./helpers";

test.describe.configure({ mode: "serial" });

test("unauthenticated visitors are redirected to sign-in", async ({ page }) => {
  await page.goto("/news");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "News Desk" })).toBeVisible();
});

test("overview puts priority news first, then latest news by topic, follow-ups and monitoring", async ({ page }) => {
  await devSignIn(page);
  const main = page.getByRole("main");
  for (const id of ["metric-new", "metric-priority", "metric-review", "metric-follow-ups", "metric-sources"]) await expect(main.getByTestId(id)).toBeVisible();
  // Priority news is the first news section, above Latest news.
  const priorityTop = (await main.getByRole("heading", { name: "Priority news" }).boundingBox())!.y;
  expect(priorityTop).toBeLessThan((await main.getByRole("heading", { name: "Latest Catholic news" }).boundingBox())!.y);
  // Sample P0 story appears in Priority news, with its actions.
  const p0 = main.getByTestId("priority-story").filter({ hasText: /emergency closure of parish hall/ });
  await expect(p0).toBeVisible();
  await expect(p0.getByRole("link", { name: /Open original source/ })).toHaveAttribute("target", "_blank");
  await expect(p0.getByRole("link", { name: /Assign follow-up/ })).toBeVisible();
  await expect(p0.getByRole("link", { name: /Change priority/ })).toBeVisible();

  // Topic tabs filter Latest news without repeating Priority news.
  const priorityIds = await main.getByTestId("priority-story").getByRole("heading").allTextContents();
  const latest = main.getByTestId("latest-story");
  for (const t of await latest.getByRole("heading").allTextContents()) expect(priorityIds).not.toContain(t);
  await main.getByRole("navigation", { name: "Latest news by topic" }).getByRole("link", { name: /Vatican & Pope/ }).click();
  await expect(page).toHaveURL(/\?topic=vatican$/);
  await expect(main.getByRole("navigation", { name: "Latest news by topic" }).getByRole("link", { name: /Vatican & Pope/ })).toHaveAttribute("aria-current", "page");

  await expect(main.getByRole("heading", { name: "Follow-ups" })).toBeVisible();
  await expect(main.getByRole("heading", { name: "News monitoring" })).toBeVisible();
  await expect(main.getByTestId("monitoring-status")).toBeVisible();
});

test("the awaiting-review figure matches the News Feed it links to", async ({ page }) => {
  await devSignIn(page);
  const tile = page.getByTestId("metric-review");
  const n = Number((await tile.locator("span").nth(1).textContent())?.trim());
  await tile.click();
  await expect(page).toHaveURL(/priority=relevant&status=new&from=/);
  await expect(page.getByText(new RegExp(`^${n} (story|stories)`))).toBeVisible();
});

test("news feed search, filters, detail and original link", async ({ page }) => {
  await devSignIn(page);
  await page.getByRole("link", { name: "News Feed" }).first().click();
  await expect(page.getByTestId("story-row").first()).toBeVisible();

  await page.getByPlaceholder("Search headlines and summaries").fill("Misericordia");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/q=Misericordia/);
  await expect(page.getByTestId("story-row")).toHaveCount(1);

  await page.goto("/news?priority=P3");
  for (const badge of await page.getByTestId("story-row").locator("span", { hasText: /^P\d/ }).allTextContents()) {
    expect(badge.startsWith("P3")).toBeTruthy();
  }

  await page.goto("/news?q=Misericordia");
  await page
    .getByRole("heading", { name: /Misericordia hospital introduces/ })
    .getByRole("link")
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Misericordia hospital");
  await expect(page.getByRole("heading", { name: "Why this priority" })).toBeVisible();
  const original = page.getByRole("link", { name: "Open original source" });
  await expect(original).toHaveAttribute("href", "https://example.org/caedm-news-desk-sample/hospital-safety");
  await expect(original).toHaveAttribute("target", "_blank");
});

test("review workflow: mark reviewed, override priority, assign follow-up, add note, cover", async ({ page }) => {
  await devSignIn(page);
  await page.goto("/news?q=Advent+concert");
  const row = page.getByTestId("story-row").first();
  await row.getByRole("button", { name: /Mark reviewed/ }).click();
  await expect(row.getByText("Reviewing")).toBeVisible();

  await row.getByRole("heading").getByRole("link").click();
  await page.waitForLoadState("networkidle"); // let React hydrate before editing form fields
  await page.getByLabel("Priority", { exact: true }).selectOption("P1");
  await page.getByLabel("Reason").fill("Archbishop attending; media interest expected");
  await page.getByRole("button", { name: "Save priority" }).click();
  await expect(page.getByText(/Priority set to P1/)).toBeVisible();
  await expect(page.getByText(/Manual override: Archbishop attending/)).toBeVisible();

  await page.getByLabel("Assignee").selectOption({ label: "Dev Member" });
  await page.getByLabel("Due date").fill("2030-01-15");
  await page.getByLabel("Note (optional)").fill("Prepare a social post");
  await page.getByRole("button", { name: "Assign follow-up" }).click();
  await expect(page.getByText(/Follow-up assigned\. The assignee is being notified by email\./)).toBeVisible();
  await expect(page.getByText("Prepare a social post")).toBeVisible();

  await page.getByLabel("New note").fill("Photographer confirmed");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByText("Photographer confirmed")).toBeVisible();

  await page.getByRole("link", { name: "Follow-ups" }).first().click();
  const fu = page.getByTestId("follow-up-row").filter({ hasText: "Advent concert" });
  await expect(fu).toContainText("Dev Member");
  await expect(fu).toContainText("Jan 15, 2030");
  await fu.getByRole("button", { name: "Mark covered" }).click();
  await expect(page.getByTestId("follow-up-row").filter({ hasText: "Advent concert" })).toHaveCount(0);
  await page.getByRole("link", { name: "Covered" }).click();
  await expect(page.getByTestId("follow-up-row").filter({ hasText: "Advent concert" })).toBeVisible();
});

test("archive removes a story from the active feed", async ({ page }) => {
  await devSignIn(page);
  await page.goto("/news?q=Monthly+newsletter");
  await page
    .getByTestId("story-row")
    .first()
    .getByRole("button", { name: /Archive/ })
    .click();
  await expect(page.getByText("No stories match these filters")).toBeVisible();
  await page.goto("/news?q=Monthly+newsletter&status=archived");
  await expect(page.getByTestId("story-row")).toHaveCount(1);
});

test("sources show health and admins can toggle monitoring", async ({ page }) => {
  await devSignIn(page);
  await page.goto("/sources");
  for (const name of ["Edmonton Catholic Schools", "Covenant Health", "Vatican News", "Government of Alberta"]) {
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole("heading", { name: "Expansion registry" })).toBeVisible();
  const card = page.getByTestId("source-card").filter({ has: page.getByRole("heading", { name: "Vatican News", exact: true }) });
  await card.getByRole("button", { name: "Disable monitoring" }).click();
  await expect(card.getByText("Disabled")).toBeVisible();
  await card.getByRole("button", { name: "Enable monitoring" }).click();
  await expect(card.getByRole("button", { name: "Disable monitoring" })).toBeVisible();
});

test("brief preview and simulated alert delivery to the signed-in person", async ({ page }) => {
  await devSignIn(page);
  await page.goto("/notifications");
  await expect(page.getByTestId("my-recipient")).toHaveText("dev.admin@caedm.ca");
  await page.getByRole("radio", { name: /Critical and high priority/ }).check();
  await page.getByRole("switch", { name: "Email me a daily news brief" }).check();
  await page.getByRole("button", { name: "All monitored news" }).click();
  await page.getByRole("button", { name: "Save my notifications" }).click();
  await expect(page.getByText("Saved. Your emails go to dev.admin@caedm.ca.")).toBeVisible();

  await page.goto("/outbox/preview");
  await expect(page.getByTestId("digest-subject")).toContainText("Your CAEDM News Brief |");
  await expect(page.getByText(/What your brief to dev.admin@caedm.ca would contain/)).toBeVisible();
  const frame = page.frameLocator("iframe");
  await expect(frame.getByText("Top stories requiring attention")).toBeVisible();

  await page.goto("/outbox");
  await expect(page.getByText(/Simulated delivery/)).toBeVisible();
  await page.getByRole("button", { name: "Run alert check now" }).click();
  await expect(page.getByText(/Alert created for|No stories currently qualify|suppressed/)).toBeVisible();
  await page.goto("/outbox?kind=alert");
  const alertRow = page.getByTestId("outbox-row").first();
  await expect(alertRow).toContainText("simulated");
  await expect(alertRow).toContainText("dev.admin@caedm.ca");
  await alertRow.getByRole("link").click();
  await expect(page.frameLocator("iframe").getByText(/High-Priority News Alert|Internal Review Alert/)).toBeVisible();

  // Running again must not create a duplicate alert for the same stories.
  await page.goto("/outbox");
  await page.getByRole("button", { name: "Run alert check now" }).click();
  await expect(page.getByText("No stories currently qualify for an alert.")).toBeVisible();
});

test("settings save and staff invitation flow with password sign-in", async ({ page, context }) => {
  test.setTimeout(180_000); // visits many routes; dev server compiles each on first use
  await devSignIn(page);
  await page.goto("/notifications");
  await page.waitForLoadState("networkidle");
  await expect(page.getByLabel("Recipient")).toHaveCount(0); // no shared mailbox to configure
  // Policies for everyone live in Settings, not beside each person's own choices.
  await expect(page.getByLabel("Standard brief time")).toHaveCount(0);
  await page.getByRole("link", { name: "Settings → Notification policies" }).click();
  await page.getByLabel("Standard brief time").fill("07:45");
  await page.getByRole("button", { name: "Save notification policies" }).click();
  await expect(page.getByText("Settings saved.").first()).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Standard brief time")).toHaveValue("07:45");
  await page.goto("/notifications");
  await expect(page.getByLabel("Delivery time")).toContainText("Standard (7:45");

  await page.goto("/team");
  await page.waitForLoadState("networkidle");

  // Domain restriction
  await page.getByLabel("Full name").fill("New Staff");
  await page.getByLabel("Work email").fill("someone@example.com");
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByText(/Only @caedm.ca addresses can be invited/)).toBeVisible();

  await page.getByLabel("Work email").fill("new.staff@caedm.ca");
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByText("Invitation created for New Staff (new.staff@caedm.ca).")).toBeVisible();
  // The button finishes as soon as the invitation is saved; the email's own status follows.
  await expect(page.getByRole("button", { name: "Send invitation" })).toBeEnabled();
  await expect(page.getByTestId("delivery-status")).toContainText("Saved to the Email outbox");

  await page.goto("/outbox?kind=invite");
  await page.getByTestId("outbox-row").first().getByRole("link").click();
  const email = page.frameLocator("iframe");
  await expect(email.getByText("Dear New Staff,")).toBeVisible();
  await expect(email.getByText(/Member: Read and review news/)).toBeVisible();
  const href = await email.getByRole("link", { name: "Accept invitation", exact: true }).getAttribute("href");
  expect(href).toMatch(/\/invite\//);

  await context.clearCookies();
  await page.goto(new URL(href!).pathname);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: "Welcome, New" })).toBeVisible();
  await expect(page.getByLabel("Your name")).toHaveValue("New Staff");
  await page.getByLabel("Create a password").fill("correct horse battery");
  await page.getByLabel("Confirm password").fill("correct horse battery");
  await page.getByRole("button", { name: "Accept invitation and sign in" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();

  // Invitation is single-use.
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await expect(page).toHaveURL(/\/login$/); // navigating away mid-request would cancel the sign-out
  await page.goto(new URL(href!).pathname);
  await expect(page.getByRole("heading", { level: 1, name: "You're already set up" })).toBeVisible();

  await page.goto("/login");
  await page.locator("#email").fill("new.staff@caedm.ca");
  await page.getByLabel("Password").fill("wrong password!!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Email or password is incorrect.")).toBeVisible();
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
});

test("members can review but not manage", async ({ page }) => {
  await devSignIn(page, "Dev Member");
  await page.goto("/settings");
  await expect(page.getByText("Only administrators can change settings.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Team management" })).toHaveCount(0);
  await page.goto("/notifications");
  await expect(page.getByTestId("my-recipient")).toHaveText("dev.member@caedm.ca");
  await expect(page.getByLabel("Standard brief time")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Settings → Notification policies" })).toHaveCount(0);
  await page.goto("/settings#notification-policies");
  await expect(page.getByRole("heading", { name: "Notification policies" })).toHaveCount(0);
  await page.goto("/sources");
  await expect(page.getByRole("button", { name: /monitoring|Check now/ })).toHaveCount(0);
  await page.goto("/news?q=Misericordia");
  await expect(
    page
      .getByTestId("story-row")
      .first()
      .getByRole("button", { name: /Mark reviewed/ }),
  ).toBeVisible();
  await page.getByTestId("story-row").first().getByRole("heading").getByRole("link").click();
  await expect(page.getByRole("heading", { name: "Workflow" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Change priority" })).toHaveCount(0);
});

test("personal brief: choose a time, send one now, and find help beside each feature", async ({ page }) => {
  await devSignIn(page);
  await page.getByRole("link", { name: "Notifications & alerts" }).first().click();
  await page.getByRole("switch", { name: "Email me a daily news brief" }).check();
  await page.getByLabel("Delivery time").selectOption("07:30");
  await page.getByRole("button", { name: "Weekdays only" }).click();
  await page.getByRole("button", { name: "All monitored news" }).click();
  await expect(page.getByTestId("save-bar")).toContainText("You have unsaved changes");
  await page.getByRole("button", { name: "Save my notifications" }).click();
  await expect(page.getByText(/Saved\. Your emails go to/)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("brief-summary")).toContainText(/Weekdays at 7:30.*All monitored news/);
  await expect(page.getByLabel("Delivery time")).toHaveValue("07:30");
  await expect(page.getByRole("checkbox", { name: "Saturday" })).not.toBeChecked();

  await page.getByRole("button", { name: "Help: My news brief" }).click();
  const help = page.getByRole("dialog");
  await expect(help.getByRole("heading", { name: "Your personal news brief" })).toBeVisible();
  await help.getByRole("button", { name: "Close help" }).click();

  await page.goto("/outbox");
  await page.getByRole("button", { name: "Send me a brief now", exact: true }).click();
  await expect(page.getByText(/Your brief \(\d+ stor(y|ies)\) is on its way to dev.admin@caedm.ca/)).toBeVisible();
  await expect(page.getByTestId("delivery-status")).toHaveAttribute("data-status", "simulated");
  await expect(page.getByRole("button", { name: "Send me a brief now", exact: true })).toBeEnabled();
  await page.getByRole("link", { name: "Briefs", exact: true }).click();
  await expect(page.getByTestId("outbox-row").first()).toContainText("Your CAEDM News Brief");
  await expect(page.getByTestId("outbox-row").first()).toContainText("News brief");
});

test("user guide renders from the docs with a contents list", async ({ page }) => {
  await devSignIn(page);
  await page.getByRole("link", { name: "User guide" }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "User guide" })).toBeVisible();
  await page.getByRole("navigation", { name: "Guide contents" }).getByRole("link", { name: "Your personal news brief" }).click();
  await expect(page).toHaveURL(/#your-personal-news-brief$/);
  await expect(page.getByRole("heading", { level: 2, name: "Your personal news brief" })).toBeInViewport();
});
