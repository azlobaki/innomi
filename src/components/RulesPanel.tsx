"use client";

import { useEffect, useMemo, useRef } from "react";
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
  "h-7 w-7 shrink-0 border text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink";
const TOGGLE_ON = "border-ink bg-ink text-paper";
const TOGGLE_OFF = "border-hairline bg-field text-faint hover:border-ink hover:text-ink";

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
  onTemplateNameChange,
  onRuleChange,
  onAddRule,
  onRemoveRule,
  onClearRules,
  onGenerateMarker,
}: Props) {
  const t = useT();
  const listRef = useRef<HTMLUListElement>(null);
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
    focusRef.current = { id: onAddRule(), field: "find" };
  }

  return (
    <aside className="flex w-full shrink-0 flex-col border-rule bg-panel max-lg:border-b lg:w-[min(34vw,420px)] lg:min-w-[340px] lg:border-r">
      <section className="border-b border-hairline px-4 py-3">
        <h2 className={LABEL}>{t.templates.heading}</h2>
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
      </section>

      <section className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-hairline px-4 py-2">
          <h2 className={LABEL}>
            {t.rules.heading}{" "}
            <span className="normal-case tracking-normal text-faint">
              {t.rules.active(activeRules)}
            </span>
          </h2>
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
          className="relative max-h-[45dvh] min-h-0 flex-1 overflow-y-auto lg:max-h-none"
        >
          {rules.map((rule, index) => {
            const hits = counts[rule.id] ?? 0;
            const shown = (issues[rule.id] ?? []).filter((issue) =>
              SHOWN[direction].includes(issue.kind),
            );
            const next = rules[index + 1];
            return (
              <li
                key={rule.id}
                className="border-b border-hairline px-4 py-2"
              >
                <div className="flex items-center gap-1">
                  <span className="w-6 shrink-0 font-mono text-[11px] tabular-nums text-faint">
                    {index + 1}
                  </span>
                  <input
                    className={FIELD}
                    placeholder={t.rules.find}
                    aria-label={t.rules.find}
                    spellCheck={false}
                    data-rule={rule.id}
                    data-field="find"
                    value={rule.find}
                    onChange={(event) =>
                      onRuleChange(rule.id, { find: event.target.value })
                    }
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      focusRule(rule.id, "replace");
                    }}
                  />
                  <button
                    type="button"
                    aria-pressed={rule.caseSensitive}
                    title={
                      rule.caseSensitive
                        ? t.rules.caseOn
                        : t.rules.caseOff
                    }
                    onClick={() =>
                      onRuleChange(rule.id, { caseSensitive: !rule.caseSensitive })
                    }
                    className={`${ICON_BUTTON} ${rule.caseSensitive ? TOGGLE_ON : TOGGLE_OFF}`}
                  >
                    Aa
                    <span className="sr-only">{t.rules.matchCase}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={rule.ignoreAccents}
                    data-toggle="accents"
                    title={rule.ignoreAccents ? t.rules.accentsOn : t.rules.accentsOff}
                    onClick={() =>
                      onRuleChange(rule.id, { ignoreAccents: !rule.ignoreAccents })
                    }
                    className={`${ICON_BUTTON} ${rule.ignoreAccents ? TOGGLE_ON : TOGGLE_OFF}`}
                  >
                    é
                    <span className="sr-only">{t.rules.ignoreAccents}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={rule.wholeWord}
                    data-toggle="word"
                    title={rule.wholeWord ? t.rules.wordOn : t.rules.wordOff}
                    onClick={() => onRuleChange(rule.id, { wholeWord: !rule.wholeWord })}
                    className={`${ICON_BUTTON} ${rule.wholeWord ? TOGGLE_ON : TOGGLE_OFF}`}
                  >
                    <span aria-hidden className="underline decoration-1 underline-offset-2">
                      ab
                    </span>
                    <span className="sr-only">{t.rules.matchWord}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveRule(rule.id)}
                    title={t.rules.delete}
                    aria-label={t.rules.delete}
                    className={`${ICON_BUTTON} border-hairline bg-field text-base leading-none text-faint hover:border-cut hover:bg-cut hover:text-paper`}
                  >
                    ×
                  </button>
                </div>
                <div className="mt-1 flex items-center gap-1">
                  <span
                    aria-hidden
                    className="w-6 shrink-0 font-mono text-xs text-faint"
                  >
                    →
                  </span>
                  <input
                    className={FIELD}
                    placeholder={t.rules.replacePlaceholder}
                    aria-label={t.rules.replaceLabel}
                    spellCheck={false}
                    data-rule={rule.id}
                    data-field="replace"
                    value={rule.replace}
                    onChange={(event) =>
                      onRuleChange(rule.id, { replace: event.target.value })
                    }
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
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
                    className={`${ICON_BUTTON} ${TOGGLE_OFF} font-mono`}
                  >
                    #
                  </button>
                  <span
                    className={`w-[3.75rem] shrink-0 text-right font-mono text-xs tabular-nums ${
                      hits > 0 ? "text-ink" : "text-faint"
                    }`}
                    title={t.rules.occurrences(hits)}
                  >
                    {rule.find ? `×${hits}` : ""}
                  </span>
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
