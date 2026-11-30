import { XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { focusRing } from "@/components/ds/focus.ts";
import { cn } from "@/lib/utils";

function Dialog(props: ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

/** A modal over a dimmed board; callers give its width. It traps focus, and its X, Escape or a click outside closes it. */
function DialogContent({ className, children, ...props }: ComponentProps<typeof DialogPrimitive.Content>) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay
        data-slot="dialog-overlay"
        className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-(--scrim) p-(--pad-panel) sm:p-(--pad-scrim)"
      >
        <DialogPrimitive.Content
          data-slot="dialog-content"
          className={cn(
            "animate-strip-in relative flex w-full flex-col rounded-(--corner-panel) border border-(--border-subtle) bg-(--surface-overlay) text-(--text) shadow-2xl shadow-black/70 outline-none",
            className,
          )}
          {...props}
        >
          {children}
          <DialogPrimitive.Close
            aria-label="Close"
            className={cn("absolute top-(--pad-panel) right-(--pad-panel) rounded-(--corner-control) text-(--text-muted) hover:text-(--text)", focusRing)}
          >
            <XIcon className="size-5" />
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPrimitive.Overlay>
    </DialogPrimitive.Portal>
  );
}

function DialogTitle(props: ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title data-slot="dialog-title" {...props} />;
}

export { Dialog, DialogContent, DialogTitle };
