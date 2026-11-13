import { cn } from "@/lib/utils";

export type AvatarPerson = { id: number; name?: string | null; email?: string | null; avatarVersion?: string | null };

export const avatarUrl = (p: AvatarPerson) => (p.avatarVersion ? `/api/avatars/${p.id}?v=${encodeURIComponent(p.avatarVersion)}` : null);

/** "Maria del Carmen Santos" → "MS"; falls back to the email's first letters. */
export function initials(name?: string | null, email?: string | null) {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length) return (words[0][0] + (words.length > 1 ? words.at(-1)![0] : "")).toUpperCase();
  const local = (email ?? "").split("@")[0].split(/[._-]+/).filter(Boolean);
  return (local.length ? local[0][0] + (local[1]?.[0] ?? "") : "?").toUpperCase();
}

const TONES = [
  "bg-maroon-100 text-maroon-800",
  "bg-gold-100 text-gold-800",
  "bg-cobalt-100 text-cobalt-800",
  "bg-emerald-100 text-emerald-900",
  "bg-violet-100 text-violet-900",
];

/** A circular picture, or initials on a colour that stays the same for each person. Decorative: show the name beside it. */
export function Avatar({ person, size = 32, className }: { person: AvatarPerson; size?: number; className?: string }) {
  const url = avatarUrl(person);
  const box = { width: size, height: size };
  // The initials sit underneath the photo, so they still show if the photo can't be loaded.
  return (
    <span
      aria-hidden
      style={{ ...box, fontSize: Math.max(10, Math.round(size * 0.38)) }}
      className={cn(
        "relative inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full font-semibold",
        TONES[person.id % TONES.length],
        url && "ring-1 ring-line",
        className,
      )}
    >
      {initials(person.name, person.email)}
      {url && (
        // A small same-origin image behind a session check, so Next's image optimizer doesn't apply.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" width={size} height={size} className="absolute inset-0 h-full w-full object-cover" />
      )}
    </span>
  );
}
