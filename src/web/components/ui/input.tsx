import type { ComponentProps } from "react";
import { focusRing } from "@/components/ds/focus.ts";
import { cn } from "@/lib/utils";

/** A text box's look, on the design system's roles: sunken, with the neutral focus ring. Selects and text areas share it. */
const inputVariants = () =>
  cn(
    "mt-(--gap) w-full rounded-(--corner-control) border border-(--border-subtle) bg-(--surface-sunken) px-(--pad-row) py-(--gap) text-(length:--type-body) text-(--text) placeholder:text-(--text-faint) focus:border-(--focus-ring) disabled:cursor-not-allowed disabled:opacity-(--action-disabled-opacity)",
    focusRing,
  );

function Input({ className, ...props }: ComponentProps<"input">) {
  return <input data-slot="input" className={cn(inputVariants(), className)} {...props} />;
}

export { Input, inputVariants };
