import { anonymize, fold, type Piece } from "./anonymize.ts";
import type { Rule } from "./types.ts";

/**
 * The rules that undo an anonymization: every marker goes back to the text it
 * replaced. The ids stay those of the original rules, so per-rule counts and
 * hover titles line up with the list on screen.
 *
 * Markers are matched exactly (case, accents) and as whole words, so `[P1]`
 * never fires inside `[P10]` and `X_1` never inside `X_12`. A deletion has no
 * marker left to find: it cannot be undone, and is left inert.
 *
 * `forms` gives, per rule id, the spelling actually met in the original text
 * (see `dominantForms`): a case-insensitive rule "alice" that hit "Alice"
 * restores "Alice", not the lowercase text typed in the rule.
 */
export function invertRules(rules: Rule[], forms: Record<string, string> = {}): Rule[] {
  return rules.map((rule) => ({
    id: rule.id,
    find: rule.find.length > 0 ? rule.replace : "",
    replace: forms[rule.id] ?? rule.find,
    caseSensitive: true,
    wholeWord: true,
    ignoreAccents: false,
  }));
}

/**
 * For each rule, the most frequent spelling it matched in the source text.
 * Only rules that met at least one occurrence appear.
 */
export function dominantForms(sourcePieces: Piece[]): Record<string, string> {
  const tallies = new Map<string, Map<string, number>>();
  for (const piece of sourcePieces) {
    if (piece.ruleId === null) continue;
    let tally = tallies.get(piece.ruleId);
    if (!tally) {
      tally = new Map();
      tallies.set(piece.ruleId, tally);
    }
    tally.set(piece.text, (tally.get(piece.text) ?? 0) + 1);
  }
  const forms: Record<string, string> = {};
  for (const [ruleId, tally] of tallies) {
    let best = "";
    let bestCount = 0;
    for (const [form, count] of tally) {
      if (count > bestCount) {
        best = form;
        bestCount = count;
      }
    }
    forms[ruleId] = best;
  }
  return forms;
}

export type RuleIssue =
  /** The replacement is empty: the match is deleted and cannot be restored. */
  | { kind: "deletion" }
  /** Another rule writes the same marker: on the way back, the first one wins. */
  | { kind: "sharedMarker"; with: number }
  /** The marker already appears in the original text: restoring would rewrite it too. */
  | { kind: "markerInSource"; count: number }
  /** An earlier rule already matches everything this one would: it never applies. */
  | { kind: "shadowed"; by: number };

/** Every match of `later` is also a match of `earlier`, of the same length. */
function covers(earlier: Rule, later: Rule): boolean {
  // `earlier` must be at least as permissive on every option.
  if (earlier.caseSensitive && !later.caseSensitive) return false;
  if (!earlier.ignoreAccents && later.ignoreAccents) return false;
  if (earlier.wholeWord && !later.wholeWord) return false;
  const lower = !earlier.caseSensitive;
  const strip = earlier.ignoreAccents;
  return fold(earlier.find, lower, strip) === fold(later.find, lower, strip);
}

/**
 * Problems worth flagging next to each rule, keyed by rule id. Rule numbers in
 * the messages are 1-based positions in the list, as shown on screen.
 *
 * `source` is the text being anonymized: a marker found in it would be
 * "restored" into a value it never stood for.
 */
export function ruleIssues(rules: Rule[], source = ""): Record<string, RuleIssue[]> {
  const issues: Record<string, RuleIssue[]> = {};
  const add = (id: string, issue: RuleIssue) => (issues[id] ??= []).push(issue);

  const firstByMarker = new Map<string, number>();
  rules.forEach((rule, index) => {
    if (rule.find.length === 0) return;
    if (rule.replace.length === 0) {
      add(rule.id, { kind: "deletion" });
    } else {
      const first = firstByMarker.get(rule.replace);
      if (first === undefined) firstByMarker.set(rule.replace, index);
      else {
        add(rule.id, { kind: "sharedMarker", with: first + 1 });
        const firstRule = rules[first];
        if (!issues[firstRule.id]?.some((issue) => issue.kind === "sharedMarker")) {
          add(firstRule.id, { kind: "sharedMarker", with: index + 1 });
        }
      }
    }
    for (let earlier = 0; earlier < index; earlier++) {
      const candidate = rules[earlier];
      if (candidate.find.length > 0 && covers(candidate, rule)) {
        add(rule.id, { kind: "shadowed", by: earlier + 1 });
        break;
      }
    }
  });

  if (source.length > 0) {
    // One pass finds every marker already present, exactly as a restore would.
    const { counts } = anonymize(source, invertRules(rules));
    for (const rule of rules) {
      const count = counts[rule.id] ?? 0;
      if (count > 0) add(rule.id, { kind: "markerInSource", count });
    }
  }
  return issues;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const IPV6 = /^[0-9a-f]*:[0-9a-f:]+$/i;
const URL_LIKE = /^(https?:\/\/|www\.)\S+$/i;
const PHONE = /^\+?[\d\s.()-]+$/;

/** A short, language-neutral label for what a value looks like. */
export function markerKind(find: string): string {
  const value = find.trim();
  if (EMAIL.test(value)) return "EMAIL";
  if (URL_LIKE.test(value)) return "URL";
  if (IPV4.test(value) || IPV6.test(value)) return "IP";
  const digits = value.replace(/\D/g, "").length;
  if (PHONE.test(value) && digits >= 8) return "TEL";
  if (digits > 0 && digits === value.replace(/[\s.,-]/g, "").length) return "NUM";
  return "ANON";
}

/**
 * The next free numbered marker for this rule, like `[EMAIL_2]`: distinctive
 * enough that an AI keeps it intact and a restore finds nothing else.
 */
export function nextMarker(rules: Rule[], rule: Rule): string {
  const kind = markerKind(rule.find);
  const pattern = new RegExp(`^\\[${kind}_(\\d+)\\]$`);
  let highest = 0;
  for (const other of rules) {
    if (other.id === rule.id) continue;
    const match = pattern.exec(other.replace);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return `[${kind}_${highest + 1}]`;
}
