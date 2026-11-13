import { getCurrentUser } from "@/lib/auth/session";
import { readAvatar } from "@/lib/avatars";
import { profilePhotosEnabled } from "@/lib/env";

export const dynamic = "force-dynamic";

/**
 * A profile picture, for signed-in staff only. The URL carries the picture's version, so it can be cached for good
 * and stops working as soon as the picture is replaced or removed.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await getCurrentUser())) return new Response(null, { status: 401 });
  // Initials show wherever a picture can't load.
  if (!profilePhotosEnabled()) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  const id = Number((await params).id);
  const version = new URL(req.url).searchParams.get("v") ?? "";
  if (!Number.isInteger(id) || id <= 0 || !/^[A-Za-z0-9_-]{6,40}$/.test(version)) return new Response(null, { status: 404 });
  let img: Awaited<ReturnType<typeof readAvatar>>;
  try {
    img = await readAvatar(id, version);
  } catch (err) {
    console.error("[avatars]", err instanceof Error ? err.message : err);
    return new Response(null, { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "60" } });
  }
  if (!img) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(new Uint8Array(img.data), {
    headers: {
      "Content-Type": img.contentType,
      "Content-Length": String(img.data.length),
      "Cache-Control": "private, max-age=31536000, immutable",
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}
