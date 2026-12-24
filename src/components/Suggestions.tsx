"use client";

import { useT } from "@/i18n/LocaleContext";
import type { Suggestion } from "@/lib/suggest";
import { BUTTON, LABEL } from "./ui";

/** What the rules may have missed. Nothing is replaced until the user says so. */
export default function Suggestions({
  suggestions,
  onAdd,
  onIgnore,
}: {
  suggestions: Suggestion[];
  onAdd: (suggestions: Suggestion[]) => void;
  onIgnore: () => void;
}) {
  const t = useT().suggestions;
  if (suggestions.length === 0) return null;
  return (
    <section
      aria-labelledby="suggestions-label"
      data-testid="suggestions"
      className="border-b border-hairline bg-panel px-3 py-2"
    >
      <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
        <h3 id="suggestions-label" className={`${LABEL} mr-auto text-ink`} title={t.hint}>
          {t.heading(suggestions.length)}
        </h3>
        {suggestions.length > 1 && (
          <button type="button" onClick={() => onAdd(suggestions)} className={BUTTON}>
            {t.addAll}
          </button>
        )}
        <button type="button" onClick={onIgnore} className={BUTTON}>
          {t.ignore}
        </button>
      </div>
      <ul className="mt-1.5 flex max-h-24 flex-wrap gap-1 overflow-y-auto pointer-coarse:max-h-40">
        {suggestions.map((suggestion) => (
          <li key={suggestion.value} className="max-w-full">
            <button
              type="button"
              onClick={() => onAdd([suggestion])}
              title={`${t.kinds[suggestion.kind]}. ${t.add(suggestion.value)}`}
              className={`${BUTTON} max-w-full truncate font-mono font-normal`}
            >
              <span aria-hidden>+ </span>
              <span className="sr-only">{t.kinds[suggestion.kind]}: </span>
              {suggestion.value}
              {suggestion.count > 1 && <span className="opacity-70"> ×{suggestion.count}</span>}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
