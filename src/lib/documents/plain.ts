/**
 * Text files keep the encoding they came in, so a CSV exported by Excel in
 * Windows-1252 opens just as it did. Only what cannot be written back in that
 * encoding (a replacement with a character it lacks) switches the file to UTF-8,
 * with a byte-order mark so spreadsheet software still detects it.
 */
export type TextEncoding =
  | "utf-8"
  | "utf-8-bom"
  | "utf-16le"
  | "utf-16be"
  | "utf-16le-bare"
  | "utf-16be-bare"
  /** UTF-8 with a few bytes that are not: each is kept as a lone surrogate, and written back as it was. */
  | "utf-8-mixed"
  | "windows-1252";

/** UTF-16 without its mark: mostly ASCII, so every other byte is zero. */
function bareUtf16(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  const length = Math.min(bytes.length, 4096) & ~1;
  if (length < 4 || bytes.length % 2 !== 0) return null;
  let even = 0;
  let odd = 0;
  for (let i = 0; i < length; i += 2) {
    if (bytes[i] === 0) even++;
    if (bytes[i + 1] === 0) odd++;
  }
  const half = length / 2;
  if (odd > half * 0.4 && even < half * 0.05) return "utf-16le";
  if (even > half * 0.4 && odd < half * 0.05) return "utf-16be";
  return null;
}

const strict = new TextDecoder("utf-8", { fatal: true });

/** Length of the valid multi-byte character at `i`, or 0. */
function sequenceLength(bytes: Uint8Array, i: number): number {
  const lead = bytes[i];
  const length = lead >= 0xc2 && lead < 0xe0 ? 2 : lead >= 0xe0 && lead < 0xf0 ? 3 : lead >= 0xf0 && lead < 0xf5 ? 4 : 0;
  if (length === 0 || i + length > bytes.length) return 0;
  for (let k = 1; k < length; k++) if ((bytes[i + k] & 0xc0) !== 0x80) return 0;
  try {
    strict.decode(bytes.subarray(i, i + length));
    return length;
  } catch {
    return 0;
  }
}

/** Reads UTF-8 around stray bytes, or null when the file is not mostly UTF-8. */
function mixedUtf8(bytes: Uint8Array): string | null {
  const parts: string[] = [];
  let valid = 0;
  let stray = 0;
  let from = 0;
  let i = 0;
  while (i < bytes.length) {
    if (bytes[i] < 0x80) {
      i++;
      continue;
    }
    const length = sequenceLength(bytes, i);
    if (length > 0) {
      valid++;
      i += length;
      continue;
    }
    stray++;
    parts.push(strict.decode(bytes.subarray(from, i)), String.fromCharCode(0xdc00 + bytes[i]));
    i++;
    from = i;
  }
  if (valid <= stray) return null;
  parts.push(strict.decode(bytes.subarray(from)));
  return parts.join("");
}

export function decodeText(bytes: Uint8Array): { text: string; encoding: TextEncoding } {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "utf-8-bom" };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le" };
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "utf-16be" };
  }
  const bare = bareUtf16(bytes);
  if (bare) return { text: new TextDecoder(bare).decode(bytes), encoding: `${bare}-bare` };
  try {
    return { text: strict.decode(bytes), encoding: "utf-8" };
  } catch {
    const mixed = mixedUtf8(bytes);
    if (mixed !== null) return { text: mixed, encoding: "utf-8-mixed" };
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "windows-1252" };
  }
}

let cp1252: Map<string, number> | null = null;

function windows1252(): Map<string, number> {
  if (!cp1252) {
    cp1252 = new Map();
    const all = new Uint8Array(256).map((_, i) => i);
    const decoded = new TextDecoder("windows-1252").decode(all);
    for (let i = 0; i < decoded.length; i++) if (!cp1252.has(decoded[i])) cp1252.set(decoded[i], i);
  }
  return cp1252;
}

function utf16(text: string, littleEndian: boolean): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0xfeff, littleEndian);
  for (let i = 0; i < text.length; i++) view.setUint16(2 + i * 2, text.charCodeAt(i), littleEndian);
  return out;
}

function utf8(text: string, bom: boolean): Uint8Array {
  const body = new TextEncoder().encode(text);
  if (!bom) return body;
  const out = new Uint8Array(body.length + 3);
  out.set([0xef, 0xbb, 0xbf]);
  out.set(body, 3);
  return out;
}

export function encodeText(text: string, encoding: TextEncoding): { bytes: Uint8Array; encoding: TextEncoding } {
  switch (encoding) {
    case "utf-8":
      return { bytes: utf8(text, false), encoding };
    case "utf-8-bom":
      return { bytes: utf8(text, true), encoding };
    case "utf-16le":
      return { bytes: utf16(text, true), encoding };
    case "utf-16be":
      return { bytes: utf16(text, false), encoding };
    case "utf-16le-bare":
      return { bytes: utf16(text, true).subarray(2), encoding };
    case "utf-16be-bare":
      return { bytes: utf16(text, false).subarray(2), encoding };
    case "utf-8-mixed": {
      const parts = text.split(/([\udc80-\udcff])/).map((part) =>
        /^[\udc80-\udcff]$/.test(part) ? Uint8Array.of(part.charCodeAt(0) - 0xdc00) : utf8(part, false),
      );
      const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
      let at = 0;
      for (const part of parts) {
        out.set(part, at);
        at += part.length;
      }
      return { bytes: out, encoding };
    }
    case "windows-1252": {
      const table = windows1252();
      const out = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) {
        const byte = table.get(text[i]);
        if (byte === undefined) return { bytes: utf8(text, true), encoding: "utf-8-bom" };
        out[i] = byte;
      }
      return { bytes: out, encoding };
    }
  }
}

/** The most frequent of `, ; tab |` on the first line, or null if none. */
export function detectSeparator(text: string): string | null {
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  let best: string | null = null;
  let bestCount = 0;
  for (const candidate of [";", ",", "\t", "|"]) {
    const count = firstLine.split(candidate).length - 1;
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best;
}
