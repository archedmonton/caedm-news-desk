import { describe, expect, it } from "vitest";
import { parseAnnouncement, renderAnnouncement, type AnnouncementContent } from "@/lib/notify/templates/announcement";

const content = {
  subject: "News Desk update",
  heading: "What's new",
  body: "",
  buttonLabel: "Open CAEDM News Desk",
  buttonUrl: "https://caedm-news-desk.example",
  signOff: "Ruban Peppin\nCAEDM News Desk",
};
const render = (body: string, extra: Partial<AnnouncementContent> = {}, test = false) =>
  renderAnnouncement({ ...content, ...extra, body }, { recipientName: "Marion Haggarty-France", appUrl: "https://caedm-news-desk.example", test });

describe("announcement emails", () => {
  it("turn simple formatting into paragraphs, headings, bullets and numbered steps", () => {
    const blocks = parseAnnouncement("First line\nsame paragraph\n\n## Getting started\n1. One\n2. Two\n\n- A\n- B\nAfter");
    expect(blocks.map((b) => b.type)).toEqual(["p", "h", "ol", "ul", "p"]);
    expect(blocks[0]).toEqual({ type: "p", lines: ["First line", "same paragraph"] });
    expect(blocks[2]).toEqual({ type: "ol", items: ["One", "Two"] });
  });

  it("greet each person by first name and sign off as written", () => {
    const { html, text } = render("Hello there.");
    expect(html).toContain("Hello Marion,");
    expect(text).toContain("Hello Marion,");
    expect(html).toContain("Ruban Peppin<br>CAEDM News Desk");
    expect(html).toContain('href="https://caedm-news-desk.example/"');
  });

  it("support bold, safe links and priority labels, and escape everything else", () => {
    const { html, text } = render('**Bold** <script>alert(1)</script> [Guide](https://caedm.ca/guide) [bad](javascript:alert(1)) {P0} "quoted"');
    expect(html).toContain("<strong>Bold</strong>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain('href="https://caedm.ca/guide"');
    expect(html).not.toMatch(/href="javascript/);
    expect(html).toContain("P0 Critical");
    expect(text).toContain("Guide (https://caedm.ca/guide)");
    expect(text).toContain("P0 Critical");
    expect(text).not.toContain("**");
  });

  it("mark a test copy in the subject and the body", () => {
    const { subject, html, text } = render("Hi", {}, true);
    expect(subject).toBe("[Test] News Desk update");
    expect(html).toContain("Only you received this copy");
    expect(text.startsWith("TEST:")).toBe(true);
    expect(render("Hi").html).not.toContain("Only you received this copy");
  });

  it("leave the button out when it has no link", () => {
    expect(render("Hi", { buttonLabel: null, buttonUrl: null }).html).not.toContain("bgcolor=\"#860038\"");
  });
});
