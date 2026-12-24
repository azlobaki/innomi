import { anonymize, type AnonymizeOptions } from "../anonymize.ts";
import type { Rule } from "../types.ts";
import { record, type Tally } from "./rewrite.ts";

/**
 * A format that writes some characters in code: "é" may be `%C3%A9`, `\u00e9`,
 * `&eacute;` or `=C3=A9`. The rules run on the decoded text; what they do not
 * touch keeps the exact characters it was written with.
 */
export type Codec = {
  /** Matches a run of coded characters. */
  token: RegExp;
  /** Splits a run into decoded pieces, each with the length it takes in the file; null if it means nothing. */
  decode(run: string): { text: string; length: number }[] | null;
  /** Writes a replacement; `written` is what it takes the place of. */
  encode(text: string, written: string): string;
};

type Decoded = { text: string; toWritten(start: number, end: number): [number, number] };

export function decodeWith(source: string, codec: Codec): Decoded | null {
  const textAt: number[] = [];
  const writtenAt: number[] = [];
  const coded: boolean[] = [];
  const parts: string[] = [];
  let length = 0;
  const push = (text: string, at: number, isCoded: boolean) => {
    textAt.push(length);
    writtenAt.push(at);
    coded.push(isCoded);
    parts.push(text);
    length += text.length;
  };
  let cursor = 0;
  let found = false;
  for (const match of source.matchAll(codec.token)) {
    const pieces = codec.decode(match[0]);
    if (!pieces) continue;
    found = true;
    if (match.index > cursor) push(source.slice(cursor, match.index), cursor, false);
    cursor = match.index;
    for (const piece of pieces) {
      push(piece.text, cursor, true);
      cursor += piece.length;
    }
  }
  if (!found) return null;
  if (cursor < source.length) push(source.slice(cursor), cursor, false);

  const segment = (position: number) => {
    let low = 0;
    let high = textAt.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (textAt[middle] <= position) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  return {
    text: parts.join(""),
    toWritten(start, end) {
      const first = segment(start);
      const last = segment(end - 1);
      const lastEnd = last + 1 < writtenAt.length ? writtenAt[last + 1] : source.length;
      return [
        coded[first] ? writtenAt[first] : writtenAt[first] + start - textAt[first],
        coded[last] ? lastEnd : writtenAt[last] + end - textAt[last],
      ];
    },
  };
}

/** Applies the rules to what the text means, and writes the replacements in its format. */
export function rewriteEncoded(
  source: string,
  codec: Codec,
  rules: Rule[],
  tally: Tally,
  options?: AnonymizeOptions,
): string {
  const decoded = decodeWith(source, codec);
  const result = anonymize(decoded?.text ?? source, rules, options);
  if (result.total === 0) return source;
  record(tally, result);
  let out = "";
  let written = 0;
  let position = 0;
  result.sourcePieces.forEach((piece, index) => {
    const end = position + piece.text.length;
    if (piece.ruleId !== null) {
      const [from, to] = decoded ? decoded.toWritten(position, end) : [position, end];
      out += source.slice(written, from) + codec.encode(result.outputPieces[index].text, source.slice(from, to));
      written = to;
    }
    position = end;
  });
  return out + source.slice(written);
}

const utf8 = new TextDecoder("utf-8", { fatal: true });
const utf8Bytes = new TextEncoder();
const hex = (byte: number) => byte.toString(16).toUpperCase().padStart(2, "0");

const latin = new TextDecoder("windows-1252");

/** Decodes a run of `%C3%A9` or `=C3=A9`, three characters a byte. */
function decodeBytes(run: string): { text: string; length: number }[] {
  const bytes = new Uint8Array(run.length / 3).map((_, i) => parseInt(run.slice(i * 3 + 1, i * 3 + 3), 16));
  let text: string;
  try {
    text = utf8.decode(bytes);
  } catch {
    // Older software wrote one byte a character.
    return [...latin.decode(bytes)].map((char) => ({ text: char, length: 3 }));
  }
  return [...text].map((char) => ({ text: char, length: utf8Bytes.encode(char).length * 3 }));
}

export const URL_CODEC: Codec = {
  token: /(?:%[0-9a-f]{2})+/gi,
  decode: decodeBytes,
  // An address written in plain characters stays that way.
  encode: (text, written) => (written.includes("%") ? encodeURIComponent(text) : text),
};

/** Excel writes a line break in a column name as `_x000a_`. */
export const EXCEL_CODEC: Codec = {
  token: /_x[0-9a-f]{4}_/gi,
  decode: (run) => [{ text: String.fromCharCode(parseInt(run.slice(2, 6), 16)), length: run.length }],
  encode: (text) => text,
};

const JSON_ESCAPES: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

export const JSON_CODEC: Codec = {
  token: /\\(?:u[0-9a-f]{4}|["\\/bfnrt])/gi,
  decode: (run) => [
    {
      text: run[1].toLowerCase() === "u" ? String.fromCharCode(parseInt(run.slice(2), 16)) : (JSON_ESCAPES[run[1]] ?? run[1]),
      length: run.length,
    },
  ],
  encode: (text) => JSON.stringify(text).slice(1, -1),
};

/** The names of U+00A0 to U+00FF, in order. */
const LATIN =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml";
const ENTITIES = new Map<string, string>([
  ...LATIN.split(" ").map((name, i): [string, string] => [name, String.fromCharCode(0xa0 + i)]),
  ...Object.entries({
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", OElig: "\u0152", oelig: "\u0153", Scaron: "\u0160",
    scaron: "\u0161", Yuml: "\u0178", ndash: "\u2013", mdash: "\u2014", lsquo: "\u2018", rsquo: "\u2019",
    ldquo: "\u201c", rdquo: "\u201d", hellip: "\u2026", euro: "\u20ac",
  }),
]);

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

export const HTML_CODEC: Codec = {
  token: /&(?:#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,7});/gi,
  decode(run) {
    const body = run.slice(1, -1);
    if (body[0] !== "#") {
      const text = ENTITIES.get(body);
      return text === undefined ? null : [{ text, length: run.length }];
    }
    const point = /^#x/i.test(body) ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    return point > 0 && point <= 0x10ffff ? [{ text: String.fromCodePoint(point), length: run.length }] : null;
  },
  encode: (text) => text.replace(/[&<>"]/g, (c) => HTML_ESCAPES[c]),
};

/** `=C3=A9`, and the "=" that ends a line cut to length. */
export const QUOTED_PRINTABLE_CODEC: Codec = {
  token: /(?:=[0-9a-f]{2}|=\r?\n)+/gi,
  decode(run) {
    // A cut may fall inside a character: decode the bytes without it.
    const breaks = [...run.matchAll(/=\r?\n/g)];
    const pieces = decodeBytes(run.replace(/=\r?\n/g, ""));
    if (breaks.length === 0) return pieces;
    const text = pieces.map((piece) => piece.text).join("");
    return [{ text, length: run.length }];
  },
  encode: (text) =>
    [...text].map((c) => (c === "=" || c > "~" ? [...utf8Bytes.encode(c)].map((b) => `=${hex(b)}`).join("") : c)).join(""),
};
