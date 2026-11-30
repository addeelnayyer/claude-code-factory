import { useState } from "react";
import { focusRing } from "./ds/focus.ts";

/**
 * A Prompt Bucket's Allowlist: remove an entry, or add a tool pattern such as `Edit` or
 * `Bash(bun test:*)`. `save` saves each change.
 */
export function AllowlistEditor({ patterns, save }: { patterns: string[]; save: (patterns: string[]) => void }) {
  const [pattern, setPattern] = useState("");

  return (
    <div className="mt-(--gap) space-y-(--gap)">
      <ul className="flex flex-wrap gap-(--gap-tight)">
        {patterns.map(p => (
          <li
            key={p}
            className="flex items-center gap-(--gap-tight) rounded-(--corner-tag) bg-(--surface-sunken) px-(--gap) py-(--gap-tight) font-(family-name:--typeface-code) text-(length:--type-label) text-(--text)"
          >
            {p}
            <button
              onClick={() => save(patterns.filter(e => e !== p))}
              aria-label={`Remove ${p}`}
              className={`text-(--text-faint) hover:text-(--text) ${focusRing}`}
            >
              ✕
            </button>
          </li>
        ))}
        {patterns.length === 0 && <li className="text-(length:--type-label) text-(--text-muted)">Empty: Runs ask before every tool.</li>}
      </ul>
      <form
        onSubmit={e => {
          e.preventDefault();
          if (!pattern.trim()) return;
          save([...patterns, pattern]);
          setPattern("");
        }}
        className="flex gap-(--gap-tight)"
      >
        <input
          value={pattern}
          onChange={e => setPattern(e.target.value)}
          placeholder="Bash(bun test:*)"
          aria-label="Tool pattern to allow"
          className={`w-full rounded-(--corner-control) border border-(--border-subtle) bg-(--surface-sunken) px-(--gap) py-(--gap-tight) font-(family-name:--typeface-code) text-(length:--type-label) text-(--text) ${focusRing}`}
        />
        <button
          disabled={!pattern.trim()}
          className={`text-(length:--type-label) text-(--text) hover:text-(--text) disabled:opacity-(--action-disabled-opacity) ${focusRing}`}
        >
          Add
        </button>
      </form>
    </div>
  );
}
