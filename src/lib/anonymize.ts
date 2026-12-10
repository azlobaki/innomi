import type { Rule } from "./types";

/**
 * A run of text, tagged with the rule that acted on it. `ruleId: null` marks
 * untouched text. A piece with an empty `text` on the output side is a deletion:
 * something was there, and the UI still has a spot to point at.
 */
export type Piece = { text: string; ruleId: string | null };

export type AnonymizeResult = {
  output: string;
  /** The source text, cut at every match, so the UI can highlight what was found. */
  sourcePieces: Piece[];
  /** The same cuts on the output side, so the UI can highlight what was written. */
  outputPieces: Piece[];
  /** Number of occurrences actually replaced, keyed by rule id. */
  counts: Record<string, number>;
  total: number;
};

export const EMPTY_RESULT: AnonymizeResult = {
  output: "",
  sourcePieces: [],
  outputPieces: [],
  counts: {},
  total: 0,
};

function untouched(text: string): Piece[] {
  return text.length > 0 ? [{ text, ruleId: null }] : [];
}

type Candidate = {
  start: number;
  length: number;
  /** Position of the rule in the user's list; used to break ties. */
  order: number;
  rule: Rule;
};

const COMBINING_MARKS = /\p{M}/gu;

/**
 * Lowercases and/or strips accents while guaranteeing that every character
 * keeps its original length, so offsets in the folded copy still address the
 * source text. A handful of code points grow when lowercased (U+0130 "İ"
 * becomes two code units) and ligatures like "œ" have no one-letter base;
 * those are left untouched rather than shifting every index that follows.
 */
export function fold(text: string, lower: boolean, stripAccents: boolean): string {
  if (!lower && !stripAccents) return text;
  let out = "";
  for (const char of text) {
    let next = char;
    // ASCII has no accents: skip the costly normalization for most of a text.
    if (stripAccents && char.charCodeAt(0) > 0x7f) {
      const base = next.normalize("NFD").replace(COMBINING_MARKS, "");
      // A lone combining mark folds to nothing: keep it rather than shift.
      if (base.length === next.length) next = base;
    }
    if (lower) {
      const lowered = next.toLowerCase();
      if (lowered.length === next.length) next = lowered;
    }
    out += next;
  }
  return out;
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && WORD_CHAR.test(char);
}

/** The code point that ends right before `index`, surrogate pairs included. */
function charBefore(text: string, index: number): string | undefined {
  if (index <= 0) return undefined;
  const low = text.charCodeAt(index - 1);
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) return text.slice(index - 2, index);
  return text[index - 1];
}

function charAt(text: string, index: number): string | undefined {
  if (index >= text.length) return undefined;
  const code = text.codePointAt(index);
  return code === undefined ? undefined : String.fromCodePoint(code);
}

/**
 * A whole-word match must not continue a word on either side. A side where the
 * needle itself does not start or end with a letter ("@acme.com", "(x)") has
 * no word to protect, so it is not checked.
 */
function isWholeWord(text: string, start: number, end: number): boolean {
  const first = charAt(text, start);
  const last = charBefore(text, end);
  if (isWordChar(first) && isWordChar(charBefore(text, start))) return false;
  if (isWordChar(last) && isWordChar(charAt(text, end))) return false;
  return true;
}

/**
 * Applies every rule in a single pass over the source text.
 *
 * A naive `for (rule of rules) text = text.replaceAll(...)` re-scans text that
 * previous rules already produced, so `Alice → Bob` followed by `Bob → Carol`
 * would silently turn Alice into Carol. Here each rule only ever matches the
 * original text, and overlapping matches are settled once: leftmost first, then
 * longest, then by rule order.
 */
export function anonymize(text: string, rules: Rule[]): AnonymizeResult {
  const counts: Record<string, number> = {};
  const active: Rule[] = [];
  for (const rule of rules) {
    counts[rule.id] = 0;
    if (rule.find.length > 0) active.push(rule);
  }
  const inert = (): AnonymizeResult => ({
    output: text,
    sourcePieces: untouched(text),
    outputPieces: untouched(text),
    counts,
    total: 0,
  });
  if (text.length === 0 || active.length === 0) return inert();

  // One folded copy of the text per combination of options actually in use.
  const haystacks = new Map<string, string>();
  const haystackFor = (lower: boolean, strip: boolean): string => {
    const key = `${lower}:${strip}`;
    let haystack = haystacks.get(key);
    if (haystack === undefined) {
      haystack = fold(text, lower, strip);
      haystacks.set(key, haystack);
    }
    return haystack;
  };

  const candidates: Candidate[] = [];
  active.forEach((rule, order) => {
    const lower = !rule.caseSensitive;
    const strip = rule.ignoreAccents === true;
    const haystack = haystackFor(lower, strip);
    const needle = fold(rule.find, lower, strip);
    let from = 0;
    for (;;) {
      const start = haystack.indexOf(needle, from);
      if (start === -1) break;
      // Step by one so overlapping occurrences stay in the running; the
      // conflict resolution below decides which ones survive.
      from = start + 1;
      if (rule.wholeWord && !isWholeWord(text, start, start + needle.length)) continue;
      candidates.push({ start, length: needle.length, order, rule });
    }
  });
  if (candidates.length === 0) return inert();

  candidates.sort(
    (a, b) => a.start - b.start || b.length - a.length || a.order - b.order,
  );

  const sourcePieces: Piece[] = [];
  const outputPieces: Piece[] = [];
  let cursor = 0;
  let total = 0;
  for (const candidate of candidates) {
    if (candidate.start < cursor) continue; // already covered by a previous match
    if (candidate.start > cursor) {
      const between = text.slice(cursor, candidate.start);
      sourcePieces.push({ text: between, ruleId: null });
      outputPieces.push({ text: between, ruleId: null });
    }
    const end = candidate.start + candidate.length;
    sourcePieces.push({ text: text.slice(candidate.start, end), ruleId: candidate.rule.id });
    outputPieces.push({ text: candidate.rule.replace, ruleId: candidate.rule.id });
    cursor = end;
    counts[candidate.rule.id] += 1;
    total += 1;
  }
  if (cursor < text.length) {
    const tail = text.slice(cursor);
    sourcePieces.push({ text: tail, ruleId: null });
    outputPieces.push({ text: tail, ruleId: null });
  }

  return {
    output: outputPieces.map((piece) => piece.text).join(""),
    sourcePieces,
    outputPieces,
    counts,
    total,
  };
}
