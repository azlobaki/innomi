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

/** Something a reader would take for a marker, not for an ordinary word. */
const DISTINCTIVE = /[\d_[\]{}<>]/;
const NUMBERED = /^\[([\p{L}\p{N}]+)_(\d+)\]$/u;
const markdown = (marker: string) => marker.replace(/[_[\]*]/g, "\\$&");

/** The ways a chat assistant commonly rewrites a marker: Markdown escapes, lost brackets, other case. */
function rewrittenForms(marker: string): string[] {
  if (!DISTINCTIVE.test(marker)) return [];
  const forms = [marker, markdown(marker), marker.replace(/_/g, "\\_"), marker.replace(/[[\]]/g, "\\$&")];
  const numbered = NUMBERED.exec(marker);
  if (numbered) {
    const [, kind, number] = numbered;
    forms.push(`${kind}_${number}`, `${kind}\\_${number}`, `[${kind} ${number}]`, `[${kind}-${number}]`, `[ ${kind}_${number} ]`);
  }
  return [...new Set(forms)];
}

/**
 * The inverted rules, plus the rewritten forms of each marker. The exact ones
 * come first, and a form that could stand for two rules is left out.
 */
export function restoreRules(rules: Rule[], forms: Record<string, string> = {}): Rule[] {
  const exact = invertRules(rules, forms);
  const owners = new Map<string, string>();
  for (const rule of exact) if (rule.find && !owners.has(rule.find)) owners.set(rule.find, rule.id);
  const taken = new Map<string, string>();
  const shared = new Set<string>();
  const claim = (form: string, id: string) => {
    const key = form.toLowerCase();
    if (taken.has(key) && taken.get(key) !== id) shared.add(key);
    else taken.set(key, id);
  };
  for (const [marker, id] of owners) claim(marker, id);
  const variants: Rule[] = [];
  for (const rule of exact) {
    // Rules sharing a marker cannot be told apart: only the first restores it.
    if (!rule.find || owners.get(rule.find) !== rule.id) continue;
    for (const form of rewrittenForms(rule.find)) {
      claim(form, rule.id);
      variants.push({ ...rule, find: form, caseSensitive: false });
    }
  }
  return [...exact, ...variants.filter((rule) => !shared.has(rule.find.toLowerCase()))];
}

const MARKER_LIKE = /\\?\[ ?(\p{L}{2,})(?:\\?[_ -])(\d+) ?\\?\]/gu;

/** Markers left in a restored text: no rule knows them, or the reply changed them too much. */
export function unknownMarkers(outputPieces: Piece[]): string[] {
  const found = new Set<string>();
  for (const piece of outputPieces) {
    if (piece.ruleId !== null) continue;
    for (const [, kind, number] of piece.text.matchAll(MARKER_LIKE)) found.add(`[${kind.toUpperCase()}_${number}]`);
  }
  return [...found];
}

/** The spelling a rule met, with the search text it had then. */
export type Remembered = Record<string, { find: string; form: string }>;

export function remember(rules: Rule[], forms: Record<string, string>): Remembered {
  return Object.fromEntries(
    rules.filter((rule) => forms[rule.id]).map((rule) => [rule.id, { find: rule.find, form: forms[rule.id] }]),
  );
}

/** Remembered spellings still worth using: an edited rule now stands for something else. */
export function currentForms(rules: Rule[], remembered: Remembered): Record<string, string> {
  return Object.fromEntries(
    rules
      .filter((rule) => remembered[rule.id]?.find === rule.find)
      .map((rule) => [rule.id, remembered[rule.id].form]),
  );
}

/** A spelling as someone would type it: plain spaces, nothing invisible. */
export const plainForm = (text: string): string =>
  text.replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "").replace(/\s+/g, " ");

/**
 * For each rule, the most frequent spelling it matched in the source text.
 * Only rules that met at least one occurrence appear.
 */
export function dominantForms(sourcePieces: Piece[]): Record<string, string> {
  return usualForms(countForms(sourcePieces, new Map()));
}

type Spellings = Map<string, Map<string, number>>;

/** Adds the spellings met in these pieces to `tallies`. */
export function countForms(sourcePieces: Piece[], tallies: Spellings): Spellings {
  for (const piece of sourcePieces) {
    if (piece.ruleId === null) continue;
    let tally = tallies.get(piece.ruleId);
    if (!tally) {
      tally = new Map();
      tallies.set(piece.ruleId, tally);
    }
    const form = plainForm(piece.text);
    tally.set(form, (tally.get(form) ?? 0) + 1);
  }
  return tallies;
}

export function usualForms(tallies: Spellings): Record<string, string> {
  const forms: Record<string, string> = {};
  for (const [ruleId, tally] of tallies) {
    let bestCount = 0;
    for (const [form, count] of tally) {
      if (count > bestCount) {
        forms[ruleId] = form;
        bestCount = count;
      }
    }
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
