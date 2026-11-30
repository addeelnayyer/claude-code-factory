import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * What went wrong, in words: an action that failed or a screen that couldn't load. It reads the error roles, never a
 * status or severity colour, since an error isn't a status (docs/design/README.md).
 */
export function ErrorBox({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p
      className={cn(
        "rounded-(--corner-control) border-l-2 border-(--error-text) bg-(--error-surface) px-(--pad-row) py-(--gap) text-(length:--type-dense) text-(--error-text)",
        className,
      )}
    >
      {children}
    </p>
  );
}
