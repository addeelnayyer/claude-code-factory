import { Command as CommandPrimitive } from "cmdk";
import type { ComponentProps } from "react";
import { focusRing } from "@/components/ds/focus.ts";
import { cn } from "@/lib/utils";

/** A list the arrow keys move through and typing narrows, on the design system's roles. */
function Command({ className, ...props }: ComponentProps<typeof CommandPrimitive>) {
  return <CommandPrimitive data-slot="command" className={cn("flex flex-col text-(length:--type-dense) text-(--text)", className)} {...props} />;
}

function CommandInput({ className, ...props }: ComponentProps<typeof CommandPrimitive.Input>) {
  return (
    <CommandPrimitive.Input
      data-slot="command-input"
      className={cn("h-(--row-height) w-full rounded-t-(--corner-control) border-b border-(--border-subtle) bg-transparent px-(--pad-row) placeholder:text-(--text-faint) focus-visible:-outline-offset-2", focusRing, className)}
      {...props}
    />
  );
}

function CommandList({ className, ...props }: ComponentProps<typeof CommandPrimitive.List>) {
  return <CommandPrimitive.List data-slot="command-list" className={cn("max-h-64 overflow-y-auto p-(--gap-tight)", className)} {...props} />;
}

function CommandSeparator({ className, ...props }: ComponentProps<typeof CommandPrimitive.Separator>) {
  return <CommandPrimitive.Separator data-slot="command-separator" className={cn("my-(--gap-tight) h-px bg-(--border-subtle)", className)} {...props} />;
}

function CommandItem({ className, ...props }: ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn("flex h-(--row-height) cursor-pointer select-none items-center gap-(--gap) rounded-(--corner-tag) px-(--gap) outline-none data-[selected=true]:bg-(--selection-fill) data-[disabled=true]:opacity-(--action-disabled-opacity)", className)}
      {...props}
    />
  );
}

export { Command, CommandInput, CommandItem, CommandList, CommandSeparator };
