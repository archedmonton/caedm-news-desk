import { describe, expect, it } from "vitest";
import { initials } from "@/components/avatar";
import { normalizeDisplayName } from "@/lib/auth/users";
import { sniffImageType } from "@/lib/avatars";
import { briefScheduleLabel, EVERY_DAY, MON_TO_FRI, sendsOn, weekdaysLabel, weekdaysMask } from "@/lib/notify/brief-schedule";
import { CATHOLIC_TOPICS, cleanTopics, matchesTopics, NEWS_TOPICS, storyTopics, topicsSummary } from "@/lib/notify/topics";
import { healthSummary, sourceHealth, STALE_AFTER_MS } from "@/lib/source-health";

describe("news topics", () => {
  it("files stories by source type, category and geography", () => {
    expect(storyTopics({ orgType: "archdiocese", category: "archdiocese", geoRelevance: "edmonton" })).toEqual(["local"]);
    // A Catholic school board in Edmonton is both a partner and Edmonton news.
    expect(storyTopics({ orgType: "catholic_partner", category: "catholic_education", geoRelevance: "edmonton" })).toEqual(["local", "partners"]);
    expect(storyTopics({ orgType: "catholic_national", category: "canadian_catholic", geoRelevance: "canada" })).toEqual(["canada"]);
    expect(storyTopics({ orgType: "vatican", category: "vatican", geoRelevance: "international" })).toEqual(["vatican", "world"]);
    expect(storyTopics({ orgType: "government", category: "government_policy", geoRelevance: "alberta" })).toEqual(["other"]);
    // A staff-submitted link counts as Catholic news only through its category.
    expect(storyTopics({ orgType: "manual", category: "vatican", geoRelevance: "international" })).toEqual(["vatican"]);
    expect(storyTopics({ orgType: "manual", category: "other", geoRelevance: "edmonton" })).toEqual(["other"]);
  });

  it("every Catholic source lands in at least one Catholic topic", () => {
    for (const orgType of ["archdiocese", "catholic_partner", "catholic_national", "vatican"])
      for (const geoRelevance of ["edmonton", "alberta", "canada", "international"])
        for (const category of ["other", "community", "event", "healthcare"])
          expect(storyTopics({ orgType, category, geoRelevance }).some((t) => CATHOLIC_TOPICS.includes(t))).toBe(true);
  });

  it("matches, cleans and summarises choices", () => {
    expect(matchesTopics(["local", "partners"], ["partners"])).toBe(true);
    expect(matchesTopics(["other"], CATHOLIC_TOPICS)).toBe(false);
    expect(cleanTopics(["vatican", "bogus", "local", 3])).toEqual(["local", "vatican"]);
    expect(topicsSummary([...NEWS_TOPICS])).toBe("All monitored news");
    expect(topicsSummary([...CATHOLIC_TOPICS])).toBe("All Catholic news");
    expect(topicsSummary(["vatican", "local"])).toBe("Edmonton & Alberta, Vatican & Pope");
    expect(topicsSummary([])).toBe("Nothing selected");
  });
});

describe("brief days", () => {
  it("stores days as a bitmask, Sunday = 0", () => {
    expect(weekdaysMask([1, 2, 3, 4, 5])).toBe(MON_TO_FRI);
    expect(weekdaysMask([0, 1, 2, 3, 4, 5, 6, 9, -1])).toBe(EVERY_DAY);
    expect(sendsOn(MON_TO_FRI, 0)).toBe(false);
    expect(sendsOn(MON_TO_FRI, 3)).toBe(true);
  });

  it("labels common and custom schedules", () => {
    expect(weekdaysLabel(EVERY_DAY)).toBe("Every day");
    expect(weekdaysLabel(MON_TO_FRI)).toBe("Weekdays");
    expect(weekdaysLabel(weekdaysMask([0, 6]))).toBe("Weekends");
    expect(weekdaysLabel(weekdaysMask([1, 3, 5]))).toBe("Mon, Wed, Fri");
    expect(briefScheduleLabel({ digestTime: "07:30", briefWeekdays: weekdaysMask([1, 3]) }, "08:00")).toMatch(/^Mon, Wed at 7:30\sa\.?m\.?$/);
  });
});

describe("source health", () => {
  const now = Date.parse("2026-11-10T18:00:00Z");
  const src = { enabled: true, verified: true, method: "rss", consecutiveFailures: 0, lastSuccessAt: now - 3600_000 };

  it("calls a source stale when it hasn't been read for over 30 hours, even without errors", () => {
    expect(sourceHealth(src, now)).toBe("healthy");
    expect(sourceHealth({ ...src, lastSuccessAt: now - STALE_AFTER_MS - 1 }, now)).toBe("stale");
    // Errors take precedence over staleness.
    expect(sourceHealth({ ...src, lastSuccessAt: now - 5 * 86400_000, consecutiveFailures: 4 }, now)).toBe("failing");
    expect(sourceHealth({ ...src, consecutiveFailures: 1 }, now)).toBe("degraded");
    expect(sourceHealth({ ...src, lastSuccessAt: null }, now)).toBe("pending");
  });

  it("counts disabled sources apart from the monitored ones", () => {
    const s = healthSummary(
      [
        src,
        { ...src, lastSuccessAt: now - 3 * 86400_000 },
        { ...src, consecutiveFailures: 3 },
        { ...src, enabled: false, lastSuccessAt: now - 30 * 86400_000 },
        { ...src, verified: false, enabled: false },
      ],
      now,
    );
    expect(s).toEqual({ monitored: 3, healthy: 1, stale: 1, degraded: 0, failing: 1, pending: 0, disabled: 1 });
  });
});

describe("profiles", () => {
  it("normalises display names and rejects ones that could mislead", () => {
    expect(normalizeDisplayName("  Maria   del  Carmen\tSantos ")).toBe("Maria del Carmen Santos");
    expect(normalizeDisplayName("Ngọc Ánh Trần")).toBe("Ngọc Ánh Trần");
    expect(() => normalizeDisplayName("   ")).toThrow("Please enter your name.");
    expect(() => normalizeDisplayName("x".repeat(101))).toThrow(/100 characters/);
    expect(() => normalizeDisplayName("<script>")).toThrow(/symbols/);
    expect(() => normalizeDisplayName("Admin‮nimda")).toThrow(/symbols/);
    expect(() => normalizeDisplayName("someone@caedm.ca")).toThrow(/not an email/);
    expect(() => normalizeDisplayName("12345")).toThrow(/letter/);
  });

  it("derives initials from the name, then the email", () => {
    expect(initials("Maria del Carmen Santos", "m@caedm.ca")).toBe("MS");
    expect(initials("Ruban", null)).toBe("R");
    expect(initials("", "john.smith@caedm.ca")).toBe("JS");
    expect(initials(null, null)).toBe("?");
  });

  it("recognises images by their bytes, not their name", () => {
    expect(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpeg");
    expect(sniffImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("png");
    expect(sniffImageType(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("webp");
    expect(sniffImageType(Buffer.from("GIF89a"))).toBeNull();
    expect(sniffImageType(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
  });
});
