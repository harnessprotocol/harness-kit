// The copies of listing pictures: where they are stored, and when they are removed.
import { createHash } from "node:crypto";
import { AwsClient } from "aws4fetch";
import { renderCover, type CoverSource } from "./crawl/cover.js";
import type { IndexRepository } from "./repository.js";
import type { ItemCover } from "./types.js";

/** A day: long enough to cache, short enough that a removed copy disappears soon. */
const CACHE = "public, max-age=86400";
/** A file newer than this is left alone: another run may have written it and not saved its item yet. */
const GRACE_MS = 3_600_000;
/** Most copies removed in one sweep. */
const SWEEP_LIMIT = 1000;

/** Public storage for copies. Unlike BlobStore it can delete: a copy must be removable. */
export interface ImageStore {
  put(key: string, content: Uint8Array, contentType: string): Promise<void>;
  /** Removing a key that is not there succeeds. */
  delete(key: string): Promise<void>;
  url(key: string): string;
}

export class MemoryImageStore implements ImageStore {
  readonly objects = new Map<string, { content: Uint8Array; contentType: string }>();

  async put(key: string, content: Uint8Array, contentType: string): Promise<void> {
    this.objects.set(key, { content, contentType });
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  url(key: string): string {
    return `https://images.example/${key}`;
  }
}

export interface R2Config {
  /** The S3 API address of the account, `https://<account>.r2.cloudflarestorage.com`. */
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Where the bucket is served from, without a trailing slash. */
  publicUrl: string;
}

export class R2ImageStore implements ImageStore {
  private readonly client: AwsClient;

  constructor(
    private readonly config: R2Config,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.client = new AwsClient({ accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, service: "s3", region: "auto" });
  }

  private async send(method: "PUT" | "DELETE", key: string, headers: Record<string, string>, body?: Uint8Array): Promise<void> {
    const signed = await this.client.sign(`${this.config.endpoint}/${this.config.bucket}/${key}`, {
      method,
      headers,
      ...(body ? { body: Buffer.from(body) } : {}),
    });
    const res = await this.fetchImpl(signed, { signal: AbortSignal.timeout(30_000) });
    // The status only: the request carries credentials, so nothing else of it is reported.
    if (!res.ok && !(method === "DELETE" && res.status === 404)) throw new Error(`image store ${method} failed: ${res.status}`);
  }

  async put(key: string, content: Uint8Array, contentType: string): Promise<void> {
    await this.send("PUT", key, { "content-type": contentType, "cache-control": CACHE }, content);
  }

  async delete(key: string): Promise<void> {
    await this.send("DELETE", key, {});
  }

  url(key: string): string {
    return `${this.config.publicUrl}/${key}`;
  }
}

const sha = (data: string | Uint8Array, length: number) => createHash("sha256").update(data).digest("hex").slice(0, length);

/**
 * Stores the copy and its license text, or returns the current ones unchanged. Undefined when
 * the image cannot be rendered. Each key is recorded before it is written, so a crash leaves
 * nothing the sweep cannot find.
 */
export async function publishCover(
  repo: IndexRepository,
  images: ImageStore,
  item: { id: string; repo: string; license: string; source: CoverSource },
  current: ItemCover | undefined,
  now: Date,
): Promise<ItemCover | undefined> {
  const folder = `covers/${sha(item.id, 24)}`;
  const key = `${folder}/${sha(item.source.bytes, 16)}.webp`;
  const licenseKey = `${folder}/${sha(item.source.licenseText, 16)}.txt`;
  const cover = { key, licenseKey, url: images.url(key), licenseUrl: images.url(licenseKey), license: item.license, repo: item.repo };
  if (current?.key === key && current.licenseKey === licenseKey) return cover;
  const webp = await renderCover(item.source.bytes);
  if (!webp) return undefined;
  await repo.recordCover(licenseKey, item.id, now.toISOString());
  await images.put(licenseKey, new TextEncoder().encode(item.source.licenseText), "text/plain; charset=utf-8");
  await repo.recordCover(key, item.id, now.toISOString());
  await images.put(key, webp, "image/webp");
  return cover;
}

/**
 * Deletes every stored file no active item uses any more: the item was delisted or went
 * missing, opted out, changed its license or its picture, or an operator hid it. Such an item
 * first loses its cover, so it never points at a deleted file.
 */
export async function sweepCovers(repo: IndexRepository, images: ImageStore, now: Date): Promise<{ removed: number; failed: number }> {
  let removed = 0;
  let failed = 0;
  await repo.clearUnusableCovers();
  for (const key of await repo.staleCovers(SWEEP_LIMIT, new Date(now.getTime() - GRACE_MS).toISOString())) {
    try {
      await images.delete(key);
      await repo.forgetCover(key);
      removed++;
    } catch {
      // To the back of the line, so files that keep failing cannot fill every batch.
      await repo.recordCover(key, "", now.toISOString());
      failed++;
    }
  }
  return { removed, failed };
}
