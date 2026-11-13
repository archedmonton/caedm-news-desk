/**
 * Minimal server-side client for Supabase Storage's REST API: just what profile pictures need, so no SDK.
 * The key is a secret key (sb_secret_…) or the legacy service_role key. It bypasses Row Level Security, so it must
 * never reach the browser; the bucket stays private and pictures are served through /api/avatars.
 */
export type StorageConfig = {
  url: string;
  key: string;
  bucket: string;
  /** Overridable for tests against a local fake server. */
  timeoutMs?: number;
};

export type BucketInfo = { id: string; public: boolean; file_size_limit: number | null; allowed_mime_types: string[] | null };

/** Largest object we'll read back. Stored pictures are about 10–30 KB. */
const MAX_DOWNLOAD_BYTES = 1024 * 1024;

export class StorageError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export function storageClient(c: StorageConfig) {
  const base = `${c.url.replace(/\/+$/, "")}/storage/v1`;
  const bucket = encodeURIComponent(c.bucket);
  // New-style keys aren't JWTs and go only in `apikey`; the legacy service_role JWT also needs the bearer header.
  const auth: Record<string, string> = c.key.startsWith("eyJ") ? { apikey: c.key, Authorization: `Bearer ${c.key}` } : { apikey: c.key };
  const objectPath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

  async function call(method: string, path: string, init: { body?: BodyInit; headers?: Record<string, string> } = {}) {
    try {
      return await fetch(`${base}${path}`, {
        method,
        body: init.body,
        headers: { ...auth, ...init.headers },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(c.timeoutMs ?? 10_000),
      });
    } catch (err) {
      const reason = err instanceof Error && err.name === "TimeoutError" ? "timed out" : "could not be reached";
      throw new StorageError(`Supabase Storage ${reason}.`);
    }
  }

  async function fail(res: Response, what: string): Promise<never> {
    // Storage error bodies are JSON like {"statusCode":"403","error":"Unauthorized","message":"…"}; never echo headers.
    let detail = "";
    try {
      const j = (await res.json()) as { message?: string; error?: string };
      detail = j.message || j.error || "";
    } catch {}
    throw new StorageError(`Supabase Storage couldn't ${what} (HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}).`, res.status);
  }

  // Storage answers 400 with "not_found" for missing objects in some versions, and 404 in others.
  const isMissing = async (res: Response) => {
    if (res.status === 404) return true;
    if (res.status !== 400) return false;
    try {
      const j = (await res.clone().json()) as { error?: string; statusCode?: string };
      return j.error === "not_found" || j.statusCode === "404";
    } catch {
      return false;
    }
  };

  return {
    async upload(path: string, data: Buffer, contentType: string) {
      const res = await call("POST", `/object/${bucket}/${objectPath(path)}`, {
        body: new Uint8Array(data),
        headers: { "Content-Type": contentType, "x-upsert": "true", "Cache-Control": "no-cache" },
      });
      if (!res.ok) await fail(res, "save the picture");
    },

    async download(path: string): Promise<{ data: Buffer; contentType: string } | null> {
      const res = await call("GET", `/object/authenticated/${bucket}/${objectPath(path)}`);
      if (await isMissing(res)) return null;
      if (!res.ok) await fail(res, "read the picture");
      if (Number(res.headers.get("content-length") ?? 0) > MAX_DOWNLOAD_BYTES) throw new StorageError("Stored picture is unexpectedly large.");
      const data = Buffer.from(await res.arrayBuffer());
      if (data.length > MAX_DOWNLOAD_BYTES) throw new StorageError("Stored picture is unexpectedly large.");
      return { data, contentType: res.headers.get("content-type") ?? "application/octet-stream" };
    },

    async remove(path: string) {
      const res = await call("DELETE", `/object/${bucket}/${objectPath(path)}`);
      if (!res.ok && !(await isMissing(res))) await fail(res, "delete the picture");
    },

    async bucketInfo(): Promise<BucketInfo | null> {
      const res = await call("GET", `/bucket/${bucket}`);
      if (await isMissing(res)) return null;
      if (!res.ok) await fail(res, "read the bucket settings");
      return (await res.json()) as BucketInfo;
    },

    /** Lists at most one object: proves the key can read objects without changing anything. */
    async canList() {
      const res = await call("POST", `/object/list/${bucket}`, {
        body: JSON.stringify({ prefix: "", limit: 1, offset: 0 }),
        headers: { "Content-Type": "application/json" },
      });
      if (!res.ok) await fail(res, "list the bucket");
    },
  };
}

export type StorageClient = ReturnType<typeof storageClient>;
