/**
 * Two spellings a reader cannot tell apart have to match: "Alice Martin" typed
 * with a plain space, a non-breaking one or a line break; "é" as one character
 * or as "e" plus an accent; a word holding a soft hyphen. Folding turns a text
 * into a comparable form and remembers where each piece came from, so a match
 * in the folded text is cut out of the original one.
 */
export type FoldOptions = {
  lower: boolean;
  stripAccents: boolean;
  /** A single line break counts as a space: right for prose, wrong for tables. */
  acrossLines: boolean;
};

export type Folded = {
  text: string;
  /** Bounds in the source of a folded range, or null if it cuts a character or starts or ends on a line break. */
  toSource(start: number, length: number): [number, number] | null;
};

const SPACES = "\\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u3000\\r\\n";
const INVISIBLE = "\\u00ad\\u200b-\\u200d\\u2060\\ufeff";
/** What cannot be compared as it stands. Everything else is ASCII, one character for one. */
const SPECIAL = new RegExp(
  `[ ${SPACES}]{2,}|[${SPACES}]|[${INVISIBLE}]+|[\\0-\\x7f]\\p{M}+|[^\\0-\\x7f]\\p{M}*`,
  "gu",
);
const ONLY_SPACES = new RegExp(`^[ ${SPACES}]+$`);
const ONLY_INVISIBLE = new RegExp(`^[${INVISIBLE}]+$`);
const MARKS = /\p{M}/gu;
const LOOKALIKES: Record<string, string> = {
  "\u2018": "'",
  "\u2019": "'",
  "\u02bc": "'",
  "\u2010": "-",
  "\u2011": "-",
};

function foldCharacter(cluster: string, lower: boolean, stripAccents: boolean): string {
  let next = cluster.normalize("NFC");
  next = LOOKALIKES[next] ?? next;
  // A lone accent has no letter to fall back to: keep it.
  if (stripAccents) next = next.normalize("NFD").replace(MARKS, "") || next;
  return lower ? next.toLowerCase() : next;
}

export function foldText(source: string, { lower, stripAccents, acrossLines }: FoldOptions): Folded {
  const parts: string[] = [];
  // One entry per segment: where it starts in each text. A plain segment maps
  // one to one; an atom is taken whole or not at all.
  const foldedAt: number[] = [];
  const sourceAt: number[] = [];
  const kinds: ("plain" | "atom" | "break")[] = [];
  let length = 0;
  const push = (text: string, at: number, kind: "plain" | "atom" | "break") => {
    foldedAt.push(length);
    sourceAt.push(at);
    kinds.push(kind);
    parts.push(text);
    length += text.length;
  };

  let cursor = 0;
  for (const match of source.matchAll(SPECIAL)) {
    const at = match.index;
    const raw = match[0];
    if (at > cursor) {
      const plain = source.slice(cursor, at);
      push(lower ? plain.toLowerCase() : plain, cursor, "plain");
    }
    cursor = at + raw.length;
    if (ONLY_SPACES.test(raw)) {
      const breaks = raw.replace(/\r\n/g, "\n").match(/[\r\n]/g)?.length ?? 0;
      if (breaks === 0) push(" ", at, "atom");
      else if (breaks === 1 && acrossLines) push(" ", at, "break");
      else push(raw, at, "plain");
    } else if (ONLY_INVISIBLE.test(raw)) {
      push("", at, "atom");
    } else {
      push(foldCharacter(raw, lower, stripAccents), at, "atom");
    }
  }
  if (cursor < source.length) {
    const plain = source.slice(cursor);
    push(lower ? plain.toLowerCase() : plain, cursor, "plain");
  }

  /** The segment holding a folded position; empty ones are never picked. */
  const segmentAt = (position: number): number => {
    let low = 0;
    let high = foldedAt.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (foldedAt[middle] <= position) low = middle;
      else high = middle - 1;
    }
    return low;
  };

  return {
    text: parts.join(""),
    toSource(start, count) {
      const first = segmentAt(start);
      const end = start + count;
      const last = segmentAt(end - 1);
      if (kinds[first] === "break" || kinds[last] === "break") return null;
      const startOffset = start - foldedAt[first];
      const endOffset = end - foldedAt[last];
      if (kinds[first] === "atom" && startOffset > 0) return null;
      if (kinds[last] === "atom" && endOffset < parts[last].length) return null;
      const lastEnd = last + 1 < sourceAt.length ? sourceAt[last + 1] : source.length;
      return [
        sourceAt[first] + (kinds[first] === "plain" ? startOffset : 0),
        kinds[last] === "plain" ? sourceAt[last] + endOffset : lastEnd,
      ];
    },
  };
}

/** A text as it is, for rules made of nothing but spaces. */
export function unfolded(source: string): Folded {
  return { text: source, toSource: (start, count) => [start, start + count] };
}

export const isBlank = (text: string): boolean => /^\s*$/.test(text);
