import { AlertDialog as AlertDialogPrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

function AlertDialog(props: ComponentProps<typeof AlertDialogPrimitive.Root>) {
  return <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />;
}

/**
 * The panel, over a dimmed backdrop that scrolls when the panel is taller than the window; callers give its width. It
 * takes focus itself when it opens, as an AlertDialog without a Cancel button has nothing else to focus; one with a Cancel
 * passes its own `onOpenAutoFocus` (a no-op will do) and Radix focuses the Cancel.
 */
function AlertDialogContent({ className, ...props }: ComponentProps<typeof AlertDialogPrimitive.Content>) {
  return (
    <AlertDialogPrimitive.Portal>
      <AlertDialogPrimitive.Overlay
        data-slot="alert-dialog-overlay"
        className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-(--scrim) p-(--pad-panel) sm:p-(--pad-scrim)"
      >
        <AlertDialogPrimitive.Content
          data-slot="alert-dialog-content"
          // Radix hides everything else from screen readers but doesn't set this itself.
          aria-modal="true"
          onOpenAutoFocus={e => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus();
          }}
          className={cn(
            "animate-strip-in w-full max-w-2xl rounded-(--corner-panel) border border-(--border-subtle) bg-(--surface-overlay) text-(--text) shadow-2xl shadow-black/70 outline-none",
            className,
          )}
          {...props}
        />
      </AlertDialogPrimitive.Overlay>
    </AlertDialogPrimitive.Portal>
  );
}

function AlertDialogTitle(props: ComponentProps<typeof AlertDialogPrimitive.Title>) {
  return <AlertDialogPrimitive.Title data-slot="alert-dialog-title" {...props} />;
}

function AlertDialogDescription(props: ComponentProps<typeof AlertDialogPrimitive.Description>) {
  return <AlertDialogPrimitive.Description data-slot="alert-dialog-description" {...props} />;
}

/** The answer that goes ahead; closes the dialog. Give it one button with `asChild`. */
function AlertDialogAction(props: ComponentProps<typeof AlertDialogPrimitive.Action>) {
  return <AlertDialogPrimitive.Action data-slot="alert-dialog-action" {...props} />;
}

/** The answer that backs out; closes the dialog, as Escape does. Give it one button with `asChild`. */
function AlertDialogCancel(props: ComponentProps<typeof AlertDialogPrimitive.Cancel>) {
  return <AlertDialogPrimitive.Cancel data-slot="alert-dialog-cancel" {...props} />;
}

export { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle };
