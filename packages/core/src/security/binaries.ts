// Files a text scanner cannot read, identified by their leading bytes and never opened.
import type { SecurityFinding } from "@harness-kit/shared";
import { staticFinding } from "./finding.js";

const MAGIC: Array<[type: string, kind: "program" | "archive", bytes: number[]]> = [
  ["ELF program", "program", [0x7f, 0x45, 0x4c, 0x46]],
  ["macOS program", "program", [0xcf, 0xfa, 0xed, 0xfe]],
  ["macOS program", "program", [0xce, 0xfa, 0xed, 0xfe]],
  ["macOS or Java compiled code", "program", [0xca, 0xfe, 0xba, 0xbe]],
  ["Windows program", "program", [0x4d, 0x5a]],
  ["WebAssembly module", "program", [0x00, 0x61, 0x73, 0x6d]],
  ["zip archive", "archive", [0x50, 0x4b, 0x03, 0x04]],
  ["gzip archive", "archive", [0x1f, 0x8b]],
  ["7z archive", "archive", [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]],
  ["rar archive", "archive", [0x52, 0x61, 0x72, 0x21]],
  ["xz archive", "archive", [0xfd, 0x37, 0x7a, 0x58, 0x5a]],
];

export function detectBinary(filePath: string, bytes: Uint8Array, fileSize = bytes.length): SecurityFinding[] {
  // Both checks ask for more than the letters, which ordinary text can hold.
  const tar = String.fromCharCode(...bytes.subarray(257, 262)) === "ustar" && bytes.subarray(0, 100).includes(0);
  const bzip2 = /^BZh[1-9]1AY&SY/.test(String.fromCharCode(...bytes.subarray(0, 10)));
  const hit: (typeof MAGIC)[number] | undefined = tar
    ? ["tar archive", "archive", []]
    : bzip2
    ? ["bzip2 archive", "archive", []]
    : MAGIC.find(
        ([, , magic]) =>
          magic.every((b, i) => bytes[i] === b) &&
          // Two letters also start ordinary text, so a program must hold a zero byte.
          (magic.length > 2 || magic[0] !== 0x4d || bytes.subarray(0, 512).includes(0)),
      );
  if (!hit) return [];
  const [type, kind] = hit;
  const size = fileSize < 1024 ? `${fileSize} B` : `${Math.round(fileSize / 1024)} KB`;
  return [
    staticFinding("binary-file", kind === "program" ? "warning" : "info", "binary_content", `Ships a file the scanner cannot read: ${type}, ${size}`, filePath),
  ];
}
