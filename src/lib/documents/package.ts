import { unzipSync, zipSync, type Zippable } from "fflate";
import {
  descendants,
  elements,
  getAttr,
  parseXml,
  removeNode,
  serializeXml,
  type XDocument,
  type XElement,
} from "./xml.ts";

export type DocumentErrorCode =
  | "unsupported"
  | "legacy"
  | "corrupt"
  /** Opens, but holds none of the parts expected: better refused than returned untouched. */
  | "unknown"
  | "tooBig"
  /** Small as a file, enormous once unpacked. */
  | "unpacked";

/** What a tab can reasonably hold once unpacked, and in how many parts. */
const MAX_UNPACKED = 300 * 1024 * 1024;
const MAX_PARTS = 20_000;

export class DocumentError extends Error {
  readonly code: DocumentErrorCode;

  constructor(code: DocumentErrorCode, message: string = code) {
    super(message);
    this.code = code;
  }
}

const decoder = new TextDecoder("utf-8");
const encoder = new TextEncoder();

export type Relationship = {
  id: string;
  type: string;
  target: string;
  external: boolean;
  /** Package path of the target, for internal relationships. */
  path: string | null;
  element: XElement;
};

/** `word/document.xml` → `word/_rels/document.xml.rels`; the package itself is "". */
export function relsPathOf(part: string): string {
  const slash = part.lastIndexOf("/");
  return `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`;
}

/** The part a relationships file belongs to: the inverse of `relsPathOf`. */
export function sourceOfRels(relsPath: string): string {
  const match = /^(.*?)_rels\/(.*)\.rels$/.exec(relsPath);
  return match ? `${match[1]}${match[2]}` : "";
}

export function resolveTarget(source: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const base = source.includes("/") ? source.slice(0, source.lastIndexOf("/") + 1) : "";
  const parts: string[] = [];
  for (const segment of (base + target).split("/")) {
    if (segment === "..") parts.pop();
    else if (segment !== "." && segment !== "") parts.push(segment);
  }
  return parts.join("/");
}

/** Attribute names that point at a relationship id from inside a part. */
const REL_ATTR = /^[\w.-]+:(embed|link|id|pict|relid|href|dm|lo|qs|cs)$/;

/**
 * An Office Open XML file (docx, xlsx): a zip of XML parts tied together by
 * relationship files and a content-types manifest. Parts are parsed on demand
 * and written back only if they were opened.
 */
export class OfficePackage {
  readonly files: Map<string, Uint8Array>;
  private readonly parsed = new Map<string, XDocument>();

  private constructor(files: Map<string, Uint8Array>) {
    this.files = files;
  }

  static open(bytes: Uint8Array): OfficePackage {
    let entries: Record<string, Uint8Array>;
    let unpacked = 0;
    let parts = 0;
    try {
      entries = unzipSync(bytes, {
        // Called with each part's declared size, before anything is unpacked.
        filter: ({ originalSize }) => {
          unpacked += originalSize;
          parts += 1;
          if (unpacked > MAX_UNPACKED || parts > MAX_PARTS) throw new DocumentError("unpacked");
          return true;
        },
      });
    } catch (error) {
      throw error instanceof DocumentError ? error : new DocumentError("corrupt");
    }
    const files = new Map<string, Uint8Array>();
    for (const [name, data] of Object.entries(entries)) {
      if (!name.endsWith("/")) files.set(name, data);
    }
    if (!files.has("[Content_Types].xml")) throw new DocumentError("corrupt");
    return new OfficePackage(files);
  }

  has(path: string): boolean {
    return this.files.has(path);
  }

  paths(pattern: RegExp): string[] {
    return [...this.files.keys()].filter((path) => pattern.test(path));
  }

  xml(path: string): XDocument | null {
    const cached = this.parsed.get(path);
    if (cached) return cached;
    const bytes = this.files.get(path);
    if (!bytes) return null;
    let doc: XDocument;
    try {
      doc = parseXml(decoder.decode(bytes));
    } catch {
      throw new DocumentError("corrupt", `cannot parse ${path}`);
    }
    this.parsed.set(path, doc);
    return doc;
  }

  /** Like `xml`, for parts that may not be well-formed, such as Excel's VML drawings. */
  tryXml(path: string): XDocument | null {
    try {
      return this.xml(path);
    } catch {
      return null;
    }
  }

  /** Relationships declared by a part ("" for the package root). */
  rels(part: string): Relationship[] {
    const relsPath = part === "" ? "_rels/.rels" : relsPathOf(part);
    const doc = this.xml(relsPath);
    if (!doc) return [];
    return elements(doc, "Relationship").map((element) => {
      const target = getAttr(element, "Target") ?? "";
      const external = getAttr(element, "TargetMode") === "External";
      return {
        id: getAttr(element, "Id") ?? "",
        type: getAttr(element, "Type") ?? "",
        target,
        external,
        path: external ? null : resolveTarget(part, target),
        element,
      };
    });
  }

  /**
   * Parts reached by a relationship of this type (the end of its URI), plus
   * those at the usual place: tools other than Office name parts their own way.
   */
  partsOfType(type: string, usual?: RegExp): string[] {
    const found = new Set<string>(usual ? this.paths(usual) : []);
    for (const { rels } of this.allRels()) {
      for (const rel of rels) if (rel.path && rel.type.endsWith(type) && this.files.has(rel.path)) found.add(rel.path);
    }
    return [...found];
  }

  /** The document or workbook itself. */
  mainPart(usual: string): string {
    const rel = this.rels("").find((r) => r.type.endsWith("/officeDocument") && r.path && this.files.has(r.path));
    return rel?.path ?? usual;
  }

  /** Every relationships file in the package, with the part it belongs to. */
  allRels(): { source: string; rels: Relationship[] }[] {
    return this.paths(/(^|\/)_rels\/[^/]*\.rels$/).map((relsPath) => {
      const source = sourceOfRels(relsPath);
      return { source, rels: this.rels(source) };
    });
  }

  /**
   * Deletes a part with everything that names it: its own relationships, its
   * content-type override, and every relationship pointing at it. Returns the
   * relationships removed, so the caller can drop the elements that used them.
   */
  removePart(path: string): { source: string; id: string }[] {
    if (!this.files.has(path)) return [];
    this.files.delete(path);
    this.parsed.delete(path);
    const ownRels = relsPathOf(path);
    this.files.delete(ownRels);
    this.parsed.delete(ownRels);

    const types = this.xml("[Content_Types].xml");
    if (types) {
      for (const override of elements(types, "Override")) {
        if (getAttr(override, "PartName") === `/${path}`) removeNode(override);
      }
    }
    const removed: { source: string; id: string }[] = [];
    for (const { source, rels } of this.allRels()) {
      for (const rel of rels) {
        if (rel.path === path) {
          removeNode(rel.element);
          removed.push({ source, id: rel.id });
        }
      }
    }
    return removed;
  }

  /** Drops every relationship of a part whose type ends this way, and the parts only it reached. */
  removeRels(part: string, type: string): void {
    for (const rel of this.rels(part)) {
      if (!rel.type.endsWith(type)) continue;
      removeNode(rel.element);
      if (rel.path) this.removePart(rel.path);
    }
  }

  /** Removes the elements of `source` that use relationship `id`, among `names`. */
  dropReferences(refs: { source: string; id: string }[], names: string[]): void {
    for (const { source, id } of refs) {
      const doc = this.tryXml(source);
      if (!doc) continue;
      for (const element of [...descendants(doc)]) {
        if (!names.includes(element.name)) continue;
        if (element.attrs.some(([name, value]) => REL_ATTR.test(name) && value === id)) removeNode(element);
      }
    }
  }

  /** Relationship ids a part still refers to. */
  referencedIds(part: string): Set<string> {
    const ids = new Set<string>();
    const doc = this.tryXml(part);
    if (!doc) {
      // Unreadable: count every relationship as in use rather than break one.
      for (const rel of this.rels(part)) ids.add(rel.id);
      return ids;
    }
    const walk = (element: XElement) => {
      for (const [name, value] of element.attrs) if (REL_ATTR.test(name)) ids.add(value);
      for (const child of element.children) if (child.kind === "element") walk(child);
    };
    walk(doc.root);
    return ids;
  }

  /**
   * After pictures were taken out of the XML: drops image relationships no
   * element uses any more, then every image file no relationship points at.
   * A picture still in use somewhere is kept, so nothing is left dangling.
   */
  collectImages(): number {
    for (const { source, rels } of this.allRels()) {
      if (!this.files.has(source)) continue;
      const images = rels.filter((rel) => !rel.external && rel.type.endsWith("/image"));
      if (images.length === 0) continue;
      const used = this.referencedIds(source);
      for (const rel of images) if (!used.has(rel.id)) removeNode(rel.element);
    }
    const targeted = new Set<string>();
    for (const { rels } of this.allRels()) for (const rel of rels) if (rel.path) targeted.add(rel.path);
    let removed = 0;
    for (const path of this.paths(/^(word|xl|ppt)\/media\//)) {
      if (!targeted.has(path)) {
        this.removePart(path);
        removed += 1;
      }
    }
    return removed;
  }

  save(): Uint8Array {
    const out: Zippable = {};
    for (const [path, bytes] of this.files) {
      const doc = this.parsed.get(path);
      const data = doc ? encoder.encode(serializeXml(doc)) : bytes;
      // Pictures are compressed already; deflating them again only costs time.
      out[path] = /\.(png|jpe?g|gif|emf|wmf|tiff?|bmp|webp)$/i.test(path) ? [data, { level: 0 }] : data;
    }
    return zipSync(out, { level: 6 });
  }
}
