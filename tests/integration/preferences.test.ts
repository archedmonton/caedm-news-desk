import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { updateOwnNotifications, updateOwnProfile } from "@/lib/auth/users";
import { first } from "@/lib/db/client";
import { notifications, users } from "@/lib/db/schema";
import { upsertStory } from "@/lib/ingest/collector";
import { processAlerts } from "@/lib/notify/alerts";
import { weekdaysMask } from "@/lib/notify/brief-schedule";
import { runPersonalBriefs } from "@/lib/notify/digest";
import { DEFAULT_PRIORITY_RULES } from "@/lib/priority/rules";
import { getSettings, setSettings } from "@/lib/settings";
import { sourceBySlug, testDb } from "./helpers";

type DB = Awaited<ReturnType<typeof testDb>>;
const at = (iso: string) => Date.parse(iso);
// Wednesday 2026-10-28 is MDT (UTC-6): 07:30 Edmonton = 13:30Z, noon = 18:00Z.
const WED_BRIEF = at("2026-10-28T13:31:00Z");
const NOON = at("2026-10-28T18:00:00Z");

const prefs = { notifyDigest: true, notifyAlerts: "none" as const, notifyAssignments: true, notifyAccessRequests: true };

async function addUser(db: DB, email: string, extra: Partial<typeof users.$inferInsert> = {}) {
  return (await db.insert(users).values({ email, name: email.split("@")[0], status: "active", ...extra }).returning())[0];
}

async function addStory(db: DB, slug: string, title: string, now: number) {
  return (await upsertStory(
    db,
    await sourceBySlug(db, slug),
    { title, url: `https://example.org/${encodeURIComponent(title)}`, publishedAt: now - 3600_000, updatedAt: null, description: null, descriptionSource: "none", categories: [] },
    { now, rules: DEFAULT_PRIORITY_RULES, baseline: false },
  ))!;
}

const row = (db: DB, id: number) => first(db.select().from(users).where(eq(users.id, id)));
const briefFor = async (db: DB, email: string) =>
  (await db.select().from(notifications).where(eq(notifications.recipient, email))).filter((n) => n.kind === "brief");
const alertsFor = async (db: DB, email: string) =>
  (await db.select().from(notifications).where(eq(notifications.recipient, email))).filter((n) => n.kind === "alert");

describe("personal notification preferences", () => {
  let db: DB;
  beforeEach(async () => {
    db = await testDb();
  });

  it("start from the defaults: no brief, every day, all Catholic news, no alerts", async () => {
    const u = await addUser(db, "new.person@caedm.ca");
    expect(await row(db, u.id)).toMatchObject({
      notifyDigest: false,
      digestTime: null,
      briefWeekdays: 127,
      briefTopics: ["local", "partners", "canada", "vatican", "world"],
      notifyAlerts: "none",
      alertTopics: null,
      notifyAssignments: true,
    });
    expect((await getSettings(db)).digestTime).toBe("08:00");
  });

  it("are saved per person: one person's changes never touch anyone else's", async () => {
    const a = await addUser(db, "a@caedm.ca");
    const b = await addUser(db, "b@caedm.ca", { notifyDigest: true, notifyAlerts: "all" });
    const before = await row(db, b.id);
    await updateOwnNotifications(a.id, { ...prefs, digestTime: "06:30", briefWeekdays: weekdaysMask([1, 3, 5]), briefTopics: ["vatican"], notifyAlerts: "p0", alertTopics: null }, db);
    expect(await row(db, a.id)).toMatchObject({ digestTime: "06:30", briefWeekdays: 42, briefTopics: ["vatican"], notifyAlerts: "p0" });
    expect(await row(db, b.id)).toEqual(before);
  });

  it("keep the older columns in step, so a rollback still honours the choice", async () => {
    const a = await addUser(db, "a@caedm.ca");
    await updateOwnNotifications(a.id, { ...prefs, briefWeekdays: 62, briefTopics: ["local", "other"] }, db);
    expect(await row(db, a.id)).toMatchObject({ digestDays: "weekdays", digestScope: "all" });
    await updateOwnNotifications(a.id, { ...prefs, briefWeekdays: 127, briefTopics: ["local"] }, db);
    expect(await row(db, a.id)).toMatchObject({ digestDays: "daily", digestScope: "catholic" });
  });

  it("refuse a brief with no days or no topics, or an alert topic limit with no topics", async () => {
    const a = await addUser(db, "a@caedm.ca");
    await expect(updateOwnNotifications(a.id, { ...prefs, briefWeekdays: 0 }, db)).rejects.toThrow(/at least one day/);
    await expect(updateOwnNotifications(a.id, { ...prefs, briefTopics: ["bogus"] }, db)).rejects.toThrow(/at least one kind of news/);
    await expect(updateOwnNotifications(a.id, { ...prefs, notifyAlerts: "all", alertTopics: [] }, db)).rejects.toThrow(/at least one topic/);
    // A brief that is off keeps its last days and topics for when it's turned back on.
    await updateOwnNotifications(a.id, { ...prefs, notifyDigest: false, briefWeekdays: 0, briefTopics: [] }, db);
    expect(await row(db, a.id)).toMatchObject({ notifyDigest: false, briefWeekdays: 127, briefTopics: ["local", "partners", "canada", "vatican", "world"] });
  });

  it("only let administrators receive access-request emails", async () => {
    const member = await addUser(db, "member@caedm.ca", { role: "member" });
    const admin = await addUser(db, "admin@caedm.ca", { role: "admin" });
    await updateOwnNotifications(member.id, { ...prefs, notifyAccessRequests: true }, db);
    await updateOwnNotifications(admin.id, { ...prefs, notifyAccessRequests: true }, db);
    expect((await row(db, member.id))!.notifyAccessRequests).toBe(false);
    expect((await row(db, admin.id))!.notifyAccessRequests).toBe(true);
  });

  it("change only the name on a profile update", async () => {
    const a = await addUser(db, "a@caedm.ca", { role: "manager" });
    expect(await updateOwnProfile(a.id, "  Anne   Marie  ", db)).toBe("Anne Marie");
    expect(await row(db, a.id)).toMatchObject({ name: "Anne Marie", email: "a@caedm.ca", role: "manager", status: "active" });
    await expect(updateOwnProfile(a.id, " ", db)).rejects.toThrow("Please enter your name.");
  });

  it("are not changed when an administrator saves the notification policies", async () => {
    const a = await addUser(db, "a@caedm.ca", { notifyDigest: true, digestTime: "06:00", notifyAlerts: "p0" });
    const before = await row(db, a.id);
    await setSettings({ digestTime: "09:00", alertMaxPerHour: 1, alertsEnabled: false }, null, db);
    expect(await row(db, a.id)).toEqual(before);
  });
});

describe("briefs follow each person's choices", () => {
  let db: DB;
  beforeEach(async () => {
    db = await testDb();
  });

  it("include only the person's topics", async () => {
    await addUser(db, "vatican.fan@caedm.ca", { notifyDigest: true, digestTime: "07:30", briefTopics: ["vatican"] });
    await addUser(db, "local.only@caedm.ca", { notifyDigest: true, digestTime: "07:30", briefTopics: ["local"] });
    await addStory(db, "vatican-news", "Pope Leo addresses synod", at("2026-10-28T06:00:00Z"));
    await addStory(db, "caedm", "Archdiocese of Edmonton announces new pastoral plan", at("2026-10-28T06:00:00Z"));
    await addStory(db, "alberta-news", "Alberta announces education funding", at("2026-10-28T06:00:00Z"));
    expect((await runPersonalBriefs(db, WED_BRIEF)).sent).toBe(2);
    const [v] = await briefFor(db, "vatican.fan@caedm.ca");
    const [l] = await briefFor(db, "local.only@caedm.ca");
    expect(v.html).toContain("Pope Leo addresses synod");
    expect(v.html).not.toContain("pastoral plan");
    expect(l.html).toContain("pastoral plan");
    expect(l.html).not.toContain("Pope Leo");
    for (const b of [v, l]) expect(b.html).not.toContain("education funding");
    expect(v.text).toContain("Vatican & Pope");
  });

  it("arrive only on the chosen days, once a day", async () => {
    await addUser(db, "mwf@caedm.ca", { notifyDigest: true, digestTime: "07:30", briefWeekdays: weekdaysMask([1, 3, 5]) });
    await addStory(db, "caedm", "Archdiocese news", at("2026-10-27T20:00:00Z"));
    // Tuesday: not a chosen day, so nothing at all is recorded.
    expect(await runPersonalBriefs(db, at("2026-10-27T13:31:00Z"))).toEqual({ sent: 0, empty: 0 });
    expect(await runPersonalBriefs(db, WED_BRIEF)).toEqual({ sent: 1, empty: 0 });
    // A second refresh the same morning doesn't send it again.
    expect(await runPersonalBriefs(db, WED_BRIEF + 10 * 60_000)).toEqual({ sent: 0, empty: 0 });
    expect(await briefFor(db, "mwf@caedm.ca")).toHaveLength(1);
  });

  it("aren't sent to people who turned them off", async () => {
    await addUser(db, "off@caedm.ca", { notifyDigest: false, digestTime: "07:30" });
    await addStory(db, "caedm", "Archdiocese news", at("2026-10-28T06:00:00Z"));
    expect(await runPersonalBriefs(db, WED_BRIEF)).toEqual({ sent: 0, empty: 0 });
  });
});

describe("alerts follow each person's choices", () => {
  let db: DB;
  const P1 = "Misericordia hospital announces new safety model"; // Covenant Health: a partner, P1
  const P0 = "Archbishop of Edmonton hospitalized in emergency"; // the Archdiocese, P0
  beforeEach(async () => {
    db = await testDb();
  });

  it("send each person one email with only the stories they chose", async () => {
    await addUser(db, "all@caedm.ca", { notifyAlerts: "all" });
    await addUser(db, "p0@caedm.ca", { notifyAlerts: "p0" });
    await addUser(db, "vatican.p1@caedm.ca", { notifyAlerts: "all", alertTopics: ["vatican"] });
    await addUser(db, "none@caedm.ca", { notifyAlerts: "none" });
    await addStory(db, "covenant-health", P1, NOON - 60_000);
    await addStory(db, "caedm", P0, NOON - 60_000);
    const r = await processAlerts(db, NOON);
    expect(r).toMatchObject({ status: "created", recipients: 3 });

    const [all] = await alertsFor(db, "all@caedm.ca");
    expect(all.html).toContain(P0);
    expect(all.html).toContain(P1);
    const [p0] = await alertsFor(db, "p0@caedm.ca");
    expect(p0.html).toContain(P0);
    expect(p0.html).not.toContain(P1);
    // P1 outside their topics is left out, but critical news always comes through.
    const [limited] = await alertsFor(db, "vatican.p1@caedm.ca");
    expect(limited.html).toContain(P0);
    expect(limited.html).not.toContain(P1);
    expect(await alertsFor(db, "none@caedm.ca")).toHaveLength(0);
    // Each story is alerted once.
    expect((await processAlerts(db, NOON + 60_000)).status).toBe("none");
  });

  it("apply the hourly limit to each person separately", async () => {
    await setSettings({ alertMaxPerHour: 1 }, null, db);
    await addUser(db, "busy@caedm.ca", { notifyAlerts: "all" });
    await addUser(db, "quiet@caedm.ca", { notifyAlerts: "all" });
    // An older alert that went to several people still counts for each of them.
    await db.insert(notifications).values({ kind: "alert", dedupeKey: "alert:legacy", recipient: "busy@caedm.ca, someone@caedm.ca", subject: "Earlier alert", status: "simulated", createdAt: NOON - 30 * 60_000 });
    await addStory(db, "caedm", P0, NOON - 60_000);
    expect(await processAlerts(db, NOON)).toMatchObject({ status: "created", recipients: 1 });
    const busy = (await alertsFor(db, "busy@caedm.ca")).filter((n) => n.dedupeKey !== "alert:legacy");
    expect(busy).toHaveLength(1);
    expect(busy[0]).toMatchObject({ status: "skipped" });
    expect(busy[0].lastError).toMatch(/Hourly alert limit reached \(1\).*next brief/);
    expect(await alertsFor(db, "quiet@caedm.ca")).toEqual([expect.objectContaining({ status: "simulated" })]);
  });

  it("record stories nobody chose, so they aren't reconsidered later", async () => {
    await addUser(db, "p0@caedm.ca", { notifyAlerts: "p0" });
    await addStory(db, "covenant-health", P1, NOON - 60_000);
    expect(await processAlerts(db, NOON)).toMatchObject({ status: "rate_limited", reason: "No one's alert choices include these stories" });
    expect(await alertsFor(db, "p0@caedm.ca")).toHaveLength(0);
    expect((await processAlerts(db, NOON + 60_000)).status).toBe("none");
  });

  it("stop for everyone when an administrator turns alerts off", async () => {
    await addUser(db, "all@caedm.ca", { notifyAlerts: "all" });
    await setSettings({ alertsEnabled: false }, null, db);
    await addStory(db, "caedm", P0, NOON - 60_000);
    expect((await processAlerts(db, NOON)).status).toBe("disabled");
    expect(await alertsFor(db, "all@caedm.ca")).toHaveLength(0);
  });
});
