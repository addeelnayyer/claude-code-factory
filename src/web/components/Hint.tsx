import type { ReactElement, ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";

/**
 * Shows `text` in a tooltip on hovering or focusing its one child, which is made focusable; with no text, the child alone.
 * Radix tooltips don't fire on disabled controls, so a disabled child is wrapped in a focusable span that takes the hover
 * and focus instead.
 */
export function Hint({ text, children }: { text: string | null | undefined; children: ReactElement }) {
  if (!text) return children;
  const disabled = (children.props as { disabled?: boolean }).disabled;
  return (
    <Tooltip>
      <TooltipTrigger asChild tabIndex={0}>
        {disabled ? <span className="inline-flex rounded-(--corner-control) [&>:disabled]:pointer-events-none">{children}</span> : children}
      </TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  );
}

/** The design system's action with a reason beside it, kept importable from here; ds/ActionWithReason.tsx is where it lives. */
export { ActionWithReason, Reason } from "./ds/ActionWithReason.tsx";

/** Its children, opening `href` in a new tab, which `hint` describes, when there's one. */
export function ExternalLink({ href, hint, children }: { href: string | null; hint: string; children: ReactNode }) {
  if (!href) return <>{children}</>;
  return (
    <Hint text={hint}>
      <a href={href} target="_blank" rel="noreferrer" className="hover:underline">
        {children}
      </a>
    </Hint>
  );
}
