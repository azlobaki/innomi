import { anonymize } from "../anonymize.ts";
import type { Rule } from "../types.ts";

/** Occurrences replaced across a whole document, keyed by rule id. */
export type Tally = { counts: Record<string, number>; total: number };

export function newTally(rules: Rule[]): Tally {
  return { counts: Object.fromEntries(rules.map((rule) => [rule.id, 0])), total: 0 };
}

function record(tally: Tally, counts: Record<string, number>, total: number): void {
  for (const [id, count] of Object.entries(counts)) tally.counts[id] = (tally.counts[id] ?? 0) + count;
  tally.total += total;
}

/** Rewrites one standalone value (an attribute, a cell, a file name). */
export function rewriteValue(value: string, rules: Rule[], tally: Tally): string {
  if (value.length === 0) return value;
  const result = anonymize(value, rules);
  if (result.total === 0) return value;
  record(tally, result.counts, result.total);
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
 */
export function rewriteFragments(texts: string[], rules: Rule[], tally: Tally): string[] | null {
  const joined = texts.join("");
  if (joined.length === 0) return null;
  const result = anonymize(joined, rules);
  if (result.total === 0) return null;
  record(tally, result.counts, result.total);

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
      out[node] += written;
    }
    pos += source.text.length;
  });
  return out;
}
