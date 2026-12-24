"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "@/i18n/LocaleContext";
import type { RuleIssue } from "@/lib/restore";
import type { Rule, Template } from "@/lib/types";
import type { Direction } from "./ModeBar";
import { BUTTON, BUTTON_DANGER, FIELD, LABEL } from "./ui";

type Props = {
  rules: Rule[];
  counts: Record<string, number>;
  issues: Record<string, RuleIssue[]>;
  direction: Direction;
  templates: Template[];
  selectedTemplateId: string;
  templateName: string;
  onSelectTemplate: (id: string) => void;
  onDeleteTemplate: () => void;
  onSaveTemplate: () => void;
  onExportTemplates: () => void;
  onImportTemplates: (file: File) => void;
  onTemplateNameChange: (name: string) => void;
  onRuleChange: (id: string, patch: Partial<Rule>) => void;
  /** Returns the new rule's id so it can be focused once rendered. */
  onAddRule: () => string;
  onRemoveRule: (id: string) => void;
  onClearRules: () => void;
  /** Fills the rule's replacement with the next free numbered marker. */
  onGenerateMarker: (id: string) => void;
};

const ICON_BUTTON =
  "h-7 w-7 shrink-0 border border-control bg-field text-muted pointer-coarse:h-11 pointer-coarse:w-11 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink";
const TOGGLE =
  "min-h-6 whitespace-nowrap border px-1.5 text-[11px] pointer-coarse:min-h-11 pointer-coarse:px-2.5 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink";
const TOGGLE_ON = "border-ink bg-ink text-paper";
const TOGGLE_OFF = "border-control bg-field text-muted hover:border-ink hover:text-ink";

/** How a rule compares texts. `sign` is the shorthand shown before the words. */
const TOGGLES = [
  { field: "caseSensitive", name: "case", sign: "Aa", label: "matchCase", title: "matchCaseTitle" },
  { field: "ignoreAccents", name: "accents", sign: "é", label: "ignoreAccents", title: "ignoreAccentsTitle" },
  { field: "wholeWord", name: "word", sign: "ab", label: "matchWord", title: "matchWordTitle" },
] as const;

/** A section title that folds its section on narrow screens, where room is short. */
function FoldTitle({
  open,
  controls,
  onToggle,
  children,
}: {
  open: boolean;
  controls: string;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <h2 className={LABEL}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={controls}
        onClick={onToggle}
        className="flex items-center gap-2 text-left pointer-coarse:min-h-11 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink lg:hidden"
      >
        <span aria-hidden className="w-3 font-mono">
          {open ? "−" : "+"}
        </span>
        <span>{children}</span>
      </button>
      <span className="max-lg:hidden">{children}</span>
    </h2>
  );
}

/** Which issues matter in each direction: a deletion only hurts on the way back. */
const SHOWN: Record<Direction, RuleIssue["kind"][]> = {
  anonymize: ["sharedMarker", "markerInSource", "shadowed"],
  restore: ["deletion", "sharedMarker"],
};

export default function RulesPanel({
  rules,
  counts,
  issues,
  direction,
  templates,
  selectedTemplateId,
  templateName,
  onSelectTemplate,
  onDeleteTemplate,
  onSaveTemplate,
  onExportTemplates,
  onImportTemplates,
  onTemplateNameChange,
  onRuleChange,
  onAddRule,
  onRemoveRule,
  onClearRules,
  onGenerateMarker,
}: Props) {
  const t = useT();
  const listRef = useRef<HTMLUListElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  // Only looked at on narrow screens; wide ones always show both.
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(true);
  // The rule to focus once it shows up in the list.
  const focusRef = useRef<{ id: string; field: "find" | "replace" } | null>(null);
  const trimmedName = templateName.trim();
  const overwrites = useMemo(
    () =>
      templates.some(
        (template) => template.name.toLowerCase() === trimmedName.toLowerCase(),
      ),
    [templates, trimmedName],
  );
  const activeRules = rules.filter((rule) => rule.find.length > 0).length;

  function describeIssue(issue: RuleIssue): string {
    switch (issue.kind) {
      case "deletion":
        return t.rules.issue.deletion;
      case "sharedMarker":
        return t.rules.issue.sharedMarker(issue.with);
      case "markerInSource":
        return t.rules.issue.markerInSource(issue.count);
      case "shadowed":
        return t.rules.issue.shadowed(issue.by);
    }
  }

  function focusInput(target: { id: string; field: "find" | "replace" }) {
    const input = listRef.current?.querySelector<HTMLInputElement>(
      // Ids loaded from storage may hold any character.
      `[data-rule="${CSS.escape(target.id)}"][data-field="${target.field}"]`,
    );
    if (!input) return false;
    input.focus();
    input.scrollIntoView({ block: "nearest" });
    return true;
  }

  useEffect(() => {
    if (focusRef.current && focusInput(focusRef.current)) focusRef.current = null;
  }, [rules]);

  function focusRule(id: string, field: "find" | "replace") {
    if (!focusInput({ id, field })) focusRef.current = { id, field };
  }

  function handleAdd() {
    setRulesOpen(true);
    focusRef.current = { id: onAddRule(), field: "find" };
  }

  function handleRemove(id: string) {
    const index = rules.findIndex((rule) => rule.id === id);
    const neighbour = rules[index + 1] ?? rules[index - 1];
    // The button that had the focus goes away with its rule.
    if (neighbour) focusRule(neighbour.id, "find");
    else document.getElementById("add-rule")?.focus();
    onRemoveRule(id);
  }

  return (
    <aside className="flex w-full shrink-0 flex-col border-rule bg-panel max-lg:border-b lg:w-[min(34vw,420px)] lg:min-w-[340px] lg:border-r">
      <section className="border-b border-hairline px-4 py-2 lg:py-3">
        <FoldTitle open={templatesOpen} controls="templates" onToggle={() => setTemplatesOpen(!templatesOpen)}>
          {t.templates.heading}
          {templates.length > 0 && <span className="font-normal text-faint"> · {templates.length}</span>}
        </FoldTitle>
        <div id="templates" className={templatesOpen ? "" : "max-lg:hidden"}>
          <div className="mt-2 flex gap-1">
            <select
              aria-label={t.templates.load}
              className={`${FIELD} cursor-pointer`}
              value={selectedTemplateId}
              onChange={(event) => onSelectTemplate(event.target.value)}
            >
              <option value="">
                {templates.length ? t.templates.loadPlaceholder : t.templates.none}
              </option>
              {templates.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name} ({template.rules.length})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={onDeleteTemplate}
              disabled={!selectedTemplateId}
              title={t.templates.deleteTitle}
              className={BUTTON_DANGER}
            >
              {t.templates.delete}
            </button>
          </div>
          <div className="mt-1 flex gap-1">
            <input
              className={FIELD}
              placeholder={t.templates.namePlaceholder}
              aria-label={t.templates.nameLabel}
              value={templateName}
              onChange={(event) => onTemplateNameChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && trimmedName) onSaveTemplate();
              }}
            />
            <button
              type="button"
              onClick={onSaveTemplate}
              disabled={!trimmedName}
              className={BUTTON}
            >
              {overwrites ? t.templates.update : t.templates.save}
            </button>
          </div>
          <div className="mt-1 flex gap-1">
            <button
              id="import-templates"
              type="button"
              onClick={() => importRef.current?.click()}
              title={t.templates.importTitle}
              className={BUTTON}
            >
              {t.templates.import}
            </button>
            <button
              id="export-templates"
              type="button"
              onClick={onExportTemplates}
              disabled={templates.length === 0}
              title={t.templates.exportTitle}
              className={BUTTON}
            >
              {t.templates.export}
            </button>
            <input
              ref={importRef}
              id="import-input"
              type="file"
              accept=".json,application/json"
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) onImportTemplates(file);
                event.target.value = "";
              }}
            />
          </div>
        </div>
      </section>

      <section className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-hairline px-4 py-2">
          <FoldTitle open={rulesOpen} controls="rules" onToggle={() => setRulesOpen(!rulesOpen)}>
            {t.rules.heading}{" "}
            <span className="font-normal text-faint">{t.rules.active(activeRules)}</span>
          </FoldTitle>
          <button
            type="button"
            onClick={onClearRules}
            disabled={rules.length === 0}
            className={`${BUTTON_DANGER} ml-auto whitespace-nowrap`}
          >
            {t.rules.clearAll}
          </button>
          <button
            id="add-rule"
            type="button"
            onClick={handleAdd}
            title={t.rules.addTitle}
            className={`${BUTTON} whitespace-nowrap`}
          >
            {t.rules.add}
          </button>
        </div>

        {/* Bounded on narrow screens too, so a long list never pushes the text away. */}
        <ul
          ref={listRef}
          id="rules"
          className={`relative max-h-[45dvh] min-h-0 flex-1 overflow-y-auto lg:max-h-none ${rulesOpen ? "" : "max-lg:hidden"}`}
        >
          {rules.map((rule, index) => {
            const hits = counts[rule.id] ?? 0;
            const shown = (issues[rule.id] ?? []).filter((issue) =>
              SHOWN[direction].includes(issue.kind),
            );
            const next = rules[index + 1];
            return (
              <li key={rule.id} className="border-b border-hairline px-4 py-2">
                <div role="group" aria-label={t.rules.group(index + 1)}>
                  <div className="flex items-center gap-1">
                    <span aria-hidden className="w-6 shrink-0 font-mono text-[11px] tabular-nums text-faint">
                      {index + 1}
                    </span>
                    <input
                      className={FIELD}
                      placeholder={t.rules.find}
                      aria-label={t.rules.find}
                      spellCheck={false}
                      autoComplete="off"
                      data-rule={rule.id}
                      data-field="find"
                      value={rule.find}
                      onChange={(event) => onRuleChange(rule.id, { find: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" || event.ctrlKey || event.metaKey) return;
                        event.preventDefault();
                        focusRule(rule.id, "replace");
                      }}
                    />
                    <button
                      type="button"
                      data-remove={rule.id}
                      onClick={() => handleRemove(rule.id)}
                      title={t.rules.delete}
                      aria-label={t.rules.delete}
                      className={`${ICON_BUTTON} text-base leading-none hover:border-cut hover:bg-cut hover:text-paper`}
                    >
                      ×
                    </button>
                  </div>
                  <div className="mt-1 flex items-center gap-1">
                    <span aria-hidden className="w-6 shrink-0 font-mono text-xs text-faint">
                      →
                    </span>
                    <input
                      className={FIELD}
                      placeholder={t.rules.replacePlaceholder}
                      aria-label={t.rules.replaceLabel}
                      spellCheck={false}
                      autoComplete="off"
                      data-rule={rule.id}
                      data-field="replace"
                      value={rule.replace}
                      onChange={(event) => onRuleChange(rule.id, { replace: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" || event.ctrlKey || event.metaKey) return;
                        event.preventDefault();
                        if (next) focusRule(next.id, "find");
                        else handleAdd();
                      }}
                    />
                    <button
                      type="button"
                      data-marker={rule.id}
                      onClick={() => onGenerateMarker(rule.id)}
                      title={t.rules.marker}
                      aria-label={t.rules.marker}
                      className={`${ICON_BUTTON} font-mono text-xs hover:border-ink hover:text-ink`}
                    >
                      #
                    </button>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1 pl-7">
                    {TOGGLES.map(({ field, name, sign, label, title }) => (
                      <button
                        key={field}
                        type="button"
                        aria-pressed={rule[field]}
                        data-toggle={name}
                        title={t.rules[title]}
                        onClick={() => onRuleChange(rule.id, { [field]: !rule[field] })}
                        className={`${TOGGLE} ${rule[field] ? TOGGLE_ON : TOGGLE_OFF}`}
                      >
                        <span aria-hidden className="mr-1 font-mono">
                          {sign}
                        </span>
                        {t.rules[label]}
                      </button>
                    ))}
                    <span
                      className={`ml-auto font-mono text-xs tabular-nums ${hits > 0 ? "text-ink" : "text-faint"}`}
                      title={t.rules.occurrences(hits)}
                    >
                      {rule.find && (
                        <>
                          <span aria-hidden>×{hits}</span>
                          <span className="sr-only">{t.rules.occurrences(hits)}</span>
                        </>
                      )}
                    </span>
                  </div>
                </div>
                {shown.length > 0 && (
                  <ul className="mt-1 pl-7 text-[11px] leading-snug text-cut" data-issues={rule.id}>
                    {shown.map((issue) => (
                      <li key={issue.kind}>{describeIssue(issue)}</li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
          {rules.length === 0 && (
            <li className="px-4 py-6 text-center text-sm text-muted">
              {t.rules.empty}
            </li>
          )}
        </ul>
      </section>
    </aside>
  );
}
