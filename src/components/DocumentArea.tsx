"use client";

import { useEffect, useRef, useState } from "react";
import { useT } from "@/i18n/LocaleContext";
import { OPTIONS_BY_KIND, download, type LoadedFile, type ProcessedDocument } from "@/hooks/useDocument";
import type { CleanOptions, Finding, FindingId } from "@/lib/documents";
import { ACCEPT } from "@/lib/documents/formats";
import type { DocumentFailure } from "@/lib/documents/protocol";
import type { Suggestion } from "@/lib/suggest";
import type { Direction } from "./ModeBar";
import { TEXT_LAYER_CLASS } from "./Highlight";
import Suggestions from "./Suggestions";
import { BUTTON, BUTTON_PRIMARY, LABEL, PANEL, PANEL_HEADER, SHORTCUT } from "./ui";

type Props = {
  direction: Direction;
  file: LoadedFile | null;
  error: DocumentFailure | null;
  busy: boolean;
  options: CleanOptions;
  processed: ProcessedDocument | null;
  stale: boolean;
  /** Markers left after a restore, that no rule knows. */
  unknown: string[];
  suggestions: Suggestion[];
  onAddSuggestions: (suggestions: Suggestion[]) => void;
  onIgnoreSuggestions: () => void;
  onOptionsChange: (options: CleanOptions) => void;
  onOpen: (file: File) => void;
  onClose: () => void;
  onApply: () => void;
};

/** What each cleaning option takes away, so the report sits next to the choice. */
const REMOVES: Record<keyof CleanOptions, FindingId[]> = {
  removeMetadata: ["metadata", "thumbnail"],
  acceptRevisions: ["revisions"],
  removeHiddenText: ["hiddenText"],
  removeComments: ["comments"],
  removeImages: ["images"],
  removeEmbedded: ["embedded"],
  flattenFormulas: ["formulas"],
};

const MAX_DETAILS = 12;

export default function DocumentArea({
  direction,
  file,
  error,
  busy,
  options,
  processed,
  stale,
  unknown,
  suggestions,
  onAddSuggestions,
  onIgnoreSuggestions,
  onOptionsChange,
  onOpen,
  onClose,
  onApply,
}: Props) {
  const t = useT();
  const d = t.docs;
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState(false);
  const restoring = direction === "restore";
  const result = processed?.result ?? null;

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  function pick(files: FileList | null) {
    const picked = files?.[0];
    if (picked) onOpen(picked);
  }

  async function handleCopy() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.preview);
      setCopied(true);
    } catch {
      // No clipboard access: the preview stays selectable by hand.
    }
  }

  function findingLabel(finding: Finding): string {
    return d.findings[finding.id](finding.count);
  }

  function describe(finding: Finding) {
    return (
      <div key={finding.id}>
        <p className="text-ink">{findingLabel(finding)}</p>
        {finding.details && finding.details.length > 0 && (
          <ul className="mt-0.5 space-y-0.5 font-mono text-xs text-muted">
            {finding.details.slice(0, MAX_DETAILS).map(([key, value], index) => (
              <li key={index} className="[overflow-wrap:anywhere]">
                {d.details[key] ?? key}
                {t.page.colon}
                {value}
              </li>
            ))}
            {finding.details.length > MAX_DETAILS && <li>…</li>}
          </ul>
        )}
      </div>
    );
  }

  const available = file && !restoring ? OPTIONS_BY_KIND[file.kind] : [];
  const offered = new Set(available.flatMap((key) => REMOVES[key]));
  // What no option takes away: worth knowing before the file goes anywhere.
  const others = file ? file.findings.filter((finding) => !offered.has(finding.id)) : [];

  let status = "";
  if (busy) status = d.busy;
  else if (error) status = d.errors[error];
  else if (stale && file) status = d.stale;

  const choose = (
    <button type="button" onClick={() => inputRef.current?.click()} className={BUTTON}>
      {file ? d.other : d.choose}
    </button>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        id="doc-actions"
        className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-rule bg-paper px-4 py-2 lg:static"
      >
        <button
          id="doc-apply"
          type="button"
          onClick={onApply}
          disabled={!file || busy}
          title={t.work.applyHint}
          className={`${BUTTON_PRIMARY} px-5 py-1.5 text-sm`}
        >
          {d.apply}{" "}
          <kbd className={SHORTCUT}>Ctrl+↵</kbd>
        </button>
        <p
          className={`min-w-0 text-xs ${error ? "text-cut" : "text-muted"}`}
          aria-live="polite"
          data-testid="doc-status"
        >
          {status}
        </p>
        <p className="ml-auto font-mono text-xs tabular-nums text-muted">
          {result
            ? restoring
              ? t.work.restorations(result.total)
              : t.work.replacements(result.total)
            : ""}
        </p>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] gap-px bg-hairline lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
        <section
          className={`${PANEL} ${dragging ? "outline-2 -outline-offset-4 outline-dashed outline-ink" : ""}`}
          aria-labelledby="doc-file-label"
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setDragging(false);
            pick(event.dataTransfer.files);
          }}
        >
          <div className={PANEL_HEADER}>
            <h2 id="doc-file-label" className={LABEL}>
              {d.file}
            </h2>
            {file && (
              <div className="flex items-center gap-1">
                {choose}
                <button type="button" onClick={onClose} className={BUTTON}>
                  {d.close}
                </button>
              </div>
            )}
          </div>
          <input
            ref={inputRef}
            id="doc-input"
            type="file"
            accept={ACCEPT}
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(event) => {
              pick(event.target.files);
              // Picking the same file again must fire a change too.
              event.target.value = "";
            }}
          />
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {!file ? (
              <div className="flex h-full min-h-48 flex-col items-center justify-center gap-3 border border-dashed border-hairline p-6 text-center">
                <p className="text-sm text-ink">{d.drop}</p>
                <p className="text-xs text-faint">{d.or}</p>
                {choose}
                <p className="max-w-sm text-xs text-muted">{d.accepted}</p>
                <p className="max-w-sm text-xs text-faint">{d.local}</p>
              </div>
            ) : (
              <div className="space-y-5">
                <div>
                  <p className="font-mono text-sm text-ink [overflow-wrap:anywhere]" data-testid="doc-name">
                    {file.name}
                  </p>
                  <p className="mt-0.5 text-xs text-muted">
                    {d.kinds[file.kind]} · {d.size(file.size)}
                  </p>
                </div>

                {restoring && <p className="text-xs text-muted">{d.restoreNote}</p>}

                {(file.kind === "docx" || file.kind === "xlsx") && (
                  <div data-testid="doc-findings" className="space-y-5 text-sm">
                    {available.length > 0 && (
                      <fieldset>
                        <legend className={LABEL}>{d.cleaning}</legend>
                        <ul className="mt-2 space-y-2.5">
                          {available.map((key) => {
                            const found = file.findings.filter((finding) => REMOVES[key].includes(finding.id));
                            return (
                              <li key={key}>
                                <label className="flex cursor-pointer items-start gap-2 text-ink pointer-coarse:min-h-11 pointer-coarse:items-center">
                                  <input
                                    type="checkbox"
                                    data-option={key}
                                    checked={options[key]}
                                    onChange={(event) => onOptionsChange({ ...options, [key]: event.target.checked })}
                                    className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--in-ink)] pointer-coarse:mt-0 pointer-coarse:h-5 pointer-coarse:w-5"
                                  />
                                  <span>{d.options[key]}</span>
                                </label>
                                <div className="ml-6 mt-0.5 space-y-1 text-xs [&_p]:text-muted">
                                  {found.length > 0 ? found.map(describe) : <p>{d.nothing}</p>}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      </fieldset>
                    )}
                    {(others.length > 0 || restoring) && (
                      <section aria-labelledby="doc-found-label">
                        <h3 id="doc-found-label" className={LABEL}>
                          {restoring ? d.found : d.also}
                        </h3>
                        <div className="mt-2 space-y-2">
                          {others.length > 0 ? others.map(describe) : <p className="text-xs text-muted">{d.nothingFound}</p>}
                        </div>
                      </section>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        <section id="doc-result-panel" className={PANEL} aria-labelledby="doc-result-label">
          <div className={PANEL_HEADER}>
            <h2 id="doc-result-label" className={LABEL}>
              {d.result}
            </h2>
            <div className="flex items-center gap-1">
              <button type="button" onClick={handleCopy} disabled={!result || stale} title={result && stale ? d.staleDownload : undefined} className={`${BUTTON} ${copied ? "border-ink bg-ink text-paper" : ""}`}>
                {copied ? d.copied : d.copyText}
              </button>
              <button
                id="doc-download"
                type="button"
                onClick={() => result && download(result)}
                disabled={!result || stale}
                title={result && stale ? d.staleDownload : undefined}
                className={BUTTON_PRIMARY}
              >
                {d.download}
              </button>
            </div>
          </div>
          {result ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="border-b border-hairline px-3 py-2 text-xs text-muted">
                <p className="font-mono text-ink [overflow-wrap:anywhere]" data-testid="doc-output-name">
                  {result.fileName}
                </p>
                <p>
                  {d.kinds[processed!.file.kind]} · {d.size(result.bytes.length)}
                </p>
                {result.warnings.length > 0 && (
                  <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto text-cut" data-testid="doc-warnings">
                    {result.warnings.map((warning) => (
                      <li key={warning.id}>
                        {findingLabel(warning)}
                        {warning.details && (
                          <ul className="font-mono [overflow-wrap:anywhere]">
                            {warning.details.slice(0, MAX_DETAILS).map(([first, second], index) => (
                              <li key={index}>
                                {warning.id === "leftover" ? `${t.highlight.quote(first)} — ${second}` : t.highlight.quote(second)}
                              </li>
                            ))}
                            {warning.details.length > MAX_DETAILS && <li>…</li>}
                          </ul>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {unknown.length > 0 && (
                  <p className="mt-1 text-cut">
                    {t.work.unknownMarkers(unknown.length)}
                    <span className="font-mono">{unknown.slice(0, MAX_DETAILS).join(" ")}</span>
                  </p>
                )}
              </div>
              <Suggestions suggestions={suggestions} onAdd={onAddSuggestions} onIgnore={onIgnoreSuggestions} />
              <p className={`${LABEL} px-3 pt-2`}>
                {d.preview}
                {result.previewTruncated && (
                  <span className="ml-2 font-normal text-faint">{d.previewTruncated}</span>
                )}
              </p>
              <div data-testid="doc-preview" className={`${TEXT_LAYER_CLASS} min-h-0 flex-1 text-ink`}>
                {result.preview}
              </div>
            </div>
          ) : (
            <p className="p-3 font-mono text-sm text-faint">{file ? d.resultPlaceholder : d.noFile}</p>
          )}
        </section>
      </div>
    </div>
  );
}
