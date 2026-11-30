import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { Select as SelectPrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { inputVariants } from "@/components/ui/input.tsx";
import { cn } from "@/lib/utils";

function Select(props: ComponentProps<typeof SelectPrimitive.Root>) {
  return <SelectPrimitive.Root data-slot="select" {...props} />;
}

function SelectValue(props: ComponentProps<typeof SelectPrimitive.Value>) {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />;
}

/** Built on `Input`'s look, so a form's selects and text boxes line up. */
function SelectTrigger({ className, children, ...props }: ComponentProps<typeof SelectPrimitive.Trigger>) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      className={cn(
        inputVariants(),
        "flex h-(--row-height) items-center justify-between gap-(--gap) py-0 text-left data-[placeholder]:text-(--text-faint) data-[state=open]:border-(--focus-ring) [&>span]:truncate",
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDownIcon className="size-4 shrink-0 text-(--text-muted)" aria-hidden />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

/** The options drop below the trigger, as wide as it; the highlighted one takes the neutral selection. */
function SelectContent({ className, children, ...props }: ComponentProps<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        position="popper"
        sideOffset={4}
        className={cn(
          "z-50 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) overflow-hidden rounded-(--corner-control) border border-(--border-subtle) bg-(--surface-overlay) text-(--text) shadow-2xl shadow-black/60",
          className,
        )}
        {...props}
      >
        <SelectPrimitive.Viewport className="p-(--gap-tight)">{children}</SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

function SelectItem({ className, children, ...props }: ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "relative flex h-(--row-height) cursor-default items-center rounded-(--corner-tag) pr-(--pad-select-indicator) pl-(--pad-row) text-(length:--type-body) outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-(--action-disabled-opacity) data-[highlighted]:bg-(--selection-fill) data-[highlighted]:text-(--text)",
        className,
      )}
      {...props}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator className="absolute right-(--gap) flex items-center">
        <CheckIcon className="size-4" aria-hidden />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}

export { Select, SelectContent, SelectItem, SelectTrigger, SelectValue };
