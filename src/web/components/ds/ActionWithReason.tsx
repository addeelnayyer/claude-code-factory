import type { ReactElement } from "react";
import { Hint } from "../Hint.tsx";

/** Why an action is disabled, as text beside it, so it can be read without hovering, as on a phone. */
export function Reason({ children }: { children: string }) {
  return <span className="max-w-64 text-(length:--type-label) leading-snug text-(--text-muted)">{children}</span>;
}

/**
 * An action that may be disabled for a reason. With one, the reason shows in its tooltip and as text beside it; without,
 * only its usual `hint`, if any, shows in its tooltip. The tooltip is Radix's, through `Hint`, which makes a disabled
 * action's wrapper focusable so the reason can still be reached from the keyboard.
 */
export function ActionWithReason({ reason, hint, children }: { reason: string | null; hint?: string; children: ReactElement }) {
  if (!reason) return <Hint text={hint}>{children}</Hint>;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-(--gap) gap-y-(--gap-tight)">
      <Hint text={reason}>{children}</Hint>
      <Reason>{reason}</Reason>
    </span>
  );
}
