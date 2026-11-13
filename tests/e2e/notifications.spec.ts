import { expect, test } from "@playwright/test";
import { devSignIn } from "./helpers";

test.describe.configure({ mode: "serial" });

test("a member turns the brief on and off, picks topics, and limits alerts; every choice persists", async ({ page }) => {
  await devSignIn(page, "Dev Member");
  await page.goto("/notifications");
  await page.waitForLoadState("networkidle");
  const bar = page.getByTestId("save-bar");
  await expect(bar).toContainText("All changes saved.");
  await expect(page.getByRole("button", { name: "Save my notifications" })).toBeDisabled();
  // Members don't handle access requests, so that choice isn't offered.
  await expect(page.getByRole("switch", { name: /Access requests/ })).toHaveCount(0);
  await expect(page.getByText("Security notices", { exact: true })).toBeVisible();

  const brief = page.getByRole("switch", { name: "Email me a daily news brief" });
  await brief.check();
  await expect(page.getByLabel("Delivery time")).toBeVisible();
  for (const id of ["local", "partners", "canada", "vatican", "world", "other"]) await page.locator(`#brief-${id}`).uncheck();
  await page.getByRole("button", { name: "Save my notifications" }).click();
  await expect(bar).toContainText("Choose at least one kind of news for your brief");

  await page.locator("#brief-vatican").check();
  // The day pills are labels around visually hidden checkboxes: click them as a person would.
  for (const [short, day] of [["Sun", "Sunday"], ["Sat", "Saturday"]]) {
    await page.getByText(short, { exact: true }).click();
    await expect(page.getByRole("checkbox", { name: day })).not.toBeChecked();
  }
  await page.getByRole("radio", { name: /Critical and high priority/ }).check();
  await page.getByText("Only some topics (optional)", { exact: true }).click();
  await page.getByRole("switch", { name: /Limit high-priority alerts/ }).check();
  for (const id of ["local", "partners", "canada", "world", "other"]) await page.locator(`#alert-${id}`).uncheck();
  await page.locator("#alert-vatican").check();
  await expect(bar).toContainText("You have unsaved changes");
  await page.getByRole("button", { name: "Save my notifications" }).click();
  await expect(bar).toContainText("Saved. Your emails go to dev.member@caedm.ca.");

  await page.reload();
  await expect(page.getByTestId("brief-summary")).toContainText(/Weekdays at .*Vatican & Pope/);
  await expect(page.locator("#brief-vatican")).toBeChecked();
  await expect(page.locator("#brief-local")).not.toBeChecked();
  await expect(page.getByRole("radio", { name: /Critical and high priority/ })).toBeChecked();
  await expect(page.getByRole("switch", { name: /Limit high-priority alerts/ })).toBeChecked();
  await expect(page.locator("#alert-vatican")).toBeChecked();
  await expect(page.locator("#alert-local")).not.toBeChecked();

  // Turning the brief off hides its options but keeps them for next time.
  await brief.uncheck();
  await expect(page.getByLabel("Delivery time")).toBeHidden();
  await expect(page.getByTestId("brief-summary")).toContainText("Your daily brief is off");
  await page.getByRole("button", { name: "Save my notifications" }).click();
  await expect(bar).toContainText("Saved.");
  await page.reload();
  await expect(brief).not.toBeChecked();
  await brief.check();
  await expect(page.getByTestId("brief-summary")).toContainText(/Weekdays at .*Vatican & Pope/);

  // My account summarises the same choices.
  await page.goto("/account");
  await expect(page.getByTestId("account-notifications")).toContainText("Critical and high priority");
});

test("one person's choices don't change a colleague's", async ({ page, browser }) => {
  await devSignIn(page, "Dev Manager");
  await page.goto("/notifications");
  await page.waitForLoadState("networkidle");
  const before = await page.getByTestId("brief-summary").textContent();
  const member = await (await browser.newContext()).newPage();
  await devSignIn(member, "Dev Member");
  await member.goto("/notifications");
  await member.waitForLoadState("networkidle");
  await member.getByRole("radio", { name: /No alert emails/ }).check();
  await member.getByRole("button", { name: "Save my notifications" }).click();
  await expect(member.getByTestId("save-bar")).toContainText("Saved.");
  await member.context().close();
  await page.reload();
  await expect(page.getByTestId("brief-summary")).toHaveText(before!);
});
