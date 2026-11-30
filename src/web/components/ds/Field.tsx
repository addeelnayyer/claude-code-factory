import type { ComponentProps } from "react";
import { Input } from "@/components/ui/input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import { cn } from "@/lib/utils";
import { focusRing } from "./focus.ts";

/*
 * A form's controls (docs/design/README.md, "Fields"): the `ui/` Input, Textarea and Select drawn from the semantic roles.
 * They sit in a `Field` from form.tsx, which labels them; a one-line control is a 32px row, and focus is the neutral ring.
 */

const LOOK =
  "mt-(--gap) rounded-(--corner-control) border-(--border-subtle) bg-(--surface-sunken) px-(--pad-row) text-(length:--type-body) text-(--text) placeholder:text-(--text-faint) focus:border-(--focus-ring) disabled:opacity-(--action-disabled-opacity)";
/** A one-line text box, number box or select. */
const ONE_LINE = cn(LOOK, "h-(--row-height) py-0", focusRing);

/** A one-line text, number or date box. */
export function TextInput({ className, ...props }: ComponentProps<typeof Input>) {
  return <Input data-slot="ds-text-input" className={cn(ONE_LINE, className)} {...props} />;
}

/** A multi-line text box. */
export function TextArea({ className, ...props }: ComponentProps<typeof Textarea>) {
  return <Textarea data-slot="ds-text-area" className={cn(LOOK, "py-(--gap) leading-5", focusRing, className)} {...props} />;
}

/** A select's button: the chosen option, or its placeholder in faint text. */
export function ChoiceTrigger({ className, ...props }: ComponentProps<typeof SelectTrigger>) {
  return (
    <SelectTrigger
      data-slot="ds-choice-trigger"
      className={cn(ONE_LINE, "data-[placeholder]:text-(--text-faint) data-[state=open]:border-(--focus-ring) [&_svg]:text-(--text-muted)", className)}
      {...props}
    />
  );
}

/** A select's list of options, as wide as its button. */
export function ChoiceContent({ className, ...props }: ComponentProps<typeof SelectContent>) {
  return (
    <SelectContent
      className={cn("rounded-(--corner-control) border-(--border-subtle) bg-(--surface-overlay) text-(--text)", className)}
      {...props}
    />
  );
}

/** One option: a 32px row, highlighted with the neutral selection. */
export function ChoiceItem({ className, ...props }: ComponentProps<typeof SelectItem>) {
  return (
    <SelectItem
      className={cn(
        "h-(--row-height) rounded-(--corner-tag) py-0 pl-(--pad-row) text-(length:--type-body) data-[highlighted]:bg-(--selection-fill) data-[highlighted]:text-(--text)",
        className,
      )}
      {...props}
    />
  );
}

export { Select as Choice, SelectValue as ChoiceValue };
