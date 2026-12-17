"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { ActionState } from "@/components/forms";
import { announcementRecipients, sendAnnouncement, sendAnnouncementTest } from "@/lib/announcements";
import { audit } from "@/lib/audit";
import { requireDeveloper, setViewAs } from "@/lib/auth/session";
import { ANNOUNCEMENT_AUDIENCES, ROLES } from "@/lib/db/schema";
import { grantDeveloper, revokeDeveloper } from "@/lib/developer";
import { env } from "@/lib/env";
import { renderAnnouncement } from "@/lib/notify/templates/announcement";
import { parseOpId } from "@/lib/op-id";

const fail = (e: unknown): ActionState => ({
  error: e instanceof z.ZodError ? (e.issues[0]?.message ?? "Please check the form.") : (e as Error).message,
});

/** Pages and actions then behave exactly as for that role, until the developer returns to their own view. */
export async function viewAsAction(fd: FormData) {
  const user = await requireDeveloper();
  const role = z.enum(ROLES).nullable().parse(fd.get("role") || null);
  await setViewAs(role);
  await audit(role ? "developer.view_as" : "developer.view_as_ended", "user", user.id, user.id, role ? { role } : undefined);
  redirect(role ? "/" : "/developer");
}

export async function grantDeveloperAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const user = await requireDeveloper();
    const userId = z.coerce.number({ message: "Choose a person." }).int().positive("Choose a person.").parse(fd.get("userId"));
    const password = String(fd.get("password") ?? "");
    const r = await grantDeveloper({ userId, password }, { id: user.id, name: user.name || user.email }, undefined, undefined, "after-response");
    revalidatePath("/", "layout");
    return { ok: true, message: `${r.name || r.email} is now a developer. They've been emailed a security notice.`, notificationId: r.notificationId };
  } catch (e) {
    return fail(e);
  }
}

export async function revokeDeveloperAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const user = await requireDeveloper();
    const r = await revokeDeveloper(z.coerce.number().int().positive().parse(fd.get("userId")), user.id);
    revalidatePath("/", "layout");
    return { ok: true, message: `${r.name || r.email} no longer has developer access. They're still an administrator.` };
  } catch (e) {
    return fail(e);
  }
}

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null);

const Content = z
  .object({
    subject: z.string().trim().min(1, "Add a subject.").max(150, "Keep the subject to 150 characters or fewer."),
    heading: z.string().trim().min(1, "Add a heading.").max(150, "Keep the heading to 150 characters or fewer."),
    body: z.string().trim().min(1, "Write the message.").max(20_000, "The message is too long."),
    buttonLabel: optional(40),
    buttonUrl: optional(500).refine((v) => !v || /^https?:\/\/\S+$/.test(v), "The button link must start with https://"),
    signOff: z.string().trim().min(1, "Add a sign-off, such as your name.").max(300),
  })
  .refine((c) => !c.buttonLabel === !c.buttonUrl, "Give the button both a label and a link, or leave both empty.");

/** One form, three buttons: preview it, send a test to yourself, or send it to the chosen people. */
export async function announcementAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const user = await requireDeveloper();
    const content = Content.parse({
      subject: fd.get("subject") ?? "",
      heading: fd.get("heading") ?? "",
      body: fd.get("body") ?? "",
      buttonLabel: fd.get("buttonLabel") ?? "",
      buttonUrl: fd.get("buttonUrl") ?? "",
      signOff: fd.get("signOff") ?? "",
    });
    const actor = { id: user.id, name: user.name || user.email, email: user.email };
    const intent = fd.get("intent");

    if (intent === "preview") {
      const html = renderAnnouncement(content, { recipientName: actor.name, appUrl: env().APP_URL }).html;
      return { ok: true, preview: html };
    }
    if (intent === "test") {
      const notificationId = await sendAnnouncementTest(content, actor, undefined, undefined, "after-response");
      return { ok: true, message: `Test sent to ${user.email}.`, notificationId };
    }
    if (intent !== "send") throw new Error("Choose Preview, Send a test to me or Send.");

    const audience = z.enum(ANNOUNCEMENT_AUDIENCES).parse(fd.get("audience"));
    const selectedIds = fd.getAll("recipient").map(Number).filter(Number.isInteger);
    const expected = Number(fd.get("expectedCount"));
    // The confirmation named a number of people; if the list changed since the page loaded, say so instead of sending.
    if (Number.isInteger(expected) && expected !== (await announcementRecipients(audience, selectedIds)).length) {
      return { error: "The list of recipients has changed since this page loaded. Reload the page and check it before sending." };
    }
    const r = await sendAnnouncement({ ...content, audience, selectedIds, opId: parseOpId(fd) }, actor, undefined, undefined, "after-response");
    revalidatePath("/developer/announcements");
    return {
      ok: true,
      message: `Sent to ${r.recipients} ${r.recipients === 1 ? "person" : "people"}. Follow delivery under Email outbox → Announcements.`,
    };
  } catch (e) {
    return fail(e);
  }
}
