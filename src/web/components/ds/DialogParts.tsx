// The pieces the global dialogs share (Question, Arrivals, Copy, Raise Bug): a header, a body, a footer, their form
// controls and an error. They sit inside `Dialog` or `AlertDialog` from `ui/`, which give the panel, scrim and focus.
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { CHECK } from "./classes.ts";

/** A dialog's header: its title (a `DialogTitle` or `AlertDialogTitle` with `DIALOG_TITLE`), then any line under it. */
export function DialogHeader({ children, className }: { children: ReactNode; className?: string }) {
  return <header className={cn("border-b border-(--border-subtle) py-(--pad-panel) pr-(--pad-dialog-close) pl-(--pad-dialog)", className)}>{children}</header>;
}

/** A dialog's title: plain sans heading type, as every panel title is (ADR 0011). */
export const DIALOG_TITLE = "text-(length:--type-heading) leading-7 font-semibold text-(--text)";

/** The dialog's fields, one under another. */
export const DIALOG_BODY = "space-y-(--gap-loose) p-(--pad-dialog)";

/** A dialog's actions, on the right, with any hint on the left. */
export function DialogFooter({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <footer className={cn("flex items-center justify-end gap-(--gap) rounded-b-(--corner-panel) border-t border-(--border-subtle) bg-(--surface-raised) px-(--pad-dialog) py-(--pad-row)", className)}>
      {children}
    </footer>
  );
}

/** The look a text box, select or text area takes in a dialog: sunken, with the neutral focus colour. */
const CONTROL_LOOK =
  "mt-(--gap) rounded-(--corner-control) border-(--border-subtle) bg-(--surface-sunken) px-(--pad-row) text-(length:--type-body) text-(--text) placeholder:text-(--text-faint) focus:border-(--focus-ring) disabled:opacity-(--action-disabled-opacity)";
/** A one-line text box, native select or Radix select trigger. */
export const CONTROL = `${CONTROL_LOOK} h-(--row-height) py-0 data-[placeholder]:text-(--text-faint) [&_svg]:text-(--text-muted)`;
/** A multi-line text box. */
export const TEXT_AREA = `${CONTROL_LOOK} py-(--gap) leading-5`;
/** A Radix select's open list, and each of its options. */
export const MENU = "rounded-(--corner-control) border-(--border-subtle) bg-(--surface-overlay) text-(--text)";
export const MENU_ITEM =
  "h-(--row-height) rounded-(--corner-tag) py-0 pl-(--pad-row) text-(length:--type-body) data-[highlighted]:bg-(--selection-fill) data-[highlighted]:text-(--text)";
/** A native checkbox or radio (`ds/classes.ts`). */
export { CHECK };
/** Small print under a dialog's fields: what the action will do. */
export const NOTE = "text-(length:--type-label) leading-4 text-(--text-muted)";
