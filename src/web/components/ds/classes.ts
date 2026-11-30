// Class lists more than one screen draws with, for elements too plain to be a component of their own.
import { cn } from "@/lib/utils";
import { focusRing } from "./focus.ts";

/** Monospace text at the mono size: paths, commits, commands and diffs. */
export const CODE = "font-(family-name:--typeface-code) text-(length:--type-mono)";

/** A plain console panel, as a screen's form or list sits in (never a strip, ADR 0011). */
export const PANEL = "rounded-(--corner-panel) border border-(--border-subtle) bg-(--surface-raised)";

/** A native checkbox or radio: the neutral primary colour, never amber, with the neutral focus ring. */
export const CHECK = cn("size-4 shrink-0 accent-(--action-primary)", focusRing);
