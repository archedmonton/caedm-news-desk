import { and, eq } from "drizzle-orm";
import type { DB } from "../db/client";
import { users } from "../db/schema";

/** Comma-separated, de-duplicated recipient list. */
export function joinRecipients(...lists: (string | string[] | null | undefined)[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of lists.flat()) {
    for (const addr of String(item ?? "").split(",")) {
      const a = addr.trim().toLowerCase();
      if (a && !seen.has(a)) {
        seen.add(a);
        out.push(a);
      }
    }
  }
  return out.join(", ");
}

const active = eq(users.status, "active");

export async function accessRequestRecipients(db: DB) {
  const admins = await db
    .select({ email: users.email })
    .from(users)
    .where(and(active, eq(users.role, "admin"), eq(users.notifyAccessRequests, true)));
  return joinRecipients(admins.map((a) => a.email));
}
