/**
 * Text files keep the encoding they came in, so a CSV exported by Excel in
 * Windows-1252 opens just as it did. Only what cannot be written back in that
 * encoding (a replacement with a character it lacks) switches the file to UTF-8,
 * with a byte-order mark so spreadsheet software still detects it.
 */
export type TextEncoding = "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" | "windows-1252";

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
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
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
