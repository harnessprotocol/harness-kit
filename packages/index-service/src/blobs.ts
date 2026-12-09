import type { Storage } from "@google-cloud/storage";

/** Same contract as registry-service's BlobStore: a key, once written, never changes. */
export interface BlobStore {
  putImmutable(key: string, content: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
}

export class MemoryBlobStore implements BlobStore {
  private blobs = new Map<string, Uint8Array>();

  async putImmutable(key: string, content: Uint8Array, _contentType?: string): Promise<void> {
    const existing = this.blobs.get(key);
    if (existing && Buffer.compare(existing, content) !== 0) {
      throw new Error(`immutable blob collision at ${key}`);
    }
    if (!existing) this.blobs.set(key, new Uint8Array(content));
  }

  async get(key: string): Promise<Uint8Array | null> {
    const content = this.blobs.get(key);
    return content ? new Uint8Array(content) : null;
  }
}

function status(error: unknown): number | undefined {
  const code = (error as { code?: unknown })?.code;
  return typeof code === "number" ? code : undefined;
}

/**
 * Google Cloud Storage. Writes use `ifGenerationMatch: 0`, so an existing object
 * is never overwritten; keys are content-addressed, so the first write stands.
 */
export class GcsBlobStore implements BlobStore {
  constructor(
    private readonly storage: Storage,
    private readonly bucket: string,
  ) {}

  async putImmutable(key: string, content: Uint8Array, contentType: string): Promise<void> {
    try {
      await this.storage
        .bucket(this.bucket)
        .file(key)
        .save(Buffer.from(content.buffer, content.byteOffset, content.byteLength), {
          contentType,
          resumable: false,
          preconditionOpts: { ifGenerationMatch: 0 },
        });
    } catch (error) {
      if (status(error) === 412) return;
      throw error;
    }
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const [data] = await this.storage.bucket(this.bucket).file(key).download();
      return new Uint8Array(data);
    } catch (error) {
      if (status(error) === 404) return null;
      throw error;
    }
  }
}
