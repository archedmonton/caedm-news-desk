import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { announcementHistory, announcementRecipients, announcementTemplates, sendAnnouncement, sendAnnouncementTest } from "@/lib/announcements";
import { hashPassword } from "@/lib/auth/password";
import { viewAsRole } from "@/lib/auth/session";
import { first } from "@/lib/db/client";
import { auditLogs, notifications, users, type Role } from "@/lib/db/schema";
import { developerContact, grantDeveloper, listDevelopers, revokeDeveloper } from "@/lib/developer";
import { hasWaitingEmails } from "@/lib/notify/deliver";
import { testDb } from "./helpers";

type DB = Awaited<ReturnType<typeof testDb>>;
const NOW = Date.UTC(2026, 10, 13, 18);
const PASSWORD = "developer password 1";

async function person(db: DB, email: string, extra: Partial<typeof users.$inferInsert> = {}) {
  return (await db.insert(users).values({ email, name: email.split("@")[0].replace(".", " "), status: "active", role: "member", ...extra }).returning())[0];
}

const content = { subject: "Update", heading: "What's new", body: "Hello **all**.", buttonLabel: null, buttonUrl: null, signOff: "Ruban" };

describe("developer access", () => {
  let db: DB;
  let dev: Awaited<ReturnType<typeof person>>;
  beforeEach(async () => {
    db = await testDb();
    dev = await person(db, developerContact().email, { role: "admin", isDeveloper: true, passwordHash: await hashPassword(PASSWORD) });
  });

  it("is given only with the developer's password, makes the person an administrator, and emails them", async () => {
    const successor = await person(db, "successor.person@caedm.ca");
    await expect(grantDeveloper({ userId: successor.id, password: "wrong password!!" }, { id: dev.id, name: "Ruban" }, db, NOW)).rejects.toThrow(
      "That isn't your current password.",
    );
    await grantDeveloper({ userId: successor.id, password: PASSWORD }, { id: dev.id, name: "Ruban" }, db, NOW);
    const after = (await first(db.select().from(users).where(eq(users.id, successor.id))))!;
    expect(after).toMatchObject({ role: "admin", isDeveloper: true });
    const mail = (await first(db.select().from(notifications).where(eq(notifications.recipient, successor.email))))!;
    expect(mail.kind).toBe("security");
    expect(mail.subject).toBe("You now have developer access to CAEDM News Desk");
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "user.developer_granted"))).length).toBe(1);
    expect((await listDevelopers(db)).map((d) => d.email).sort()).toEqual([developerContact().email, successor.email].sort());
  });

  it("can't be given to someone who hasn't signed up, or given twice", async () => {
    const invited = await person(db, "invited.person@caedm.ca", { status: "invited" });
    await expect(grantDeveloper({ userId: invited.id, password: PASSWORD }, { id: dev.id, name: "Ruban" }, db)).rejects.toThrow(/signed up/);
    await expect(grantDeveloper({ userId: dev.id, password: PASSWORD }, { id: dev.id, name: "Ruban" }, db)).rejects.toThrow(/already a developer/);
  });

  it("can be removed by another developer, never by yourself, and never from the primary developer", async () => {
    const second = await person(db, "second.dev@caedm.ca", { role: "admin", isDeveloper: true });
    await expect(revokeDeveloper(second.id, second.id, db)).rejects.toThrow(/your own developer access/);
    await expect(revokeDeveloper(dev.id, second.id, db)).rejects.toThrow(/primary developer/);
    await revokeDeveloper(second.id, dev.id, db);
    const after = (await first(db.select().from(users).where(eq(users.id, second.id))))!;
    expect(after).toMatchObject({ isDeveloper: false, role: "admin" });
  });
});

describe("viewing as another role", () => {
  it("only ever lowers access, and ignores anything that isn't a role", () => {
    expect(viewAsRole("manager", "admin")).toBe("manager");
    expect(viewAsRole("member", "admin")).toBe("member");
    expect(viewAsRole("admin", "admin")).toBe("admin");
    expect(viewAsRole("admin", "manager" as Role)).toBeNull();
    expect(viewAsRole("superuser", "admin")).toBeNull();
    expect(viewAsRole(undefined, "admin")).toBeNull();
  });
});

describe("announcements", () => {
  let db: DB;
  let dev: Awaited<ReturnType<typeof person>>;
  beforeEach(async () => {
    db = await testDb();
    dev = await person(db, developerContact().email, { role: "admin", isDeveloper: true, name: "Ruban Peppin" });
    await person(db, "active.one@caedm.ca");
    await person(db, "invited.one@caedm.ca", { status: "invited" });
    await person(db, "disabled.one@caedm.ca", { status: "disabled" });
  });
  const actor = () => ({ id: dev.id, name: "Ruban Peppin", email: dev.email });

  it("go to the chosen audience and never to disabled accounts", async () => {
    const emails = async (...a: Parameters<typeof announcementRecipients>) => (await announcementRecipients(...a)).map((p) => p.email).sort();
    expect(await emails("active", [], db)).toEqual(["active.one@caedm.ca", dev.email].sort());
    expect(await emails("invited", [], db)).toEqual(["invited.one@caedm.ca"]);
    expect(await emails("everyone", [], db)).toHaveLength(3);
    const disabled = (await first(db.select().from(users).where(eq(users.email, "disabled.one@caedm.ca"))))!;
    const invited = (await first(db.select().from(users).where(eq(users.email, "invited.one@caedm.ca"))))!;
    expect(await emails("selected", [disabled.id, invited.id], db)).toEqual(["invited.one@caedm.ca"]);
    expect(await emails("selected", [], db)).toEqual([]);
  });

  it("send each person their own copy from notifications@, with replies to the developer, exactly once per click", async () => {
    const opId = "6f1c2a7e-1111-4222-8333-944455556666";
    const r = await sendAnnouncement({ ...content, audience: "everyone", opId }, actor(), db, NOW);
    expect(r).toMatchObject({ recipients: 3, duplicate: false });
    const again = await sendAnnouncement({ ...content, audience: "everyone", opId }, actor(), db, NOW + 1000);
    expect(again).toMatchObject({ id: r.id, duplicate: true });

    const copies = await db.select().from(notifications).where(eq(notifications.kind, "announcement"));
    expect(copies).toHaveLength(3);
    expect(new Set(copies.map((c) => c.recipient)).size).toBe(3);
    for (const c of copies) {
      expect(c.status).toBe("simulated"); // live email is off in tests
      expect(c.meta).toMatchObject({ announcementId: r.id, from: "CAEDM News Desk <notifications@caedm.ca>", replyTo: dev.email });
      expect(c.html).not.toContain("Only you received this copy");
    }
    expect(copies.find((c) => c.recipient === "active.one@caedm.ca")!.html).toContain("Hello active,");

    const [h] = await announcementHistory(db);
    expect(h).toMatchObject({ id: r.id, recipientCount: 3, delivered: 3, waiting: 0, problems: 0, sentByName: "Ruban Peppin" });
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "announcement.sent"))).length).toBe(1);
  });

  it("send a test only to the developer", async () => {
    await sendAnnouncementTest(content, actor(), db, NOW);
    const [t] = await db.select().from(notifications).where(eq(notifications.kind, "announcement"));
    expect(t.recipient).toBe(dev.email);
    expect(t.subject).toBe("[Test] Update");
    expect(await announcementHistory(db)).toHaveLength(0);
  });

  it("refuse an empty audience", async () => {
    await expect(sendAnnouncement({ ...content, audience: "selected", selectedIds: [] }, actor(), db, NOW)).rejects.toThrow(/Nobody matches/);
  });

  it("offer templates with the current release and working links", () => {
    const t = announcementTemplates("https://news.example");
    expect(t.map((x) => x.key)).toEqual(["testers", "release", "blank"]);
    expect(t[0].content.body).toContain("[news.example](https://news.example)");
    expect(t[1].content.body).not.toContain("For developers");
  });
});

describe("emails waiting to be sent", () => {
  it("are noticed once they've waited a minute, so a signed-in refresh can send them", async () => {
    const db = await testDb();
    expect(await hasWaitingEmails(db, NOW)).toBe(false);
    await db.insert(notifications).values({ kind: "invite", dedupeKey: "w1", recipient: "a@caedm.ca", subject: "S", status: "pending", createdAt: NOW - 30_000 });
    expect(await hasWaitingEmails(db, NOW)).toBe(false);
    expect(await hasWaitingEmails(db, NOW + 60_000)).toBe(true);
  });
});
