import { Slot } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { focusRing } from "./focus.ts";

/**
 * One 32px row of a plain list: Repo Bindings, settings. Work Items are strips, not rows (ADR
 * 0011). With `asChild` it styles its one child, such as a `<button>` or `<a>` that opens the row; otherwise it's a
 * `<div>`. The selected row is `aria-current` and drawn with the neutral selection, never a status colour.
 */
export function ListRow({
  selected = false,
  asChild = false,
  className,
  ...props
}: ComponentProps<"div"> & { selected?: boolean; asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "div";
  return (
    <Comp
      data-slot="ds-list-row"
      aria-current={selected || undefined}
      className={cn(
        "flex min-h-(--row-height) w-full items-center gap-(--gap-loose) border-b border-(--border-subtle) px-(--pad-row) text-left text-(length:--type-dense) text-(--text)",
        "hover:bg-(--selection-fill) aria-[current]:bg-(--selection-fill) aria-[current]:shadow-[inset_2px_0_0_var(--selection-outline)]",
        "disabled:cursor-not-allowed disabled:opacity-(--action-disabled-opacity)",
        focusRing,
        "focus-visible:-outline-offset-2",
        className,
      )}
      {...props}
    />
  );
}
