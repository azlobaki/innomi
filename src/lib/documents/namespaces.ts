/**
 * An XML prefix is only a local nickname: Word writes `<w:t>`, but `<x:t>` or a
 * bare `<t>` mean the same when bound to the same namespace, and some tools do
 * write them. The code matches Office's usual prefixes, so names are translated
 * on reading; each element remembers how it was written.
 */
const OOXML = "http://schemas.openxmlformats.org/";
/** The "strict" flavour of the format, with addresses of its own. */
const STRICT = "http://purl.oclc.org/ooxml/";

const USUAL: Record<string, string> = {
  [`${OOXML}wordprocessingml/2006/main`]: "w",
  [`${STRICT}wordprocessingml/main`]: "w",
  [`${OOXML}spreadsheetml/2006/main`]: "",
  [`${STRICT}spreadsheetml/main`]: "",
  [`${OOXML}officeDocument/2006/relationships`]: "r",
  [`${STRICT}officeDocument/relationships`]: "r",
  [`${OOXML}officeDocument/2006/math`]: "m",
  [`${STRICT}officeDocument/math`]: "m",
  [`${OOXML}drawingml/2006/main`]: "a",
  [`${STRICT}drawingml/main`]: "a",
  [`${OOXML}drawingml/2006/chart`]: "c",
  [`${STRICT}drawingml/chart`]: "c",
  [`${OOXML}drawingml/2006/picture`]: "pic",
  [`${STRICT}drawingml/picture`]: "pic",
  [`${OOXML}drawingml/2006/wordprocessingDrawing`]: "wp",
  [`${STRICT}drawingml/wordprocessingDrawing`]: "wp",
  [`${OOXML}drawingml/2006/spreadsheetDrawing`]: "xdr",
  [`${STRICT}drawingml/spreadsheetDrawing`]: "xdr",
  [`${OOXML}markup-compatibility/2006`]: "mc",
  [`${OOXML}package/2006/relationships`]: "",
  [`${OOXML}package/2006/content-types`]: "",
  [`${OOXML}package/2006/metadata/core-properties`]: "cp",
  [`${OOXML}officeDocument/2006/extended-properties`]: "",
  [`${STRICT}officeDocument/extendedProperties`]: "",
  [`${OOXML}officeDocument/2006/custom-properties`]: "",
  [`${STRICT}officeDocument/customProperties`]: "",
  "http://purl.org/dc/elements/1.1/": "dc",
  "http://purl.org/dc/terms/": "dcterms",
  "urn:schemas-microsoft-com:vml": "v",
  "urn:schemas-microsoft-com:office:office": "o",
  "http://schemas.microsoft.com/office/word/2012/wordml": "w15",
  "http://schemas.microsoft.com/office/spreadsheetml/2010/11/ac": "x15ac",
  "http://schemas.microsoft.com/office/excel/2006/main": "xm",
  "http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments": "",
  "http://schemas.microsoft.com/office/drawing/2014/chartex": "cx",
  "http://schemas.microsoft.com/office/drawing/2010/slicer": "sle",
};

export type Scope = {
  /** Prefix as written → namespace address. "" is the default namespace. */
  prefixes: Map<string, string>;
  /** Every known namespace already has its usual prefix: nothing to translate. */
  usual: boolean;
};

export const ROOT_SCOPE: Scope = { prefixes: new Map(), usual: true };

export function childScope(parent: Scope, attrs: [string, string, string?][]): Scope {
  let prefixes: Map<string, string> | null = null;
  for (const [name, value] of attrs) {
    if (name !== "xmlns" && !name.startsWith("xmlns:")) continue;
    prefixes ??= new Map(parent.prefixes);
    prefixes.set(name === "xmlns" ? "" : name.slice(6), value);
  }
  if (!prefixes) return parent;
  let usual = true;
  for (const [prefix, address] of prefixes) {
    const known = USUAL[address];
    if (known !== undefined && known !== prefix) usual = false;
  }
  return { prefixes, usual };
}

function translate(name: string, prefix: string, local: string, scope: Scope): string {
  const address = scope.prefixes.get(prefix);
  const known = address === undefined ? undefined : USUAL[address];
  if (known === undefined) return name;
  return known === "" ? local : `${known}:${local}`;
}

export function canonicalName(name: string, scope: Scope): string {
  if (scope.usual) return name;
  const colon = name.indexOf(":");
  return translate(name, colon === -1 ? "" : name.slice(0, colon), name.slice(colon + 1), scope);
}

/** An attribute without a prefix belongs to its element: the default namespace does not apply. */
export function canonicalAttr(name: string, scope: Scope): string {
  const colon = name.indexOf(":");
  if (colon === -1 || name.startsWith("xmlns:") || name.startsWith("xml:")) return name;
  return translate(name, name.slice(0, colon), name.slice(colon + 1), scope);
}

/** How to write an element created here, where the file has its own prefixes. */
export function writtenName(
  name: string,
  scope: Scope,
  parent: { name: string; written: string | null } | null,
): string {
  if (scope.usual) return name;
  const split = (full: string): [string, string] => {
    const colon = full.indexOf(":");
    return [colon === -1 ? "" : full.slice(0, colon), full.slice(colon + 1)];
  };
  const [prefix, local] = split(name);
  const join = (written: string) => (written === "" ? local : `${written}:${local}`);
  // Several namespaces have no usual prefix: the parent's is the right one.
  if (parent?.written != null && split(parent.name)[0] === prefix) return join(split(parent.written)[0]);
  for (const [written, address] of scope.prefixes) if (USUAL[address] === prefix) return join(written);
  return name;
}
