import type { FsProvider } from "../fs-provider.js";
import type { ExtractedFile } from "./archive.js";

const ROOT = "/archive";

function readOnly(): never {
  throw new Error("archive filesystem is read-only");
}

/** Normalizes a path to its segments below `/archive`; null when it leaves the root. */
function segments(path: string): string[] | null {
  const out: string[] = [];
  for (const seg of path.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(seg);
  }
  return out;
}

/**
 * Read-only `FsProvider` over files held in memory, rooted at `/archive`. Directories
 * are implied by file paths. Nothing is written, nothing touches disk, and no entry is a
 * symlink (extraction rejects links before a file reaches here).
 */
export class ArchiveFs implements FsProvider {
  /** Directory every scan starts from. */
  readonly root = ROOT;
  private files = new Map<string, Uint8Array>();
  private dirs = new Map<string, Set<string>>();

  constructor(files: ExtractedFile[]) {
    this.dirs.set("", new Set());
    for (const f of files) {
      const parts = f.path.split("/").filter(Boolean);
      if (parts.length === 0) continue;
      this.files.set(parts.join("/"), f.bytes);
      for (let i = 0; i < parts.length; i++) {
        const dir = parts.slice(0, i).join("/");
        let kids = this.dirs.get(dir);
        if (!kids) this.dirs.set(dir, (kids = new Set()));
        kids.add(parts[i]);
        if (i < parts.length - 1 && !this.dirs.has(parts.slice(0, i + 1).join("/"))) {
          this.dirs.set(parts.slice(0, i + 1).join("/"), new Set());
        }
      }
    }
  }

  private key(path: string): string | null {
    const segs = segments(path);
    if (!segs) return null;
    if (segs[0] !== "archive") return null;
    return segs.slice(1).join("/");
  }

  async readFile(path: string): Promise<string> {
    return new TextDecoder("utf-8").decode(await this.readBytes(path));
  }

  async readBytes(path: string): Promise<Uint8Array> {
    const key = this.key(path);
    const bytes = key === null ? undefined : this.files.get(key);
    if (!bytes) throw new Error(`ENOENT: ${path}`);
    return bytes;
  }

  async exists(path: string): Promise<boolean> {
    const key = this.key(path);
    return key !== null && (this.files.has(key) || this.dirs.has(key));
  }

  async readDir(path: string): Promise<string[]> {
    const key = this.key(path);
    const kids = key === null ? undefined : this.dirs.get(key);
    if (!kids) throw new Error(`ENOTDIR: ${path}`);
    return [...kids].sort();
  }

  async readDirAll(path: string): Promise<string[]> {
    return this.readDir(path);
  }

  async isDirectory(path: string): Promise<boolean> {
    const key = this.key(path);
    return key !== null && this.dirs.has(key);
  }

  async isSymlink(_path: string): Promise<boolean> {
    return false;
  }

  async getFileMode(_path: string): Promise<number | null> {
    return null;
  }

  async writeFile(_path: string, _content: string): Promise<void> {
    readOnly();
  }
  async mkdir(_path: string, _options?: { recursive?: boolean }): Promise<void> {
    readOnly();
  }
  async renameFile(_from: string, _to: string): Promise<void> {
    readOnly();
  }
  async atomicWriteFile(_path: string, _content: string): Promise<void> {
    readOnly();
  }
  async removeFile(_path: string): Promise<void> {
    readOnly();
  }
  async setFileMode(_path: string, _mode: number): Promise<void> {
    readOnly();
  }

  joinPath(...parts: string[]): string {
    const joined = parts.filter((p) => p !== "").join("/");
    return joined.startsWith("/") ? "/" + (segments(joined) ?? []).join("/") : (segments(joined) ?? []).join("/");
  }

  dirname(path: string): string {
    const segs = path.split("/").filter(Boolean);
    segs.pop();
    return (path.startsWith("/") ? "/" : "") + segs.join("/");
  }

  async homedir(): Promise<string> {
    return ROOT;
  }

  cwd(): string {
    return ROOT;
  }
}
