"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import DocumentArea from "@/components/DocumentArea";
import Footer from "@/components/Footer";
import LocaleSwitch from "@/components/LocaleSwitch";
import Notice, { type NoticeContent } from "@/components/Notice";
import ModeBar, { type Direction, type View } from "@/components/ModeBar";
import RulesPanel from "@/components/RulesPanel";
import { HEADER, LABEL, WORDMARK } from "@/components/ui";
import WorkArea from "@/components/WorkArea";
import { saveFile, useDocument } from "@/hooks/useDocument";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { useSettings } from "@/hooks/useSettings";
import { LocaleProvider } from "@/i18n/LocaleContext";
import { messages } from "@/i18n/messages";
import { EMPTY_RESULT, anonymize, type AnonymizeResult } from "@/lib/anonymize";
import { NO_CLEANING } from "@/lib/documents/common";
import {
  currentForms,
  dominantForms,
  nextMarker,
  remember,
  restoreRules,
  ruleIssues,
  unknownMarkers,
  type Remembered,
} from "@/lib/restore";
import { suggest, type Suggestion } from "@/lib/suggest";
import { exportTemplates, importTemplates } from "@/lib/transfer";
import { STORAGE_KEY, emptyRule, newId, parseTemplates } from "@/lib/types";
import type { Rule, Template } from "@/lib/types";

type Applied = { result: AnonymizeResult; input: string; rules: Rule[] };
type PerDirection<T> = Record<Direction, T>;

/** Below this, a live preview follows each keystroke at once; above, it may lag behind the typing. */
const INSTANT_LIVE = 20_000;
const NO_RULES: Rule[] = [];

const hasContent = (rules: Rule[]) => rules.some((rule) => rule.find || rule.replace);

/** On a phone the result sits below the text: bring it into view once computed. */
function showResult(id: string) {
  if (!window.matchMedia("(max-width: 1023px)").matches) return;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // After the result has been drawn.
  window.setTimeout(() => {
    document.getElementById(id)?.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
  }, 50);
}

/** Adds a rule, with its own marker, for each value; empty rules are filled first. */
function withRulesFor(rules: Rule[], values: { find: string; wholeWord: boolean }[]): { rules: Rule[]; added: Rule[] } {
  let next = rules;
  const added: Rule[] = [];
  for (const { find, wholeWord } of values) {
    const free = next.findIndex((rule) => !rule.find && !rule.replace);
    const draft = { ...(free === -1 ? emptyRule() : next[free]), find, wholeWord };
    const rule = { ...draft, replace: nextMarker(next, draft) };
    next = free === -1 ? [...next, rule] : next.map((other, index) => (index === free ? rule : other));
    added.push(rule);
  }
  return { rules: next, added };
}

export default function Home() {
  const { locale, setLocale } = useSettings();
  // This component owns the provider, so it reads its own strings directly.
  const t = messages[locale].page;
  const n = messages[locale].notice;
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

  const [notice, setNotice] = useState<NoticeContent | null>(null);
  // A case-insensitive rule "alice" that met "Alice" restores "Alice", whether
  // it met it in a text or in a document.
  const [remembered, setRemembered] = useState<Remembered>({});
  const rulesBack = useMemo(() => restoreRules(rules, currentForms(rules, remembered)), [rules, remembered]);
  const activeRules = direction === "restore" ? rulesBack : rules;
  const input = inputs[direction];

  const deferredInput = useDeferredValue(input);
  const liveInput = input.length <= INSTANT_LIVE ? input : deferredInput;
  const liveResult = useMemo(
    () => (live ? anonymize(liveInput, activeRules) : null),
    [live, liveInput, activeRules],
  );
  const current = applied[direction];
  const result = live ? (liveResult ?? EMPTY_RESULT) : (current?.result ?? EMPTY_RESULT);
  // Whatever is on the right no longer answers what is on the left.
  const stale = live
    ? liveInput !== input
    : current
      ? current.input !== input || current.rules !== activeRules
      : input.length > 0;
  // Source highlights are offsets into the text the result was computed from.
  // Once that text has moved on, they would point at the wrong words.
  const sourcePieces = stale ? null : result.sourcePieces;
  const unknown = useMemo(
    () => (direction === "restore" ? unknownMarkers(result.outputPieces) : []),
    [direction, result],
  );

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
  const deferredRules = useDeferredValue(rules);
  const [ignored, setIgnored] = useState<ReadonlySet<string>>(new Set());
  const docResult = doc.processed?.result ?? null;
  const deferredPieces = useDeferredValue(result.sourcePieces);
  // Only once something was applied: before that, everything is left over.
  const suggestions = useMemo(() => {
    if (direction === "restore") return [];
    const pieces =
      view === "document" ? (docResult ? [{ text: docResult.preview, ruleId: null }] : []) : deferredPieces;
    if (pieces.length === 0) return [];
    // A rule added since then takes its suggestion off the list at once.
    return suggest(pieces, deferredRules).filter(
      ({ value }) => !ignored.has(value) && anonymize(value, deferredRules).sourcePieces.some((piece) => piece.ruleId === null),
    );
  }, [direction, view, docResult, deferredPieces, deferredRules, ignored]);
  const docUnknown = useMemo(
    () => (direction === "restore" && docResult ? unknownMarkers([{ text: docResult.preview, ruleId: null }]) : []),
    [direction, docResult],
  );
  const issues = useMemo(
    () => ruleIssues(rules, view === "text" ? deferredSource : ""),
    [rules, deferredSource, view],
  );

  const rulesById = useMemo(() => {
    const byId: Record<string, Rule> = {};
    // The variants of a marker share its id; the first is the marker itself.
    for (const rule of activeRules) byId[rule.id] ??= rule;
    return byId;
  }, [activeRules]);

  const keepForms = useCallback((from: Rule[], forms: Record<string, string>) => {
    setRemembered((previous) => ({ ...previous, ...remember(from, forms) }));
  }, []);

  const processDocument = doc.process;
  const handleApplyDocument = useCallback(async () => {
    const restoring = direction === "restore";
    const placeholders = messages[locale].docs.placeholders;
    const processed = await processDocument(activeRules, docCleaning, placeholders, restoring);
    if (!processed) return;
    if (!restoring) keepForms(activeRules, processed.forms);
    showResult("doc-result-panel");
  }, [processDocument, direction, activeRules, docCleaning, locale, keepForms]);

  const handleApply = useCallback(() => {
    if (view === "document") {
      void handleApplyDocument();
      return;
    }
    const next = anonymize(input, activeRules);
    setApplied((previous) => ({ ...previous, [direction]: { result: next, input, rules: activeRules } }));
    if (direction === "anonymize") keepForms(activeRules, dominantForms(next.sourcePieces));
    if (input) showResult("output-panel");
  }, [view, direction, input, activeRules, handleApplyDocument, keepForms]);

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
        [direction]: { result: liveResult, input: liveInput, rules: activeRules },
      }));
      if (direction === "anonymize") keepForms(activeRules, dominantForms(liveResult.sourcePieces));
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

  /** Replaces the rules, and lets the user go back to the ones they had. */
  function replaceRules(next: Rule[], message: string, templateId = "", name = templateName) {
    if (hasContent(rules)) {
      setNotice({
        message,
        undo: () => {
          setRules(rules);
          setSelectedTemplateId(selectedTemplateId);
          setTemplateName(templateName);
        },
      });
    }
    setRules(next);
    setSelectedTemplateId(templateId);
    setTemplateName(name);
  }

  /** Same for the text on the left. */
  function replaceInput(value: string, message: string) {
    if (input && input !== value) {
      setNotice({ message, undo: () => setInputs((previous) => ({ ...previous, [direction]: input })) });
    }
    setInputs((previous) => ({ ...previous, [direction]: value }));
  }

  function addRulesFor(values: { find: string; wholeWord: boolean }[]) {
    if (values.length === 0) return;
    const { rules: next, added } = withRulesFor(rules, values);
    const ids = new Map(added.map((rule) => [rule.id, rules.find((old) => old.id === rule.id)]));
    setRules(next);
    setNotice({
      message: added.length === 1 ? n.ruleAdded(added[0].find, added[0].replace) : n.rulesAdded(added.length),
      undo: () =>
        setRules((previous) =>
          previous.flatMap((rule) => (ids.has(rule.id) ? (ids.get(rule.id) ?? []) : rule)),
        ),
    });
  }

  function handleAddSuggestions(chosen: Suggestion[]) {
    addRulesFor(chosen.map(({ kind, value }) => ({ find: value, wholeWord: kind === "name" })));
  }

  function handleIgnoreSuggestions() {
    setIgnored((previous) => new Set([...previous, ...suggestions.map(({ value }) => value)]));
  }

  function handleExample() {
    const w = messages[locale].work;
    const { rules: next } = withRulesFor(NO_RULES, w.exampleRules.map((find) => ({ find, wholeWord: false })));
    setRules(next);
    setInputs((previous) => ({ ...previous, anonymize: w.exampleText }));
    const first = anonymize(w.exampleText, next);
    setApplied((previous) => ({ ...previous, anonymize: { result: first, input: w.exampleText, rules: next } }));
    keepForms(next, dominantForms(first.sourcePieces));
    showResult("output-panel");
  }

  function handleRemoveRule(id: string) {
    const index = rules.findIndex((rule) => rule.id === id);
    if (index === -1) return;
    const removed = rules[index];
    if (hasContent([removed])) {
      setNotice({
        message: n.ruleDeleted,
        undo: () => setRules((previous) => [...previous.slice(0, index), removed, ...previous.slice(index)]),
      });
    }
    setRules(rules.filter((rule) => rule.id !== id));
  }

  function handleExportTemplates() {
    if (!window.confirm(t.confirmExport)) return;
    saveFile(new Blob([exportTemplates(templates)], { type: "application/json" }), "innomi-templates.json");
  }

  async function handleImportTemplates(file: File) {
    const imported = importTemplates(templates, await file.text().catch(() => ""));
    if (!imported) {
      setNotice({ message: n.importFailed });
      return;
    }
    const ids = new Set(imported.map((template) => template.id));
    setTemplates((previous) => [...previous, ...imported]);
    setNotice({
      message: n.imported(imported.length),
      undo: () => setTemplates((previous) => previous.filter((template) => !ids.has(template.id))),
    });
  }

  const sortedTemplates = useMemo(
    () => [...templates].sort((a, b) => a.name.localeCompare(b.name, "en")),
    [templates],
  );

  function handleSelectTemplate(id: string) {
    const template = templates.find((candidate) => candidate.id === id);
    if (!template) {
      setSelectedTemplateId("");
      return;
    }
    // Copy the rules out of the stored template so edits stay local until saved.
    const copy = template.rules.length ? template.rules.map((rule) => ({ ...rule })) : [emptyRule()];
    replaceRules(copy, n.templateLoaded(template.name), id, template.name);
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
    replaceRules([emptyRule()], n.rulesCleared);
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
            <p className="text-sm text-muted max-lg:hidden">{t.tagline}</p>
            <p className={`${LABEL} ml-auto`}>
              <span className="lg:hidden">{t.claimShort}</span>
              <span className="max-lg:hidden">{t.claim}</span>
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
              onExportTemplates={handleExportTemplates}
              onImportTemplates={(file) => void handleImportTemplates(file)}
              onTemplateNameChange={setTemplateName}
              onRuleChange={handleRuleChange}
              onAddRule={handleAddRule}
              onRemoveRule={handleRemoveRule}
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
                  unknown={unknown}
                  suggestions={suggestions}
                  firstVisit={direction === "anonymize" && !input && !hasContent(rules)}
                  onInputChange={(value) =>
                    setInputs((previous) => ({ ...previous, [direction]: value }))
                  }
                  onClear={() => replaceInput("", n.textCleared)}
                  onPaste={(value) => replaceInput(value, n.textReplaced)}
                  onMakeRule={(selection) => addRulesFor([{ find: selection, wholeWord: false }])}
                  onAddSuggestions={handleAddSuggestions}
                  onIgnoreSuggestions={handleIgnoreSuggestions}
                  onExample={handleExample}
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
                  unknown={docUnknown}
                  suggestions={suggestions}
                  onAddSuggestions={handleAddSuggestions}
                  onIgnoreSuggestions={handleIgnoreSuggestions}
                  onOptionsChange={doc.setOptions}
                  onOpen={(file) => void doc.open(file)}
                  onClose={doc.close}
                  onApply={() => void handleApplyDocument()}
                />
              )}
            </main>
          </div>

          <Notice notice={notice} onClose={() => setNotice(null)} />
          <Footer />
        </div>
      </div>
    </LocaleProvider>
  );
}
