import { foldText, isBlank, unfolded, type Folded } from "./fold.ts";
import type { Rule } from "./types.ts";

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

/** The comparable form of a value: same letters whatever the way they are typed. */
export function fold(text: string, lower: boolean, stripAccents: boolean): string {
  return isBlank(text) ? text : foldText(text, { lower, stripAccents, acrossLines: true }).text;
}

export type AnonymizeOptions = {
  /** Lets "Alice Martin" match over a line break. Off for tables, where a line is a record. */
  acrossLines?: boolean;
};

type Compiled = { rule: Rule; order: number; needle: string; lower: boolean; strip: boolean; exact: boolean };

/** Documents run the same rules over thousands of short values: prepare them once. */
const compiledRules = new WeakMap<Rule[], Compiled[]>();

function compile(rules: Rule[]): Compiled[] {
  let compiled = compiledRules.get(rules);
  if (!compiled) {
    compiled = rules
      .map((rule, order) => {
        const lower = !rule.caseSensitive;
        const strip = rule.ignoreAccents === true;
        return { rule, order, needle: fold(rule.find, lower, strip), lower, strip, exact: isBlank(rule.find) };
      })
      .filter(({ needle }) => needle.length > 0);
    compiledRules.set(rules, compiled);
  }
  return compiled;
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
 *
 * Texts are compared folded (see fold.ts), and always cut out of the original.
 */
export function anonymize(text: string, rules: Rule[], { acrossLines = true }: AnonymizeOptions = {}): AnonymizeResult {
  const counts: Record<string, number> = {};
  for (const rule of rules) counts[rule.id] = 0;
  const active = compile(rules);
  const inert = (): AnonymizeResult => ({
    output: text,
    sourcePieces: untouched(text),
    outputPieces: untouched(text),
    counts,
    total: 0,
  });
  if (text.length === 0 || active.length === 0) return inert();

  // One folded copy of the text per combination of options actually in use.
  const haystacks = new Map<string, Folded>();
  const haystackFor = (lower: boolean, strip: boolean, exact: boolean): Folded => {
    const key = exact ? "exact" : `${lower}:${strip}`;
    let haystack = haystacks.get(key);
    if (haystack === undefined) {
      haystack = exact ? unfolded(text) : foldText(text, { lower, stripAccents: strip, acrossLines });
      haystacks.set(key, haystack);
    }
    return haystack;
  };

  const candidates: Candidate[] = [];
  for (const { rule, order, needle, lower, strip, exact } of active) {
    const haystack = haystackFor(lower, strip, exact);
    let from = 0;
    for (;;) {
      const at = haystack.text.indexOf(needle, from);
      if (at === -1) break;
      // Step by one so overlapping occurrences stay in the running; the
      // conflict resolution below decides which ones survive.
      from = at + 1;
      if (rule.wholeWord && !isWholeWord(haystack.text, at, at + needle.length)) continue;
      const bounds = haystack.toSource(at, needle.length);
      if (bounds) candidates.push({ start: bounds[0], length: bounds[1] - bounds[0], order, rule });
    }
  }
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
