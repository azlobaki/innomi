// Shared class lists. Components never pick colours or fonts directly — only
// the tokens defined in globals.css.

/** Small caption above a value or a section. */
export const LABEL =
  "text-xs font-medium text-muted";

const BUTTON_BASE =
  "border px-2.5 py-1 text-xs font-medium pointer-coarse:min-h-11 pointer-coarse:px-3 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink disabled:cursor-not-allowed disabled:opacity-35";

export const BUTTON = `${BUTTON_BASE} border-control bg-field text-ink enabled:hover:border-ink enabled:hover:bg-ink enabled:hover:text-paper`;

export const BUTTON_PRIMARY = `${BUTTON_BASE} border-ink bg-ink text-paper enabled:hover:bg-paper enabled:hover:text-ink`;

/** A destructive action that only shows its colour when hovered. */
export const BUTTON_DANGER = `${BUTTON_BASE} border-control bg-field text-muted enabled:hover:border-cut enabled:hover:bg-cut enabled:hover:text-paper`;

export const FIELD =
  "min-w-0 flex-1 border border-control bg-field px-2 py-1 text-sm text-ink placeholder:text-faint focus:border-ink focus:outline-2 focus:-outline-offset-2 focus:outline-ink pointer-coarse:min-h-11 pointer-coarse:text-base";

/** One panel of text: a fixed height on narrow screens, the rest of the window on wide ones. */
export const PANEL = "flex h-[60dvh] min-h-0 min-w-0 scroll-mt-28 flex-col bg-field lg:h-auto";

export const PANEL_HEADER =
  "flex min-h-10 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-hairline bg-paper px-3 py-1.5";

/** The keyboard shortcut on the main button; there is no such key on a phone. */
export const SHORTCUT = "ml-2 font-mono text-[11px] font-normal opacity-70 max-lg:hidden";

/** The top bar, shared by every page. */
export const HEADER =
  "flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-rule bg-paper px-4 py-2 lg:py-2.5";

export const WORDMARK = "text-base font-semibold tracking-tight text-ink";
