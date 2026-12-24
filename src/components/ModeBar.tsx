"use client";

import { useT } from "@/i18n/LocaleContext";

export type View = "text" | "document";
export type Direction = "anonymize" | "restore";

const SEGMENT =
  "border px-3 py-1 text-xs font-medium pointer-coarse:min-h-11 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink";
const ON = "border-ink bg-ink text-paper";
const OFF = "border-control bg-field text-muted hover:border-ink hover:text-ink";

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; title?: string; id: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex">
      {options.map((option, index) => (
        <button
          key={option.value}
          id={option.id}
          type="button"
          aria-pressed={value === option.value}
          title={option.title}
          onClick={() => onChange(option.value)}
          className={`${SEGMENT} ${value === option.value ? ON : OFF} ${index > 0 ? "-ml-px" : ""}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export default function ModeBar({
  view,
  direction,
  onViewChange,
  onDirectionChange,
}: {
  view: View;
  direction: Direction;
  onViewChange: (view: View) => void;
  onDirectionChange: (direction: Direction) => void;
}) {
  const t = useT().modes;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-hairline bg-panel px-4 py-2">
      <Segmented
        label={t.view}
        value={view}
        onChange={onViewChange}
        options={[
          { value: "text", label: t.text, id: "view-text" },
          { value: "document", label: t.document, id: "view-document" },
        ]}
      />
      <Segmented
        label={t.direction}
        value={direction}
        onChange={onDirectionChange}
        options={[
          { value: "anonymize", label: t.anonymize, title: t.anonymizeHint, id: "direction-anonymize" },
          { value: "restore", label: t.restore, title: t.restoreHint, id: "direction-restore" },
        ]}
      />
    </div>
  );
}
