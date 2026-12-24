/**
 * The files Innomi opens, by extension. Kept apart from the parsing code so the
 * file picker can use it without loading that code.
 */
export const TEXT_EXTENSIONS = [
  "txt", "md", "markdown", "log", "json", "xml", "html", "htm", "yaml", "yml", "ini", "conf", "sql", "eml",
];

export const ACCEPT = [".docx", ".xlsx", ".csv", ".tsv", ...TEXT_EXTENSIONS.map((ext) => `.${ext}`)].join(",");

/** Past this, a browser tab struggles to hold the file, its parts and the result. */
export const MAX_BYTES = 100 * 1024 * 1024;
