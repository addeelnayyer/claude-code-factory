import { useId, useState, type KeyboardEvent } from "react";
import { Command, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.tsx";
import { focusRing } from "./ds/focus.ts";
import { cn } from "@/lib/utils";

/** The trigger's text: `none` (or else "All states") when nothing is chosen, else "State: Active, +1". */
export function summarize(label: string, selected: string[], none = `All ${plural(label)}`) {
  if (!selected.length) return none;
  return `${label}: ${selected[0]}${selected.length > 1 ? `, +${selected.length - 1}` : ""}`;
}

const plural = (label: string) => `${label.toLowerCase()}s`;

/** `selected` with `option` turned on or off, in the options' order whatever order they were chosen in. */
export const toggled = (options: string[], selected: string[], option: string) =>
  options.filter(o => (o === option ? !selected.includes(o) : selected.includes(o)));

type MultiSelectProps = {
  label: string;
  selected: string[];
  options: string[];
  onChange: (selected: string[]) => void;
  /** What the trigger says when nothing is chosen; choosing none means no filter unless this says otherwise. */
  none?: string;
  /** The id of a visible heading that names the control; the trigger's name is then that heading and its text. */
  labelledBy?: string;
  /** The trigger's look in place of the default one, given whether anything is chosen; for a screen already on the design system's roles. */
  triggerClassName?: (chosen: boolean) => string;
  /** Restyles the trigger, for a screen on the design system. */
  className?: string;
};

/**
 * A dropdown of checkable choices that typing narrows; the arrow keys move through them and Enter toggles one, as does
 * Space while nothing's typed (after that Space types, since a choice may have one in it).
 */
export function MultiSelect(props: MultiSelectProps) {
  const { label, selected, none, labelledBy, triggerClassName, className } = props;
  const id = useId();
  return (
    <Popover modal>
      <PopoverTrigger asChild>
        <button
          type="button"
          id={id}
          aria-label={labelledBy ? undefined : label}
          aria-labelledby={labelledBy ? `${labelledBy} ${id}` : undefined}
          className={
            triggerClassName
              ? cn("w-full min-w-0 truncate text-left", triggerClassName(selected.length > 0), className)
              : cn(
                  "w-full min-w-0 truncate rounded-(--corner-control) border bg-(--surface-sunken) px-(--gap) py-(--gap-tight) text-left text-(length:--type-label)",
                  selected.length ? "border-(--border-strong) text-(--text)" : "border-(--border-subtle) text-(--text-muted)",
                  focusRing,
                  className,
                )
          }
        >
          {summarize(label, selected, none)}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-max min-w-(--radix-popover-trigger-width) max-w-64">
        <Choices {...props} />
      </PopoverContent>
    </Popover>
  );
}

/** The open dropdown's list; it unmounts on close, so the search and highlight start afresh each time. */
function Choices({ label, selected, options, onChange }: MultiSelectProps) {
  const [search, setSearch] = useState("");
  const [highlighted, setHighlighted] = useState("");
  const toggle = (o: string) => onChange(toggled(options, selected, o));
  const needle = search.trim().toLowerCase();
  const shown = options.filter(o => o.toLowerCase().includes(needle));

  function toggleOnSpace(e: KeyboardEvent) {
    if (e.key !== " " || search || !shown.includes(highlighted)) return;
    e.preventDefault();
    toggle(highlighted);
  }

  return (
    <Command shouldFilter={false} value={highlighted} onValueChange={setHighlighted} onKeyDown={toggleOnSpace}>
      <CommandInput value={search} onValueChange={setSearch} placeholder={`Filter ${plural(label)}…`} aria-label={`Filter ${plural(label)}`} />
      <CommandList>
        {!shown.length && (
          <p className="px-(--gap) py-(--gap-tight) text-(--text-muted)">
            {options.length ? "No matching" : "No"} {plural(label)}
          </p>
        )}
        {shown.map(o => {
          const on = selected.includes(o);
          return (
            <CommandItem key={o} value={o} onSelect={() => toggle(o)} aria-checked={on}>
              <input type="checkbox" checked={on} readOnly tabIndex={-1} aria-hidden className="pointer-events-none size-4 shrink-0 accent-(--action-primary)" />
              <span className="truncate">{o}</span>
            </CommandItem>
          );
        })}
        {selected.length > 0 && (
          <>
            <CommandSeparator />
            <CommandItem value="Clear" onSelect={() => onChange([])} className="text-(--text-muted) data-[selected=true]:text-(--text)">
              Clear
            </CommandItem>
          </>
        )}
      </CommandList>
    </Command>
  );
}
