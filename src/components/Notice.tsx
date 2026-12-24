"use client";

import { useT } from "@/i18n/LocaleContext";

export type NoticeContent = { message: string; undo?: () => void };

const BUTTON =
  "border border-paper px-2.5 py-1 text-xs font-medium hover:bg-paper hover:text-ink pointer-coarse:min-h-11 pointer-coarse:px-3 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-paper";

/**
 * Says what just happened and offers to undo it. It stays until it is closed or
 * replaced: a message that leaves on its own is a message some never read.
 */
export default function Notice({ notice, onClose }: { notice: NoticeContent | null; onClose: () => void }) {
  const t = useT().notice;
  return (
    <div role="status" className="sticky bottom-0 z-20 lg:static">
      {notice && (
        <div className="flex items-center gap-2 bg-ink px-4 py-2 text-paper">
          <p id="notice" className="mr-auto min-w-0 text-sm [overflow-wrap:anywhere]">
            {notice.message}
          </p>
          {notice.undo && (
            <button
              id="undo"
              type="button"
              onClick={() => {
                notice.undo?.();
                onClose();
              }}
              className={BUTTON}
            >
              {t.undo}
            </button>
          )}
          <button type="button" onClick={onClose} aria-label={t.dismiss} title={t.dismiss} className={BUTTON}>
            ×
          </button>
        </div>
      )}
    </div>
  );
}
