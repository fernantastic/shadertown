const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function fromBase64(value: string) {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0));
}

export function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

export async function importSpacesKey(value: string) {
  const bytes = fromBase64(value);
  if (bytes.length !== 32) throw new Error("ATPROTO_STORAGE_KEY must be 32 bytes encoded as base64");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function sealSpacesData(key: CryptoKey, label: string, value: string): Promise<ArrayBuffer> {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: encoder.encode(label) }, key, encoder.encode(value));
  const sealed = new Uint8Array(nonce.length + body.byteLength);
  sealed.set(nonce);
  sealed.set(new Uint8Array(body), nonce.length);
  return sealed.buffer;
}

export async function unsealSpacesData(key: CryptoKey, label: string, value: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(value);
  const body = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: encoder.encode(label) }, key, bytes.subarray(12));
  return decoder.decode(body);
}
