"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import DocumentArea from "@/components/DocumentArea";
import Footer from "@/components/Footer";
import LocaleSwitch from "@/components/LocaleSwitch";
import ModeBar, { type Direction, type View } from "@/components/ModeBar";
import RulesPanel from "@/components/RulesPanel";
import { HEADER, LABEL, WORDMARK } from "@/components/ui";
import WorkArea from "@/components/WorkArea";
import { useDocument } from "@/hooks/useDocument";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { useSettings } from "@/hooks/useSettings";
import { LocaleProvider } from "@/i18n/LocaleContext";
import { messages } from "@/i18n/messages";
import { EMPTY_RESULT, anonymize, type AnonymizeResult } from "@/lib/anonymize";
import { NO_CLEANING } from "@/lib/documents/common";
import { dominantForms, invertRules, nextMarker, ruleIssues } from "@/lib/restore";
import { STORAGE_KEY, emptyRule, newId, parseTemplates } from "@/lib/types";
import type { Rule, Template } from "@/lib/types";

type Applied = { result: AnonymizeResult; input: string; rules: Rule[] };
type PerDirection<T> = Record<Direction, T>;

export default function Home() {
  const { locale, setLocale } = useSettings();
  // This component owns the provider, so it reads its own strings directly.
  const t = messages[locale].page;
  const [templates, setTemplates] = useLocalStorage<Template[]>(
    STORAGE_KEY,
    [],
    parseTemplates,
  );
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [templateName, setTemplateName] = useState("");

  const [rules, setRules] = useState<Rule[]>(() => [emptyRule(), emptyRule()]);
  const [view, setView] = useState<View>("text");
  const [direction, setDirection] = useState<Direction>("anonymize");
  // The text to anonymize and the reply to restore are kept apart, so going
  // back and forth between the two never loses either.
  const [inputs, setInputs] = useState<PerDirection<string>>({ anonymize: "", restore: "" });
  const [live, setLive] = useState(false);
  const [applied, setApplied] = useState<PerDirection<Applied | null>>({
    anonymize: null,
    restore: null,
  });
  const doc = useDocument();

  // A case-insensitive rule "alice" that met "Alice" restores "Alice".
  const lastSourcePieces = applied.anonymize?.result.sourcePieces;
  const forms = useMemo(() => dominantForms(lastSourcePieces ?? []), [lastSourcePieces]);
  const restoreRules = useMemo(() => invertRules(rules, forms), [rules, forms]);
  const activeRules = direction === "restore" ? restoreRules : rules;
  const input = inputs[direction];

  const liveResult = useMemo(
    () => (live ? anonymize(input, activeRules) : null),
    [live, input, activeRules],
  );
  const current = applied[direction];
  const result = live ? (liveResult ?? EMPTY_RESULT) : (current?.result ?? EMPTY_RESULT);
  // Only worth flagging once there is actually something to process.
  const stale =
    input.length > 0 &&
    (!current || current.input !== input || current.rules !== activeRules);
  // Source highlights are offsets into the text the result was computed from.
  // Once that text has moved on, they would point at the wrong words.
  const sourcePieces = live || !stale ? result.sourcePieces : null;

  const docCleaning = direction === "restore" ? NO_CLEANING : doc.options;
  const docStale =
    !doc.processed ||
    doc.processed.file !== doc.file ||
    doc.processed.rules !== activeRules ||
    doc.processed.options !== docCleaning;
  const counts =
    view === "document" ? (docStale ? {} : (doc.processed?.result.counts ?? {})) : result.counts;

  // Typing in a big text should not wait for the marker checks.
  const deferredSource = useDeferredValue(inputs.anonymize);
  const issues = useMemo(
    () => ruleIssues(rules, view === "text" ? deferredSource : ""),
    [rules, deferredSource, view],
  );

  const rulesById = useMemo(
    () => Object.fromEntries(activeRules.map((rule) => [rule.id, rule])),
    [activeRules],
  );

  const handleApplyDocument = useCallback(() => {
    void doc.process(activeRules, docCleaning, messages[locale].docs.placeholders);
  }, [doc, activeRules, docCleaning, locale]);

  const handleApply = useCallback(() => {
    if (view === "document") {
      handleApplyDocument();
      return;
    }
    setApplied((previous) => ({
      ...previous,
      [direction]: { result: anonymize(input, activeRules), input, rules: activeRules },
    }));
  }, [view, direction, input, activeRules, handleApplyDocument]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        handleApply();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleApply]);

  // A file dropped anywhere opens in the document view, instead of the browser
  // navigating away to display it.
  const openDocument = doc.open;
  useEffect(() => {
    function onDragOver(event: DragEvent) {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    }
    function onDrop(event: DragEvent) {
      const file = event.dataTransfer?.files[0];
      if (!file) return;
      event.preventDefault();
      setView("document");
      void openDocument(file);
    }
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [openDocument]);

  /** Keeps the live result on screen when leaving the state that produced it. */
  function freezeLive() {
    if (live && liveResult) {
      setApplied((previous) => ({
        ...previous,
        [direction]: { result: liveResult, input, rules: activeRules },
      }));
    }
  }

  function handleLiveChange(next: boolean) {
    // Leaving live mode keeps the result already on screen instead of blanking it.
    if (!next) freezeLive();
    setLive(next);
  }

  function handleDirectionChange(next: Direction) {
    if (next === direction) return;
    freezeLive();
    setDirection(next);
  }

  function handleGenerateMarker(id: string) {
    setRules((previous) =>
      previous.map((rule) =>
        rule.id === id ? { ...rule, replace: nextMarker(previous, rule) } : rule,
      ),
    );
  }

  const sortedTemplates = useMemo(
    () => [...templates].sort((a, b) => a.name.localeCompare(b.name, "en")),
    [templates],
  );

  function handleSelectTemplate(id: string) {
    setSelectedTemplateId(id);
    if (!id) return;
    const template = templates.find((candidate) => candidate.id === id);
    if (!template) return;
    // Copy the rules out of the stored template so edits stay local until saved.
    setRules(
      template.rules.length
        ? template.rules.map((rule) => ({ ...rule }))
        : [emptyRule()],
    );
    setTemplateName(template.name);
  }

  function handleSaveTemplate() {
    const name = templateName.trim();
    if (!name) return;
    const saved = rules
      .filter((rule) => rule.find.length > 0)
      .map((rule) => ({ ...rule }));
    const existing = templates.find(
      (template) => template.name.toLowerCase() === name.toLowerCase(),
    );
    if (
      existing &&
      !window.confirm(t.confirmReplace(existing.name))
    ) {
      return;
    }
    const template: Template = {
      id: existing?.id ?? newId(),
      name,
      rules: saved,
      updatedAt: Date.now(),
    };
    setTemplates((previous) =>
      existing
        ? previous.map((item) => (item.id === existing.id ? template : item))
        : [...previous, template],
    );
    setSelectedTemplateId(template.id);
  }

  function handleDeleteTemplate() {
    const template = templates.find((item) => item.id === selectedTemplateId);
    if (!template) return;
    if (!window.confirm(t.confirmDelete(template.name))) return;
    setTemplates((previous) => previous.filter((item) => item.id !== template.id));
    setSelectedTemplateId("");
  }

  function handleRuleChange(id: string, patch: Partial<Rule>) {
    setRules((previous) =>
      previous.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)),
    );
  }

  function handleAddRule(): string {
    const rule = emptyRule();
    setRules((previous) => [...previous, rule]);
    return rule.id;
  }

  function handleClearRules() {
    const hasContent = rules.some((rule) => rule.find || rule.replace);
    if (hasContent && !window.confirm(t.confirmClear)) return;
    setRules([emptyRule()]);
    setSelectedTemplateId("");
  }

  return (
    <LocaleProvider locale={locale}>
      <title>{t.title}</title>
      <div data-localised className="contents">
        {/* On wide screens the app is exactly one window tall: the rules and both
            texts scroll inside their own panels, so the controls never move away. */}
        <div className="flex min-h-dvh flex-col lg:h-dvh lg:min-h-0">
          <header className={HEADER}>
            <h1 className={WORDMARK}>Innomi</h1>
            <p className="text-sm text-muted">{t.tagline}</p>
            <p className={`${LABEL} sm:ml-auto`}>
              {t.claim}
            </p>
            <LocaleSwitch locale={locale} onChange={setLocale} />
          </header>

          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            <RulesPanel
              rules={rules}
              counts={counts}
              issues={issues}
              direction={direction}
              templates={sortedTemplates}
              selectedTemplateId={selectedTemplateId}
              templateName={templateName}
              onSelectTemplate={handleSelectTemplate}
              onDeleteTemplate={handleDeleteTemplate}
              onSaveTemplate={handleSaveTemplate}
              onTemplateNameChange={setTemplateName}
              onRuleChange={handleRuleChange}
              onAddRule={handleAddRule}
              onRemoveRule={(id) =>
                setRules((previous) => previous.filter((rule) => rule.id !== id))
              }
              onClearRules={handleClearRules}
              onGenerateMarker={handleGenerateMarker}
            />
            <main className="flex min-h-0 min-w-0 flex-1 flex-col">
              <ModeBar
                view={view}
                direction={direction}
                onViewChange={setView}
                onDirectionChange={handleDirectionChange}
              />
              {view === "text" ? (
                <WorkArea
                  direction={direction}
                  input={input}
                  output={result.output}
                  sourcePieces={sourcePieces}
                  outputPieces={result.outputPieces}
                  rulesById={rulesById}
                  total={result.total}
                  live={live}
                  stale={stale}
                  onInputChange={(value) =>
                    setInputs((previous) => ({ ...previous, [direction]: value }))
                  }
                  onLiveChange={handleLiveChange}
                  onApply={handleApply}
                />
              ) : (
                <DocumentArea
                  direction={direction}
                  file={doc.file}
                  error={doc.error}
                  busy={doc.busy}
                  options={doc.options}
                  processed={doc.processed}
                  stale={docStale}
                  onOptionsChange={doc.setOptions}
                  onOpen={(file) => void doc.open(file)}
                  onClose={doc.close}
                  onApply={handleApplyDocument}
                />
              )}
            </main>
          </div>

          <Footer />
        </div>
      </div>
    </LocaleProvider>
  );
}
