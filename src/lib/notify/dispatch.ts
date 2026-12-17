import { after } from "next/server";
import { getDb, type DB } from "../db/client";
import { deliverNotification } from "./deliver";

/**
 * - `now`: send before returning (scheduled refresh, CLI scripts, tests).
 * - `after-response`: reply to the browser first, then send. Used by every button that sends email, so a slow
 *   mail server can't hold the page open until the platform's 504.
 */
export type DeliveryMode = "now" | "after-response";

/**
 * `after()` keeps the serverless function alive until the send finishes (Vercel `waitUntil`), so this is not a
 * fire-and-forget promise. The outbox row is the durable record: if this never runs, the next refresh sends the
 * still-"pending" row, and the atomic claim in deliverNotification stops two senders racing.
 */
/** Stop starting new sends after this long, inside the 60 s function limit; the next refresh sends the rest. */
const BATCH_BUDGET_MS = 35_000;

/**
 * Several emails from one click (an announcement), sent one after another. Whatever doesn't fit in the time
 * budget stays "pending" for the next background refresh rather than being cut off mid-send.
 */
export async function dispatchNotifications(ids: number[], mode: DeliveryMode, db: DB = getDb(), now = Date.now()) {
  if (mode === "now") {
    for (const id of ids) await deliverNotification(id, db, now);
    return;
  }
  after(async () => {
    const started = Date.now();
    for (const id of ids) {
      if (Date.now() - started > BATCH_BUDGET_MS) break;
      try {
        await deliverNotification(id);
      } catch (e) {
        console.error(JSON.stringify({ evt: "email.delivery", id, status: "error", error: (e as Error).message.slice(0, 300) }));
      }
    }
  });
}

export async function dispatchNotification(id: number, mode: DeliveryMode, db: DB = getDb(), now = Date.now()) {
  if (mode === "now") return deliverNotification(id, db, now);
  after(async () => {
    try {
      await deliverNotification(id);
    } catch (e) {
      console.error(JSON.stringify({ evt: "email.delivery", id, status: "error", error: (e as Error).message.slice(0, 300) }));
    }
  });
  return null;
}
