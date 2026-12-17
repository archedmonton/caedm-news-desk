/**
 * Release history shown on the About page, newest first. Every release bumps `version` in package.json and adds
 * an entry here; tests/unit/releases.test.ts fails if the two disagree. Write highlights for staff, not developers.
 */
export type Release = { version: string; date: string; title: string; highlights: string[] };

export const RELEASES: Release[] = [
  {
    version: "1.1.0",
    date: "2026-12-17",
    title: "About page and developer tools",
    highlights: [
      "New About page with the current version and this release history.",
      "Emails waiting to be sent are picked up within minutes while anyone is signed in, rather than at the next morning run.",
      "For developers: announcement emails to staff, developer access for a successor, and viewing News Desk as another role.",
    ],
  },
  {
    version: "1.0.0",
    date: "2026-11-13",
    title: "Personal notifications and a new Overview",
    highlights: [
      "Notifications & alerts is now personal: choose your brief days, time and topics, and which priority alerts you receive.",
      "Team-wide notification policies moved to Settings.",
      "Redesigned Overview: what needs attention, your follow-ups and source health.",
      "My account shows your role, what it lets you do, and a summary of your emails.",
    ],
  },
  {
    version: "0.7.0",
    date: "2026-11-10",
    title: "Password reset",
    highlights: [
      "Forgot your password? on the sign-in page emails you a reset link.",
      "Administrators can send a reset link from Team management.",
    ],
  },
  {
    version: "0.6.0",
    date: "2026-11-05",
    title: "Help on every page",
    highlights: ["Help on every page, with hints at common sticking points."],
  },
  {
    version: "0.5.0",
    date: "2026-11-02",
    title: "Dependable email",
    highlights: [
      "Pages respond straight away while email is sent in the background.",
      "Duplicate and stuck emails are prevented.",
      "Redesigned invitation email and sign-up page.",
    ],
  },
  {
    version: "0.4.0",
    date: "2026-10-30",
    title: "Personal briefs and team management",
    highlights: [
      "Personal news briefs and Send me a brief now.",
      "Team management: invite staff, promote, and delete accounts, with branded invitations.",
      "Every email goes to the signed-in person's own address.",
      "User guide.",
    ],
  },
  {
    version: "0.3.0",
    date: "2026-10-29",
    title: "CAEDM branding and production setup",
    highlights: ["CAEDM logo, crest and brand colours.", "Ready to run on Vercel and Supabase.", "Change your password from My account."],
  },
  {
    version: "0.2.0",
    date: "2026-10-28",
    title: "Roles, daily brief and live updates",
    highlights: [
      "Administrator, Manager and Member roles, and requests for access.",
      "Daily 8 AM news brief.",
      "Live updates while you're signed in.",
      "Administrators manage news sources.",
    ],
  },
  {
    version: "0.1.0",
    date: "2026-10-28",
    title: "First version",
    highlights: ["News collected from verified sources, with priorities P0 to P3, reviews and follow-ups."],
  },
];

export const APP_VERSION = RELEASES[0].version;

/** The deployed commit, when Vercel provides it. */
export function buildInfo() {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA;
  return { commit: sha ? sha.slice(0, 7) : null, environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development" };
}
