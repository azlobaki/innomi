import { anonymize } from "../anonymize.ts";
import type { Rule } from "../types.ts";
import { NUMBER, isShortNumber } from "./common.ts";
import { HTML_CODEC, JSON_CODEC, QUOTED_PRINTABLE_CODEC, URL_CODEC, decodeWith, type Codec } from "./encoded.ts";
import { OfficePackage } from "./package.ts";
import { closest, type XDocument, type XElement } from "./xml.ts";

/**
 * The last check: read the file about to be handed back as if it came from
 * someone else, and look for every value the rules were meant to replace. It
 * shares nothing with the code that writes the file, so a place that code does
 * not know about ends in a warning, not in a leak nobody sees.
 */
export type Leftover = [value: string, place: string];

/** Between two texts that have nothing to do with each other: no rule can match across it. */
const GAP = "\u0000";

/** The rules whose value should be gone. */
function searched(rules: Rule[]): Rule[] {
  const active = rules.filter((rule) => rule.find.trim().length > 0);
  // "ACME" replaced by "ACME-X" is still there, as asked.
  return active.filter((rule) => !active.some((other) => anonymize(other.replace, [rule]).total > 0));
}

/** The finds of the rules that still match, leaving out numbers a match only cuts into. */
function matches(
  text: string,
  rules: Rule[],
  { ignore, acrossLines = true }: { ignore?: (find: string) => boolean; acrossLines?: boolean } = {},
): string[] {
  if (rules.length === 0 || text.length === 0) return [];
  const found = new Set<string>();
  const byId = new Map(rules.map((rule) => [rule.id, rule.find]));
  let position = 0;
  for (const piece of anonymize(text, rules, { acrossLines }).sourcePieces) {
    const start = position;
    position += piece.text.length;
    if (piece.ruleId === null) continue;
    const from = text.lastIndexOf(GAP, start) + 1;
    const next = text.indexOf(GAP, position);
    const whole = text.slice(from, next === -1 ? text.length : next).trim();
    if (whole !== piece.text.trim() && NUMBER.test(whole)) continue;
    const find = byId.get(piece.ruleId)!;
    if (!ignore?.(find)) found.add(find);
  }
  return [...found];
}

function decodedView(text: string, codecs: Codec[]): string[] {
  const views = [text];
  for (const codec of codecs) {
    const decoded = decodeWith(views[views.length - 1], codec);
    if (decoded) views.push(decoded.text);
  }
  return views;
}

// ---------------------------------------------------------------------------
// Text files

const INLINE_TAGS = /<\/?(?:a|b|i|u|s|em|strong|span|font|mark|small|big|sub|sup|code|abbr|wbr)(?:\s[^<>]*)?>/gi;

export function textLeftovers(
  text: string,
  name: string,
  rules: Rule[],
  { isMail, acrossLines }: { isMail: boolean; acrossLines: boolean },
): Leftover[] {
  const targets = searched(rules);
  const views = decodedView(text, [...(isMail ? [QUOTED_PRINTABLE_CODEC] : []), URL_CODEC, JSON_CODEC, HTML_CODEC]);
  const last = views[views.length - 1];
  const plain = last.replace(INLINE_TAGS, "");
  if (plain !== last) views.push(plain);
  const found = new Set(views.flatMap((view) => matches(view, targets, { acrossLines })));
  return [...found].map((value) => [value, name]);
}

// ---------------------------------------------------------------------------
// Office files

/** Elements that may cut a word in two; all others end a text. */
const INLINE = /^(?:w:(?:r|t|delText|hyperlink|ins|del|moveFrom|moveTo|smartTag|sdt|sdtContent|proofErr|bookmarkStart|bookmarkEnd|rPr|lastRenderedPageBreak|commentRangeStart|commentRangeEnd)|a:(?:r|t|rPr)|m:(?:r|t)|r|t|rPr)$/;
const FORMULA = /(?:^|:)f$|formula|^definedName$|^x:Fmla/i;
const CELL = /^\$?[A-Z]{1,3}\$?\d+$/i;
/** Attributes that wire parts together, place things on a grid or name a format. */
const STRUCTURE = /^(?:xmlns(?::.*)?|r:.*|xml:.*|\w*:?rsid\w*|mc:\w+|Requires|uri|\w*:?(?:para|text)Id|r|s|ref|sqref|spans|activeCell|topLeftCell|style|path|Id|Type|TargetMode|ContentType|Extension|PartName)$/;
const VOCABULARY = /^[a-z][A-Za-z]*$/;

type Texts = { text: string; formulas: string; attributes: string };

function textsOf(doc: XDocument, free: boolean): Texts {
  const text: string[] = [];
  const formulas: string[] = [];
  const attributes: string[] = [];
  const walk = (element: XElement) => {
    const isFormula = FORMULA.test(element.name);
    for (const [name, value] of element.attrs) {
      if (value.length === 0 || (!free && STRUCTURE.test(name)) || name.startsWith("xmlns")) continue;
      // "center", "black": words of the format, not of the document.
      if (!free && (VOCABULARY.test(value) || isShortNumber(value))) continue;
      attributes.push(value, GAP);
      if (value.includes("%")) attributes.push(decodeWith(value, URL_CODEC)?.text ?? "", GAP);
    }
    for (const child of element.children) {
      if (child.kind === "element") walk(child);
      else if (child.kind === "text") {
        // Function names are no one's: MAX(A1:A3) is not a first name.
        if (isFormula) formulas.push(child.value.replace(/[\p{L}_][\p{L}\p{N}_.]*\(/gu, "("), GAP);
        else text.push(child.value);
        if (!isFormula && child.value.includes("%")) text.push(GAP, decodeWith(child.value, URL_CODEC)?.text ?? "", GAP);
      }
    }
    if ((element.name === "w:tab" || element.name === "w:br") && closest(element, ["w:r"])) text.push("\t");
    else if (!INLINE.test(element.name)) text.push(GAP);
  };
  walk(doc.root);
  return { text: text.join(""), formulas: formulas.join(""), attributes: attributes.join("") };
}

function indexOfBytes(bytes: Uint8Array, wanted: Uint8Array): number {
  for (let at = bytes.indexOf(wanted[0]); at !== -1; at = bytes.indexOf(wanted[0], at + 1)) {
    let k = 1;
    while (k < wanted.length && bytes[at + k] === wanted[k]) k++;
    if (k === wanted.length) return at;
  }
  return -1;
}

/** The ways a value may be written in a file that is not text. Short ones turn up by chance. */
function writings(value: string): Uint8Array[] {
  const utf8 = new TextEncoder().encode(value);
  const utf16 = new Uint8Array(value.length * 2);
  for (let i = 0; i < value.length; i++) utf16.set([value.charCodeAt(i) & 255, value.charCodeAt(i) >> 8], i * 2);
  const latin = Uint8Array.from(value, (c) => c.charCodeAt(0) & 255);
  return [utf8, utf16, ...(latin.length === utf8.length ? [] : [latin])].filter((bytes) => bytes.length >= 5);
}

export function packageLeftovers(bytes: Uint8Array, rules: Rule[], spellings: string[] = [], prefix = "", depth = 0): Leftover[] {
  const targets = depth === 0 ? searched(rules) : rules;
  if (targets.length === 0) return [];
  const found: Leftover[] = [];
  const pkg = OfficePackage.open(bytes);
  const binary = targets.map((rule) => ({
    find: rule.find,
    writings: [rule.find, ...spellings.filter((form) => anonymize(form, [rule]).total > 0)].flatMap(writings),
  }));
  for (const [path, data] of pkg.files) {
    const place = `${prefix}${path}`;
    const values = new Set(matches(path, targets));
    const isXml = /\.(xml|rels|vml|psmdcp)$/i.test(path);
    const doc = isXml ? pkg.tryXml(path) : null;
    if (doc) {
      const { text, formulas, attributes } = textsOf(doc, path.startsWith("customXml/"));
      for (const view of [text, attributes]) for (const value of matches(view, targets)) values.add(value);
      const inFormula = (find: string) => CELL.test(find) || isShortNumber(find);
      for (const value of matches(formulas, targets, { ignore: inFormula })) values.add(value);
    } else if (isXml) {
      for (const view of decodedView(new TextDecoder().decode(data).replace(/<[^<>]*>/g, GAP), [HTML_CODEC])) {
        for (const value of matches(view, targets)) values.add(value);
      }
    } else if (data[0] === 0x50 && data[1] === 0x4b && depth < 4) {
      try {
        found.push(...packageLeftovers(data, targets, spellings, `${place}/`, depth + 1));
      } catch {
        // Not a readable package: already reported as kept as it is.
      }
    } else {
      for (const { find, writings: wanted } of binary) {
        if (wanted.some((form) => indexOfBytes(data, form) !== -1)) values.add(find);
      }
    }
    for (const value of values) found.push([value, place]);
  }
  return found;
}
