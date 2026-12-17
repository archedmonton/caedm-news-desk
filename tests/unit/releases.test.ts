import { describe, expect, it } from "vitest";
import pkg from "../../package.json";
import { APP_VERSION, RELEASES } from "@/lib/releases";

const parts = (v: string) => v.split(".").map(Number);
const newer = (a: string, b: string) => {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

describe("release history", () => {
  it("matches package.json, so every release records its version", () => {
    expect(APP_VERSION).toBe(pkg.version);
  });

  it("lists releases newest first, with real dates and something to say", () => {
    for (const r of RELEASES) {
      expect(r.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(r.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(r.date))).toBe(false);
      expect(r.highlights.length).toBeGreaterThan(0);
    }
    for (let i = 1; i < RELEASES.length; i++) {
      expect(newer(RELEASES[i - 1].version, RELEASES[i].version), `${RELEASES[i - 1].version} after ${RELEASES[i].version}`).toBe(true);
      expect(RELEASES[i - 1].date >= RELEASES[i].date).toBe(true);
    }
  });
});
