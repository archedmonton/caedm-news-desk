import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { devSignIn } from "./helpers";

test.describe.configure({ mode: "serial" });

// Seeded in tests/e2e/seed-fixtures.ts.
const USER = { email: "profile.person@caedm.ca", password: "e2e profile password" };

async function signIn(page: Page) {
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  await page.locator("#email").fill(USER.email);
  await page.locator("#password").fill(USER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
}

const picture = (format: "png" | "jpeg") =>
  sharp({ create: { width: 900, height: 600, channels: 3, background: { r: 0, g: 84, b: 147 } } })
    .composite([{ input: Buffer.from('<svg width="900" height="600"><circle cx="450" cy="300" r="200" fill="#E5C047"/></svg>') }])
    [format]()
    .toBuffer();

test("change the display name; it shows everywhere and survives a reload", async ({ page }) => {
  await signIn(page);
  await page.goto("/account");
  await page.waitForLoadState("networkidle");
  const name = page.getByLabel("Display name");
  await expect(name).toHaveValue("Casey Example");

  await name.fill("12345");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByText("Your name needs at least one letter.")).toBeVisible();

  await name.fill("  Casey   Morgan  ");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByText("Saved. You're now shown as Casey Morgan.")).toBeVisible();
  // The sidebar updates without signing out.
  await expect(page.getByTestId("user-box").first()).toContainText("Casey Morgan");
  await page.reload();
  await expect(page.getByLabel("Display name")).toHaveValue("Casey Morgan");
  await expect(page.getByText(USER.email).first()).toBeVisible();
});

// Profile photos are off unless PROFILE_PHOTOS_ENABLED=true, which also reaches the test server.
const PHOTOS = process.env.PROFILE_PHOTOS_ENABLED === "true";

test("profile photos are switched off by default", async ({ page }) => {
  test.skip(PHOTOS, "Profile photos are switched on for this run.");
  await signIn(page);
  await page.goto("/account");
  await expect(page.getByLabel("Display name")).toBeVisible();
  await expect(page.locator("#avatar-file")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /upload photo/i })).toHaveCount(0);
  await expect(page.getByTestId("user-box").first().locator("img")).toHaveCount(0);
  expect((await page.request.get("/api/avatars/1?v=abcdefgh")).status()).toBe(404);
});

test("upload, replace and remove a profile picture", async ({ page, browser }) => {
  test.skip(!PHOTOS, "Profile photos are off; run with PROFILE_PHOTOS_ENABLED=true to test them.");
  test.setTimeout(120_000);
  await signIn(page);
  await page.goto("/account");
  await page.waitForLoadState("networkidle");
  const box = page.getByTestId("user-box").first();
  await expect(box.locator("img")).toHaveCount(0); // initials

  // Unsupported files are refused before anything is uploaded.
  await page.locator("#avatar-file").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(page.getByText("Please choose a JPEG, PNG or WebP picture.")).toBeVisible();

  await page.locator("#avatar-file").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: await picture("png") });
  const dialog = page.getByRole("dialog", { name: "Position your photo" });
  await expect(dialog).toBeVisible();
  const crop = dialog.getByTestId("avatar-crop");
  await crop.focus();
  await page.keyboard.press("+");
  await page.keyboard.press("ArrowLeft");
  await dialog.getByRole("button", { name: "Save photo" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Your profile picture was updated.")).toBeVisible();
  const img = box.locator("img");
  await expect(img).toHaveAttribute("src", /^\/api\/avatars\/\d+\?v=/);
  // Shown straight away, without a reload: the picture has actually loaded, not just been linked.
  await expect(img).toHaveJSProperty("naturalWidth", 256);
  await expect(page.getByTestId("avatar-preview").locator("img")).toHaveJSProperty("naturalWidth", 256);
  const first = (await img.getAttribute("src"))!;

  // Served only to signed-in staff, as a re-encoded WebP.
  const res = await page.request.get(first);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("image/webp");
  expect(res.headers()["x-content-type-options"]).toBe("nosniff");
  const anonymous = await (await browser.newContext()).request.get(new URL(first, page.url()).toString());
  expect(anonymous.status()).toBe(401);

  // Replace it: the address changes and the old one stops working.
  await page.locator("#avatar-file").setInputFiles({ name: "me.jpg", mimeType: "image/jpeg", buffer: await picture("jpeg") });
  await page.getByRole("dialog", { name: "Position your photo" }).getByRole("button", { name: "Save photo" }).click();
  await expect(page.getByText("Your profile picture was updated.")).toBeVisible();
  await expect(img).not.toHaveAttribute("src", first);
  expect((await page.request.get(first)).status()).toBe(404);

  // Other people see it in Team management.
  const admin = await (await browser.newContext()).newPage();
  await devSignIn(admin);
  await admin.goto("/team");
  await expect(admin.getByRole("row").filter({ hasText: USER.email }).locator("img")).toHaveAttribute("src", /^\/api\/avatars\//);
  await admin.context().close();

  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("button", { name: "Remove photo" }).click();
  await expect(page.getByText("Your profile picture was removed. Your initials are shown instead.")).toBeVisible();
  await expect(box.locator("img")).toHaveCount(0);
  await expect(box).toContainText("CM");
});
