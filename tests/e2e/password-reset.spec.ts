import { expect, test, type Browser, type Page } from "@playwright/test";
import { devSignIn } from "./helpers";

test.describe.configure({ mode: "serial" });

const USER = { email: "reset.person@caedm.ca", password: "e2e original password" };
// A second seeded account, so the administrator test isn't caught by the 2-minute repeat guard.
const OTHER = "used.invite@caedm.ca";

/**
 * Reads the newest reset link sent to `email`, as an administrator in a separate browser. Email is simulated in
 * the e2e environment, so the outbox stands in for the person's mailbox.
 */
async function latestResetLink(browser: Browser, email: string) {
  const admin = await (await browser.newContext()).newPage();
  await devSignIn(admin);
  await admin.goto("/outbox?kind=security");
  await admin.getByTestId("outbox-row").filter({ hasText: email }).filter({ hasText: "Reset your News Desk password" }).first().getByRole("link").first().click();
  const href = await admin.frameLocator("iframe").getByRole("link", { name: "Choose a new password", exact: true }).getAttribute("href");
  await admin.context().close();
  return new URL(href!).pathname;
}

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("forgot password: request a link, choose a new password, and sign in with it", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  await page.getByRole("link", { name: "Forgot your password?" }).click();
  await expect(page.getByRole("heading", { name: "Forgot your password?" })).toBeVisible();
  await page.getByLabel("Work email").fill(USER.email);
  await page.getByRole("button", { name: "Email me a reset link" }).click();
  await expect(page.getByText(/If that address belongs to a News Desk account, we've emailed it a link/)).toBeVisible();

  const link = await latestResetLink(browser, USER.email);
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await expect(page.getByText(USER.email)).toBeVisible();
  await page.getByLabel("New password", { exact: true }).fill("a new e2e passphrase");
  await page.getByLabel("Confirm new password").fill("does not match at all");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByText("Passwords do not match.")).toBeVisible();
  await page.getByLabel("New password", { exact: true }).fill("a new e2e passphrase");
  await page.getByLabel("Confirm new password").fill("a new e2e passphrase");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page).toHaveURL(/\/login\?reset=1$/);
  await expect(page.getByText("Your password has been changed.")).toBeVisible();

  await signIn(page, USER.email, USER.password);
  await expect(page.getByText("Email or password is incorrect.")).toBeVisible();
  await signIn(page, USER.email, "a new e2e passphrase");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();

  // The link works once.
  await page.context().clearCookies();
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "This link has already been used" })).toBeVisible();
});

test("the form gives the same answer for an address without an account", async ({ page }) => {
  await page.goto("/forgot-password");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Work email").fill("not.a.member@caedm.ca");
  await page.getByRole("button", { name: "Email me a reset link" }).click();
  await expect(page.getByText(/If that address belongs to a News Desk account, we've emailed it a link/)).toBeVisible();
  await page.getByLabel("Work email").fill("someone@gmail.com");
  await page.getByRole("button", { name: "Email me a reset link" }).click();
  await expect(page.getByText("Please use your @caedm.ca work email.")).toBeVisible();
});

test("a broken link explains what to do", async ({ page }) => {
  await page.goto("/reset-password/this-link-was-copied-wrong");
  await expect(page.getByRole("heading", { name: "This reset link isn't valid" })).toBeVisible();
  await page.getByRole("link", { name: "Request a new link" }).click();
  await expect(page).toHaveURL(/\/forgot-password$/);
});

test("an administrator sends a reset link from Team management; members can't see it in the outbox", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await devSignIn(page);
  await page.goto("/team");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: `Send a password reset link to ${OTHER}` }).click();
  await expect(page.getByText(`Reset link sent to ${OTHER}. It works for 60 minutes.`)).toBeVisible();
  await expect(page.getByTestId("delivery-status")).toHaveAttribute("data-status", "simulated");

  const member = await (await browser.newContext()).newPage();
  await devSignIn(member, "Dev Member");
  await member.goto("/outbox?kind=security");
  await expect(member.getByTestId("outbox-row").filter({ hasText: OTHER })).toHaveCount(0);
  await member.context().close();

  // The person sets a new password from the administrator's link.
  const link = await latestResetLink(browser, OTHER);
  await page.context().clearCookies();
  await page.goto(link);
  await page.getByLabel("New password", { exact: true }).fill("admin sent passphrase");
  await page.getByLabel("Confirm new password").fill("admin sent passphrase");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByText("Your password has been changed.")).toBeVisible();
  await signIn(page, OTHER, "admin sent passphrase");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
});
