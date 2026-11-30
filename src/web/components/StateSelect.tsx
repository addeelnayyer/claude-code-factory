// Picks one of a project's States for a Status Bucket.
import type { ProjectState } from "../api.ts";
import { inputVariants } from "@/components/ui/input.tsx";
import { cn } from "@/lib/utils";

/**
 * The States to pick from (null while they load), the picked one's name ("" for none), and what to call the picker.
 * `className` restyles it, for a screen on the design system.
 */
type StateSelectProps = {
  states: ProjectState[] | null;
  value: string;
  onChange: (state: string) => void;
  label: string;
  disabled?: boolean;
  className?: string;
};

export function StateSelect({ states, value, onChange, label, disabled, className }: StateSelectProps) {
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      aria-label={label}
      disabled={disabled || !states}
      className={cn(inputVariants(), className)}
    >
      <option value="" disabled>
        {states ? "Choose a state" : "Loading states…"}
      </option>
      {states?.map(s => (
        <option key={s.name} value={s.name}>
          {s.name}
          {s.warning ? " ⚠" : ""}
        </option>
      ))}
    </select>
  );
}

/** The warning for the State named `name`, when some Work Item type doesn't have it. */
export const stateWarning = (states: ProjectState[] | null, name: string | undefined) => states?.find(s => s.name === name)?.warning ?? null;
