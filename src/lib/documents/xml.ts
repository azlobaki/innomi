/**
 * A small XML tree, just enough for Office files, that writes back the bytes it
 * read wherever nothing changed. The browser's DOMParser would do, but it does
 * not exist under `node --test`, and its serializer may reshuffle namespace
 * declarations Office is picky about.
 *
 * Only the five predefined entities and numeric character references are
 * decoded; a DOCTYPE is refused, so no entity is ever expanded.
 */

import { ROOT_SCOPE, canonicalAttr, canonicalName, childScope, writtenName, type Scope } from "./namespaces.ts";

export type XText = {
  kind: "text";
  value: string;
  /** The markup it was read from; reused while `value` is untouched. */
  raw: string;
  original: string;
  parent: XElement | null;
};

export type XRaw = { kind: "raw"; raw: string; parent: XElement | null };

/** A name and its value, plus the name as the file wrote it when that differs. */
export type XAttr = [name: string, value: string, written?: string];

export type XElement = {
  kind: "element";
  /** The name with Office's usual prefix, whatever prefix the file uses (see namespaces.ts). */
  name: string;
  /** The name as the file wrote it; null for an element created here. */
  written: string | null;
  scope: Scope | null;
  attrs: XAttr[];
  children: XNode[];
  parent: XElement | null;
  selfClosing: boolean;
  /** The start tag as read; dropped as soon as an attribute changes. */
  rawStart: string | null;
};

export type XNode = XElement | XText | XRaw;

export type XDocument = { children: XNode[]; root: XElement };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeEntities(raw: string): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body] ?? whole;
  });
}

export function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(value: string): string {
  return escapeText(value).replace(/"/g, "&quot;").replace(/\t/g, "&#9;").replace(/\n/g, "&#10;").replace(/\r/g, "&#13;");
}

export class XmlError extends Error {}

const ATTR = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

function parseAttrs(source: string): XAttr[] {
  const attrs: XAttr[] = [];
  ATTR.lastIndex = 0;
  for (let match = ATTR.exec(source); match; match = ATTR.exec(source)) {
    attrs.push([match[1], decodeEntities(match[3] ?? match[4] ?? "")]);
  }
  return attrs;
}

/** End of a tag starting at `from`, skipping `>` inside quoted attribute values. */
function tagEnd(xml: string, from: number): number {
  let quote = "";
  for (let i = from; i < xml.length; i++) {
    const c = xml[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return i;
  }
  throw new XmlError("unterminated tag");
}

export function parseXml(xml: string): XDocument {
  const top: XNode[] = [];
  const stack: XElement[] = [];
  let root: XElement | null = null;
  const append = (node: XNode) => {
    const parent = stack[stack.length - 1] ?? null;
    node.parent = parent;
    (parent ? parent.children : top).push(node);
  };
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    if (lt !== i) {
      const end = lt === -1 ? xml.length : lt;
      const raw = xml.slice(i, end);
      if (stack.length > 0) {
        const value = decodeEntities(raw);
        append({ kind: "text", value, raw, original: value, parent: null });
      } else {
        append({ kind: "raw", raw, parent: null });
      }
      i = end;
      continue;
    }
    if (xml.startsWith("<!--", i)) {
      const end = xml.indexOf("-->", i);
      if (end === -1) throw new XmlError("unterminated comment");
      append({ kind: "raw", raw: xml.slice(i, end + 3), parent: null });
      i = end + 3;
    } else if (xml.startsWith("<![CDATA[", i)) {
      const end = xml.indexOf("]]>", i);
      if (end === -1) throw new XmlError("unterminated CDATA");
      const value = xml.slice(i + 9, end);
      // Rewritten as plain escaped text if it ever changes.
      append({ kind: "text", value, raw: xml.slice(i, end + 3), original: value, parent: null });
      i = end + 3;
    } else if (xml.startsWith("<?", i)) {
      const end = xml.indexOf("?>", i);
      if (end === -1) throw new XmlError("unterminated processing instruction");
      append({ kind: "raw", raw: xml.slice(i, end + 2), parent: null });
      i = end + 2;
    } else if (xml.startsWith("<!", i)) {
      throw new XmlError("DOCTYPE and entity declarations are not supported");
    } else if (xml[i + 1] === "/") {
      const end = xml.indexOf(">", i);
      if (end === -1) throw new XmlError("unterminated end tag");
      const name = xml.slice(i + 2, end).trim();
      const open = stack.pop();
      if (!open || open.written !== name) throw new XmlError(`unexpected </${name}>`);
      i = end + 1;
    } else {
      const end = tagEnd(xml, i + 1);
      const rawStart = xml.slice(i, end + 1);
      const selfClosing = xml[end - 1] === "/";
      const body = xml.slice(i + 1, selfClosing ? end - 1 : end);
      const nameEnd = body.search(/[\s/]|$/);
      const written = body.slice(0, nameEnd);
      const attrs = parseAttrs(body.slice(nameEnd));
      const scope = childScope(stack[stack.length - 1]?.scope ?? ROOT_SCOPE, attrs);
      if (!scope.usual) {
        for (const attr of attrs) {
          const name = canonicalAttr(attr[0], scope);
          if (name !== attr[0]) [attr[0], attr[2]] = [name, attr[0]];
        }
      }
      const element: XElement = {
        kind: "element",
        name: canonicalName(written, scope),
        written,
        scope,
        attrs,
        children: [],
        parent: null,
        selfClosing,
        rawStart,
      };
      append(element);
      if (!root && stack.length === 0) root = element;
      if (!selfClosing) stack.push(element);
      i = end + 1;
    }
  }
  if (stack.length > 0) throw new XmlError(`unclosed <${stack[stack.length - 1].written}>`);
  if (!root) throw new XmlError("no root element");
  return { children: top, root };
}

function serializeNode(node: XNode, out: string[], parent: XElement | null, inherited: Scope): void {
  if (node.kind === "raw") {
    out.push(node.raw);
  } else if (node.kind === "text") {
    out.push(node.value === node.original ? node.raw : escapeText(node.value));
  } else {
    const scope = node.scope ?? inherited;
    const tag = node.written ?? writtenName(node.name, scope, parent);
    const empty = node.children.length === 0;
    // A self-closing tag that gained children has to be rebuilt; anything else
    // keeps the start tag it was read with.
    const reuse = node.rawStart !== null && (!node.selfClosing || empty);
    const closed = reuse ? node.selfClosing : empty;
    if (reuse) {
      out.push(node.rawStart!);
    } else {
      let start = `<${tag}`;
      for (const [name, value, written] of node.attrs) start += ` ${written ?? name}="${escapeAttr(value)}"`;
      out.push(closed ? `${start}/>` : `${start}>`);
    }
    if (!closed) {
      for (const child of node.children) serializeNode(child, out, { ...node, written: tag }, scope);
      out.push(`</${tag}>`);
    }
  }
}

export function serializeXml(doc: XDocument): string {
  const out: string[] = [];
  for (const node of doc.children) serializeNode(node, out, null, ROOT_SCOPE);
  return out.join("");
}

// ---------------------------------------------------------------------------
// Tree helpers

export function getAttr(element: XElement, name: string): string | undefined {
  for (const [key, value] of element.attrs) if (key === name) return value;
  return undefined;
}

export function setAttr(element: XElement, name: string, value: string): void {
  const index = element.attrs.findIndex(([key]) => key === name);
  if (index === -1) element.attrs.push([name, value]);
  else if (element.attrs[index][1] === value) return;
  else element.attrs[index] = [name, value, element.attrs[index][2]];
  element.rawStart = null;
}

export function removeAttr(element: XElement, name: string): void {
  const index = element.attrs.findIndex(([key]) => key === name);
  if (index === -1) return;
  element.attrs.splice(index, 1);
  element.rawStart = null;
}

/** Every element below `node`, in document order. */
export function* descendants(node: XElement | XDocument): Generator<XElement> {
  const stack: XNode[] = [...node.children].reverse();
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.kind !== "element") continue;
    yield current;
    for (let i = current.children.length - 1; i >= 0; i--) stack.push(current.children[i]);
  }
}

export function elements(node: XElement | XDocument, name: string): XElement[] {
  const found: XElement[] = [];
  for (const element of descendants(node)) if (element.name === name) found.push(element);
  return found;
}

export function hasDescendant(node: XElement, names: string[]): boolean {
  for (const element of descendants(node)) if (names.includes(element.name)) return true;
  return false;
}

export function children(element: XElement, name?: string): XElement[] {
  return element.children.filter(
    (child): child is XElement => child.kind === "element" && (name === undefined || child.name === name),
  );
}

export function closest(node: XNode, names: string[]): XElement | null {
  for (let current = node.parent; current; current = current.parent) {
    if (names.includes(current.name)) return current;
  }
  return null;
}

/** The decoded text directly inside an element (its text children joined). */
export function ownText(element: XElement): string {
  return element.children.map((child) => (child.kind === "text" ? child.value : "")).join("");
}

/** All text below an element. */
export function textContent(element: XElement): string {
  let out = "";
  const walk = (node: XNode) => {
    if (node.kind === "text") out += node.value;
    else if (node.kind === "element") node.children.forEach(walk);
  };
  walk(element);
  return out;
}

/** The element's single text child, created when it has none. */
export function textNode(element: XElement): XText {
  const existing = element.children.find((child): child is XText => child.kind === "text");
  if (existing) return existing;
  const created: XText = { kind: "text", value: "", raw: "", original: "", parent: element };
  element.children.push(created);
  return created;
}

export function setText(element: XElement, value: string): void {
  const texts = element.children.filter((child): child is XText => child.kind === "text");
  if (texts.length === 1 && texts[0].value === value) return;
  element.children = element.children.filter((child) => child.kind !== "text");
  if (value.length > 0) {
    element.children.push({ kind: "text", value, raw: "", original: "\u0000", parent: element });
  }
}

export function removeNode(node: XNode): void {
  const parent = node.parent;
  if (!parent) return;
  const index = parent.children.indexOf(node);
  if (index !== -1) parent.children.splice(index, 1);
  node.parent = null;
}

export function replaceNode(node: XNode, replacements: XNode[]): void {
  const parent = node.parent;
  if (!parent) return;
  const index = parent.children.indexOf(node);
  if (index === -1) return;
  for (const replacement of replacements) replacement.parent = parent;
  parent.children.splice(index, 1, ...replacements);
  node.parent = null;
}

/** Replaces an element by its own children. */
export function unwrap(element: XElement): void {
  replaceNode(element, element.children);
}

export function createElement(
  name: string,
  attrs: XAttr[] = [],
  content: XNode[] | string = [],
): XElement {
  const element: XElement = {
    kind: "element",
    name,
    written: null,
    scope: null,
    attrs,
    children: [],
    parent: null,
    selfClosing: false,
    rawStart: null,
  };
  if (typeof content === "string") setText(element, content);
  else for (const child of content) {
    child.parent = element;
    element.children.push(child);
  }
  return element;
}
