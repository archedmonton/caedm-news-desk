import { COLORS, emailButton, emailLayout, esc, FONT, priorityPill, safeHref } from "./layout";
import type { RenderedEmail } from "./emails";

/**
 * Announcement text is plain text with a little formatting, so a developer can write it without HTML:
 * a blank line starts a new paragraph, "## " a section heading, "- " a bullet and "1. " a numbered step;
 * **bold**, [link text](https://…) and {P0}…{P3} (priority labels) work inside any line.
 */
const INLINE = /\*\*(.+?)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\{(P[0-3])\}/g;
const PRIORITY_TEXT = { P0: "P0 Critical", P1: "P1 High", P2: "P2 Standard", P3: "P3 Background" } as const;

function inlineHtml(raw: string) {
  let out = "";
  let last = 0;
  for (const m of raw.matchAll(INLINE)) {
    out += esc(raw.slice(last, m.index));
    if (m[1] !== undefined) out += `<strong>${esc(m[1])}</strong>`;
    else if (m[2] !== undefined) out += `<a href="${safeHref(m[3])}" style="color:${COLORS.P2};text-decoration:underline">${esc(m[2])}</a>`;
    else out += priorityPill(m[4] as keyof typeof PRIORITY_TEXT);
    last = m.index + m[0].length;
  }
  return out + esc(raw.slice(last));
}

const inlineText = (raw: string) =>
  raw.replace(INLINE, (_all, bold, label, url, p) => bold ?? (label ? `${label} (${url})` : PRIORITY_TEXT[p as keyof typeof PRIORITY_TEXT]));

type Block = { type: "p"; lines: string[] } | { type: "h"; lines: string[] } | { type: "ul" | "ol"; items: string[] };

export function parseAnnouncement(body: string): Block[] {
  const blocks: Block[] = [];
  for (const line of body.replace(/\r\n?/g, "\n").split("\n")) {
    const t = line.trim();
    const prev = blocks.at(-1);
    if (!t) {
      blocks.push({ type: "p", lines: [] });
      continue;
    }
    const bullet = t.match(/^[-*]\s+(.*)$/);
    const step = t.match(/^\d+[.)]\s+(.*)$/);
    if (t.startsWith("## ")) blocks.push({ type: "h", lines: [t.slice(3).trim()] });
    else if (bullet || step) {
      const type = bullet ? "ul" : "ol";
      const item = (bullet ?? step)![1];
      if (prev?.type === type) prev.items.push(item);
      else blocks.push({ type, items: [item] });
    } else if (prev?.type === "p") prev.lines.push(t);
    else blocks.push({ type: "p", lines: [t] });
  }
  return blocks.filter((b) => ("lines" in b ? b.lines.length : b.items.length));
}

function blocksHtml(blocks: Block[]) {
  return blocks
    .map((b) => {
      if (b.type === "h")
        return `<h2 style="font-family:${FONT};font-size:13px;font-weight:bold;text-transform:uppercase;letter-spacing:.06em;color:${COLORS.goldText};padding-bottom:4px;border-bottom:2px solid ${COLORS.gold};margin:28px 0 8px 0">${inlineHtml(b.lines[0])}</h2>`;
      if (b.type === "p") return `<p style="margin:14px 0 0 0">${b.lines.map(inlineHtml).join("<br>")}</p>`;
      // Tables rather than <ul>/<ol>: Outlook desktop indents real lists unpredictably.
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:10px 0 0 0;font-family:${FONT};font-size:14px;line-height:1.6">${b.items
        .map(
          (item, i) =>
            `<tr><td valign="top" width="26" style="padding:3px 0;font-weight:bold;color:${COLORS.accent}">${b.type === "ol" ? `${i + 1}.` : "&#8226;"}</td><td style="padding:3px 0;color:${COLORS.ink}">${inlineHtml(item)}</td></tr>`,
        )
        .join("")}</table>`;
    })
    .join("");
}

function blocksText(blocks: Block[]) {
  return blocks
    .map((b) => {
      if (b.type === "h") return inlineText(b.lines[0]).toUpperCase();
      if (b.type === "p") return b.lines.map(inlineText).join("\n");
      return b.items.map((item, i) => `${b.type === "ol" ? `${i + 1}.` : "-"} ${inlineText(item)}`).join("\n");
    })
    .join("\n\n");
}

export type AnnouncementContent = {
  subject: string;
  heading: string;
  body: string;
  /** Optional call to action; both parts or neither. */
  buttonLabel?: string | null;
  buttonUrl?: string | null;
  signOff: string;
};

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? "";

export function renderAnnouncement(
  c: AnnouncementContent,
  opts: { recipientName: string; appUrl: string; test?: boolean },
): RenderedEmail {
  const blocks = parseAnnouncement(c.body);
  const greeting = firstName(opts.recipientName) ? `Hello ${firstName(opts.recipientName)},` : "Hello,";
  const button = c.buttonLabel && c.buttonUrl ? { label: c.buttonLabel, url: c.buttonUrl } : null;
  const signOff = c.signOff.trim().split(/\r?\n/);
  const subject = opts.test ? `[Test] ${c.subject}` : c.subject;
  const testBanner = opts.test
    ? `<p style="margin:18px 0 0 0;padding:10px 12px;border:1px solid #f59e0b;border-radius:6px;background-color:#fffbeb;color:#78350f;font-size:13px"><strong>Test.</strong> Only you received this copy. Staff get it without this note when you send it.</p>`
    : "";
  const html = emailLayout({
    title: c.heading,
    preheader: c.heading === c.subject ? blocksText(blocks).slice(0, 120) : c.subject,
    kind: "account",
    footerNote: "You're receiving this because you have a CAEDM News Desk account.",
    body: `${testBanner}<p style="margin:18px 0 0 0">${esc(greeting)}</p>${blocksHtml(blocks)}${button ? emailButton(button.url, button.label) : ""}<p style="margin:${button ? "4px" : "20px"} 0 0 0">${signOff.map(esc).join("<br>")}</p>`,
  });
  const text = [
    ...(opts.test ? ["TEST: only you received this copy.", ""] : []),
    c.heading,
    "",
    greeting,
    "",
    blocksText(blocks),
    ...(button ? ["", `${button.label}: ${safeHref(button.url) === "#" ? "" : button.url}`] : []),
    "",
    ...signOff,
    "",
    `CAEDM News Desk: ${opts.appUrl}`,
  ].join("\n");
  return { subject, html, text };
}
