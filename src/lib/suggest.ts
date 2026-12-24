import { anonymize, fold, type Piece } from "./anonymize.ts";
import type { Rule } from "./types.ts";

export type SuggestionKind = "email" | "phone" | "iban" | "ip" | "name";

/** Something no rule covers and that may deserve one. The user decides. */
export type Suggestion = { kind: SuggestionKind; value: string; count: number };

const MAX_SUGGESTIONS = 50;

/** Only bounded repetitions, so a long unbroken text cannot slow these down. */
const EMAIL = /(?<![\w.+%-])[\p{L}\p{N}_.+%-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){0,4}\.\p{L}{2,24}(?![\p{L}\p{N}-])/gu;
const IPV4 = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w]|\.\d)/g;
const IBAN = /(?<![\p{L}\p{N}])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?(?![\p{L}\p{N}])/gu;
/** International (+33…, 0033…), or ten digits starting with 0 written in pairs or as one. */
const PHONE = /(?<![\p{L}\p{N}+.,/-])(?:(?:\+|00)[1-9]\d{0,2}(?:[ .-]?\(0\))?(?:[ .-]?\d{1,4}){2,6}|0[1-9](?:([ .-]?)\d{2})(?:\1\d{2}){3})(?![\p{L}\p{N}]|[.,/-]\d)/gu;

function isIban(value: string): boolean {
  const compact = value.replace(/ /g, "");
  if (compact.length < 15 || compact.length > 34) return false;
  let remainder = 0;
  for (const c of compact.slice(4) + compact.slice(0, 4)) {
    const digits = c >= "A" ? String(c.charCodeAt(0) - 55) : c;
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

const isIp = (value: string) => value.split(".").every((part) => Number(part) <= 255 && String(Number(part)) === part);

function isPhone(value: string): boolean {
  const digits = value.replace(/\(0\)/, "").replace(/\D/g, "").length;
  return digits >= 9 && digits <= 15;
}

const DETECTORS: { kind: SuggestionKind; pattern: RegExp; accept?: (value: string) => boolean }[] = [
  { kind: "email", pattern: EMAIL },
  { kind: "iban", pattern: IBAN, accept: isIban },
  { kind: "phone", pattern: PHONE, accept: isPhone },
  { kind: "ip", pattern: IPV4, accept: isIp },
];

/** "Alice Martin" may leave "Mme Martin" behind: the parts of a rule that names someone. */
function nameParts(rules: Rule[]): string[] {
  const parts = new Set<string>();
  for (const rule of rules) {
    const words = rule.find.trim().split(/\s+/);
    if (words.length < 2 || words.length > 5) continue;
    for (const word of words) if (/^\p{Lu}[\p{L}’'-]{2,}$/u.test(word)) parts.add(word);
  }
  return [...parts];
}

/**
 * Looks through a text for values no rule names: patterns that are hard to
 * mistake, and pieces of names the rules already hold. It misses plenty, a name
 * no rule mentions to begin with, so it never stands for reading the result.
 *
 * `pieces` is the text as the rules cut it, so what they already take care of
 * is left out.
 */
export function suggest(pieces: Piece[], rules: Rule[]): Suggestion[] {
  const text = pieces.map((piece) => piece.text).join("");
  // Where the rules left the text alone, as [start, end[ pairs in order.
  const open: [number, number][] = [];
  let position = 0;
  for (const piece of pieces) {
    if (piece.ruleId === null) open.push([position, position + piece.text.length]);
    position += piece.text.length;
  }
  const untouched = (start: number, end: number): boolean => {
    let low = 0;
    let high = open.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (open[middle][1] <= start) low = middle + 1;
      else high = middle;
    }
    return low < open.length && open[low][0] < end;
  };

  const found = new Map<string, Suggestion & { at: number }>();
  const add = (kind: SuggestionKind, value: string, at: number) => {
    const key = fold(value, true, false);
    const known = found.get(key);
    if (known) known.count += 1;
    else found.set(key, { kind, value, count: 1, at });
  };

  const markers = rules.map((rule) => rule.replace).filter((marker) => marker.length > 1);
  let rest = text;
  for (const { kind, pattern, accept } of DETECTORS) {
    rest = rest.replace(pattern, (...match) => {
      const value = match[0] as string;
      if (accept && !accept(value)) return value;
      // Without a named group, the last two arguments are the place and the text.
      const at = match[match.length - 2] as number;
      if (untouched(at, at + value.length) && !markers.some((marker) => value.includes(marker))) add(kind, value, at);
      // The same characters must not be read again as something else.
      return "\u0000".repeat(value.length);
    });
  }

  const covered = (part: string) =>
    rules.some((rule) => rule.find.trim().length > 0 && fold(rule.find.trim(), true, true) === fold(part, true, true));
  const parts: Rule[] = nameParts(rules)
    .filter((part) => !covered(part))
    .map((part) => ({ id: part, find: part, replace: "", caseSensitive: true, wholeWord: true, ignoreAccents: true }));
  if (parts.length > 0) {
    let at = 0;
    for (const piece of anonymize(rest, parts).sourcePieces) {
      const end = at + piece.text.length;
      // "Alice-Guy" is another name.
      const hyphenated = /[\p{L}\p{N}]-$/u.test(rest.slice(Math.max(0, at - 2), at)) || /^-[\p{L}\p{N}]/u.test(rest.slice(end, end + 2));
      if (piece.ruleId !== null && !hyphenated && untouched(at, end)) add("name", piece.text, at);
      at = end;
    }
  }
  return [...found.values()]
    .sort((a, b) => a.at - b.at)
    .slice(0, MAX_SUGGESTIONS)
    .map(({ kind, value, count }) => ({ kind, value, count }));
}
