"use client";

import { useEffect, useRef, useState } from "react";
import { useT } from "@/i18n/LocaleContext";
import Highlight, { MAX_PIECES, TEXT_LAYER_CLASS } from "./Highlight";
import type { Direction } from "./ModeBar";
import Suggestions from "./Suggestions";
import { BUTTON, BUTTON_PRIMARY, LABEL, PANEL, PANEL_HEADER, SHORTCUT } from "./ui";
import type { Piece } from "@/lib/anonymize";
import type { Suggestion } from "@/lib/suggest";
import type { Rule } from "@/lib/types";

type Props = {
  direction: Direction;
  input: string;
  output: string;
  /** Null while the displayed result no longer matches the text on screen. */
  sourcePieces: Piece[] | null;
  outputPieces: Piece[];
  rulesById: Record<string, Rule>;
  total: number;
  live: boolean;
  stale: boolean;
  /** Markers left after a restore, that no rule knows. */
  unknown: string[];
  suggestions: Suggestion[];
  /** Offers the example: nothing has been typed yet. */
  firstVisit: boolean;
  onInputChange: (value: string) => void;
  onClear: () => void;
  onPaste: (value: string) => void;
  onMakeRule: (selection: string) => void;
  onAddSuggestions: (suggestions: Suggestion[]) => void;
  onIgnoreSuggestions: () => void;
  onExample: () => void;
  onLiveChange: (live: boolean) => void;
  onApply: () => void;
};

/** Past this, a selection is a passage, not a value to hide. */
const MAX_SELECTION = 200;

export default function WorkArea({
  direction,
  input,
  output,
  sourcePieces,
  outputPieces,
  rulesById,
  total,
  live,
  stale,
  unknown,
  suggestions,
  firstVisit,
  onInputChange,
  onClear,
  onPaste,
  onMakeRule,
  onAddSuggestions,
  onIgnoreSuggestions,
  onExample,
  onLiveChange,
  onApply,
}: Props) {
  const t = useT().work;
  const [copied, setCopied] = useState(false);
  const [selection, setSelection] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const outputRef = useRef<HTMLDivElement>(null);

  const sourceHighlights =
    sourcePieces && sourcePieces.length <= MAX_PIECES ? sourcePieces : null;
  const outputHighlights =
    outputPieces.length <= MAX_PIECES ? outputPieces : null;
  const highlightingOff =
    (sourcePieces?.length ?? 0) > MAX_PIECES || outputPieces.length > MAX_PIECES;

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  // Listened to directly: React's onSelect misses the handles dragged on a phone.
  useEffect(() => {
    const textarea = inputRef.current;
    if (!textarea) return;
    const read = () => {
      const { selectionStart, selectionEnd, value } = textarea;
      const chosen = selectionEnd - selectionStart > MAX_SELECTION ? "" : value.slice(selectionStart, selectionEnd);
      setSelection(chosen.replace(/\s+/g, " ").trim());
    };
    const events = ["select", "keyup", "pointerup", "input"] as const;
    for (const name of events) textarea.addEventListener(name, read);
    document.addEventListener("selectionchange", read);
    return () => {
      for (const name of events) textarea.removeEventListener(name, read);
      document.removeEventListener("selectionchange", read);
    };
  }, []);

  // The backdrop only scrolls when told to, so realign it whenever the
  // highlights are redrawn under a textarea that is already scrolled.
  useEffect(() => {
    const backdrop = backdropRef.current;
    const textarea = inputRef.current;
    if (backdrop && textarea) backdrop.scrollTop = textarea.scrollTop;
  }, [sourceHighlights, input]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(output);
      setCopied(true);
    } catch {
      // Clipboard API needs a secure context; select the result instead so the
      // user only has to hit Ctrl+C.
      const node = outputRef.current;
      if (!node) return;
      const range = document.createRange();
      range.selectNodeContents(node);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  }

  async function handlePaste() {
    try {
      onPaste(await navigator.clipboard.readText());
    } catch {
      // Firefox and Safari refuse programmatic reads: hand over the caret.
      inputRef.current?.focus();
    }
  }

  const restoring = direction === "restore";
  let status = "";
  if (live) status = t.statusLive;
  else if (stale) status = t.statusStale;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Sticks to the top of the window on narrow screens, where the page scrolls. */}
      <div
        id="actions"
        className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-rule bg-paper px-4 py-2 lg:static"
      >
        <button
          id="apply"
          type="button"
          onClick={onApply}
          disabled={live}
          title={live ? t.applyLive : t.applyHint}
          className={`${BUTTON_PRIMARY} px-5 py-1.5 text-sm`}
        >
          {t.apply}{" "}
          <kbd className={SHORTCUT}>Ctrl+↵</kbd>
        </button>
        <button
          id="live"
          type="button"
          role="switch"
          aria-checked={live}
          onClick={() => onLiveChange(!live)}
          className={`${BUTTON} py-1.5 aria-checked:border-ink aria-checked:bg-ink aria-checked:text-paper`}
        >
          {t.live(live)}
        </button>
        <p className="min-w-0 text-xs text-muted" aria-live="polite">
          {status}
        </p>
        <p className="ml-auto font-mono text-xs tabular-nums text-muted">
          {restoring ? t.restorations(total) : t.replacements(total)}
        </p>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] gap-px bg-hairline lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
        <section
          // On a phone, an empty text leaves room for the first steps below it.
          className={`${PANEL} ${firstVisit ? "max-lg:h-[22dvh]!" : ""} has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:-outline-offset-2 has-[textarea:focus-visible]:outline-ink`}
          aria-labelledby="original-label"
        >
          <div className={PANEL_HEADER}>
            <h2 id="original-label" className={LABEL}>
              {restoring ? t.restoreInput : t.original}
            </h2>
            <div className="flex flex-wrap items-center gap-1">
              <span className="mr-1 font-mono text-[11px] tabular-nums text-faint">
                {t.chars(input.length)}
              </span>
              {!restoring && (
                <button
                  id="make-rule"
                  type="button"
                  // Keeps the selection, which a click elsewhere would drop on some browsers.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    onMakeRule(selection);
                    setSelection("");
                  }}
                  disabled={!selection}
                  title={t.makeRuleHint}
                  className={BUTTON}
                >
                  {t.makeRule}
                </button>
              )}
              <button type="button" onClick={handlePaste} className={BUTTON}>
                {t.paste}
              </button>
              <button
                type="button"
                onClick={onClear}
                disabled={!input}
                className={BUTTON}
              >
                {t.clear}
              </button>
            </div>
          </div>
          <div className="relative min-h-0 flex-1">
            <div
              ref={backdropRef}
              aria-hidden
              data-testid="backdrop"
              className={`${TEXT_LAYER_CLASS} scrollbar-ghost pointer-events-none absolute inset-0 text-transparent`}
            >
              {sourceHighlights && (
                <Highlight
                  pieces={sourceHighlights}
                  variant="source"
                  rulesById={rulesById}
                />
              )}
              {/* A textarea keeps a line after a trailing newline; a wrapped div
                  does not. Match it so the two layers scroll in step. */}
              {input.endsWith("\n") ? "\n" : null}
            </div>
            <textarea
              ref={inputRef}
              id="input"
              aria-labelledby="original-label"
              className={`${TEXT_LAYER_CLASS} relative block h-full w-full resize-none bg-transparent text-ink placeholder:text-faint focus:outline-none`}
              spellCheck={false}
              placeholder={restoring ? t.restoreInputPlaceholder : t.inputPlaceholder}
              value={input}
              onChange={(event) => onInputChange(event.target.value)}
              onScroll={(event) => {
                const backdrop = backdropRef.current;
                if (!backdrop) return;
                backdrop.scrollTop = event.currentTarget.scrollTop;
              }}
            />
          </div>
        </section>

        <section id="output-panel" className={PANEL} aria-labelledby="output-label">
          <div className={PANEL_HEADER}>
            <h2 id="output-label" className={LABEL}>
              {restoring ? t.restored : t.anonymized}
              {highlightingOff && (
                <span className="ml-2 font-normal text-faint">
                  {t.highlightingOff}
                </span>
              )}
            </h2>
            <button
              type="button"
              onClick={handleCopy}
              disabled={!output || stale}
              title={output && stale ? t.staleCopy : undefined}
              className={`${BUTTON} ${copied ? "border-ink bg-ink text-paper" : ""}`}
            >
              {copied ? t.copied : t.copy}
            </button>
          </div>
          {unknown.length > 0 && (
            <p className="border-b border-hairline px-3 py-2 text-xs text-cut" data-testid="unknown-markers">
              {t.unknownMarkers(unknown.length)}
              <span className="font-mono">{unknown.slice(0, 12).join(" ")}</span>
              {unknown.length > 12 && " …"}
            </p>
          )}
          <Suggestions suggestions={suggestions} onAdd={onAddSuggestions} onIgnore={onIgnoreSuggestions} />
          <div
            ref={outputRef}
            data-testid="output"
            className={`${TEXT_LAYER_CLASS} min-h-0 flex-1 text-ink`}
          >
            {outputPieces.length === 0 && firstVisit ? (
              <div className="font-sans" data-testid="first-steps">
                <ol className="max-w-prose list-decimal space-y-2 pl-5 text-sm text-muted">
                  {t.steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
                <button id="example" type="button" onClick={onExample} className={`${BUTTON} mt-4`}>
                  {t.example}
                </button>
              </div>
            ) : outputPieces.length === 0 ? (
              <span className="text-faint">
                {restoring ? t.restoredPlaceholder : t.outputPlaceholder}
              </span>
            ) : outputHighlights ? (
              <Highlight
                pieces={outputHighlights}
                variant="output"
                rulesById={rulesById}
              />
            ) : (
              output
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
