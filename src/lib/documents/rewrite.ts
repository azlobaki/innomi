import { anonymize, type AnonymizeOptions, type AnonymizeResult } from "../anonymize.ts";
import { countForms } from "../restore.ts";
import type { Rule } from "../types.ts";

/** What the rules did across a whole document, keyed by rule id. */
export type Tally = {
  counts: Record<string, number>;
  total: number;
  /** How often each spelling was met, so a restore can bring back the usual one. */
  spellings: Map<string, Map<string, number>>;
};

export function newTally(rules: Rule[]): Tally {
  return { counts: Object.fromEntries(rules.map((rule) => [rule.id, 0])), total: 0, spellings: new Map() };
}

export function record(tally: Tally, result: AnonymizeResult): void {
  tally.total += result.total;
  countForms(result.sourcePieces, tally.spellings);
  for (const [id, count] of Object.entries(result.counts)) {
    if (count > 0) tally.counts[id] = (tally.counts[id] ?? 0) + count;
  }
}

/** Rewrites one standalone value (an attribute, a cell, a file name). */
export function rewriteValue(value: string, rules: Rule[], tally: Tally, options?: AnonymizeOptions): string {
  if (value.length === 0) return value;
  const result = anonymize(value, rules, options);
  if (result.total === 0) return value;
  record(tally, result);
  return result.output;
}

/**
 * A number is only replaced when a rule names it whole: a rule "45" must not
 * turn 45231 into text. Returns null when none does.
 */
export function rewriteWhole(value: string, rules: Rule[], tally: Tally): string | null {
  const result = anonymize(value, rules);
  if (result.total !== 1 || result.sourcePieces.length !== 1) return null;
  record(tally, result);
  return result.output;
}

/**
 * Rewrites a sequence of text fragments as if they were one text, and gives
 * back the new text of each fragment, or null when nothing matched.
 *
 * Word cuts a sentence into runs wherever the formatting, the spell checker or
 * an edit session changes, so "Jean Dupont" may be stored as "Je" + "an Dup" +
 * "ont". Matching fragment by fragment would miss it. Here a match is found in
 * the joined text; its replacement goes into the fragment where it starts, and
 * the rest of the match is removed from the fragments that follow. Untouched
 * text stays in the fragment, and so in the formatting, it came from.
 *
 * `fixed` marks fragments that stand for something else than text, such as a
 * tab: they separate words, and are never written to.
 */
export function rewriteFragments(
  texts: string[],
  rules: Rule[],
  tally: Tally,
  fixed: boolean[] = [],
): string[] | null {
  const joined = texts.join("");
  if (joined.length === 0) return null;
  const result = anonymize(joined, rules);
  if (result.total === 0) return null;
  record(tally, result);

  const ends: number[] = [];
  let sum = 0;
  for (const text of texts) {
    sum += text.length;
    ends.push(sum);
  }
  const out = texts.map(() => "");
  let pos = 0;
  let node = 0;
  result.sourcePieces.forEach((source, index) => {
    const written = result.outputPieces[index].text;
    while (ends[node] <= pos) node++;
    if (source.ruleId === null) {
      let p = pos;
      let rest = source.text;
      while (rest.length > 0) {
        while (ends[node] <= p) node++;
        const take = Math.min(rest.length, ends[node] - p);
        out[node] += rest.slice(0, take);
        rest = rest.slice(take);
        p += take;
      }
    } else {
      let target = node;
      while (fixed[target] && target + 1 < texts.length) target++;
      while (fixed[target] && target > 0) target--;
      out[target] += written;
    }
    pos += source.text.length;
  });
  return out;
}
