/**
 * Filesystem abstraction all core FILESYSTEM access goes through.
 *
 * One of several injected effects, not the only one: process execution goes
 * through `ProcessRunner`, network and signature verification through the
 * providers in `definitions/`. Core imports no driver for any of them.
 *
 * Surface observation (observe/) assumes `exists` and `isDirectory` are
 * non-throwing boolean probes — a provider that throws from them is out of
 * contract, and observeAllSurfaces catches such throws only as a backstop
 * (degrading that surface, never crashing the sweep).
 */
export interface FsProvider {
  readFile(path: string): Promise<string>;
  /** Optional raw read; the scanner uses it to identify binary files. */
  readBytes?(path: string): Promise<Uint8Array>;
  /**
   * Optional: the first bytes of a file and its full size, for a provider that
   * does not hold large files whole. The scanner prefers it to `readBytes`.
   */
  readHead?(path: string): Promise<{ head: Uint8Array; size: number }>;
  writeFile(path: string, content: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  readDir(path: string): Promise<string[]>;
  /** Optional unfiltered directory listing for security validation. */
  readDirAll?(path: string): Promise<string[]>;
  isDirectory(path: string): Promise<boolean>;
  renameFile(from: string, to: string): Promise<void>;
  /**
   * Optional: replace `path` atomically in one step. A provider whose backend
   * can do the write-temp-then-rename itself (the desktop's Rust command)
   * implements this so the engine never stages a temp path through it.
   *
   * `mode` is the permission to leave on the file, when the engine has an
   * opinion. `replaces` is the exact content the engine last saw at `path`
   * (`null`: the file must not exist); a provider that can check it at the
   * moment of the swap should refuse when the file has changed, closing the
   * window between the engine's own verify and this write.
   */
  atomicWriteFile?(
    path: string,
    content: string,
    options?: { mode?: number; replaces?: string | null },
  ): Promise<void>;
  /** Optional for providers that support transactional delete/rollback. */
  removeFile?(path: string): Promise<void>;
  /** Optional lstat-based safety signal used by capsule validation. */
  isSymlink?(path: string): Promise<boolean>;
  /** Optional POSIX mode support used to preserve sensitive config permissions. */
  getFileMode?(path: string): Promise<number | null>;
  setFileMode?(path: string, mode: number): Promise<void>;
  joinPath(...segments: string[]): string;
  dirname(path: string): string;
  homedir(): Promise<string>;
  cwd(): string;
}
