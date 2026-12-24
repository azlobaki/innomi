import { newId, parseTemplates, type Template } from "./types.ts";

/** A file the user keeps or hands to a colleague. It holds the values to find, in clear. */
export function exportTemplates(templates: Template[]): string {
  return `${JSON.stringify({ app: "innomi", version: 1, templates }, null, 2)}\n`;
}

/**
 * The templates of a file, ready to be added to `existing`, or null when it
 * holds none. They get new ids, and a name already taken gets a number:
 * importing never replaces anything.
 */
export function importTemplates(existing: Template[], file: string): Template[] | null {
  let content: unknown;
  try {
    content = JSON.parse(file);
  } catch {
    return null;
  }
  const list = Array.isArray(content) ? content : (content as { templates?: unknown } | null)?.templates;
  const templates = parseTemplates(list);
  if (templates.length === 0) return null;
  const taken = new Set(existing.map((template) => template.name.toLowerCase()));
  return templates.map((template) => {
    let name = template.name.trim();
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${template.name.trim()} (${n})`;
    taken.add(name.toLowerCase());
    return { ...template, id: newId(), name, rules: template.rules.map((rule) => ({ ...rule, id: newId() })) };
  });
}
