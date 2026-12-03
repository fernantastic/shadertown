import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

export function exportItemName(title: string, id: string): string {
  const name = title.replace(/[^a-z0-9._-]+/gi, "-").slice(0, 120) || "sketch";
  const suffix = id.length > 100 || !/^[a-z0-9._~-]+$/i.test(id)
    ? bytesToHex(sha256(new TextEncoder().encode(id)))
    : id;
  return `${name}-${suffix}`;
}
