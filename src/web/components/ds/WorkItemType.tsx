import { Hint } from "../Hint.tsx";

/** A Work Item type's holder colour role and the short name a strip writes for it. */
const TYPES: Record<string, { role: string; short: string }> = {
  "User Story": { role: "--work-item-story", short: "Story" },
  Feature: { role: "--work-item-feature", short: "Feat" },
  Bug: { role: "--work-item-bug", short: "Bug" },
  Task: { role: "--work-item-task", short: "Task" },
  Issue: { role: "--work-item-issue", short: "Issue" },
};

const typeOf = (type: string) => TYPES[type] ?? { role: "--work-item-other", short: type.slice(0, 5) };

/** The short name a strip or a type mark writes for a Work Item type, such as "Story" or "Feat". */
export const typeShort = (type: string) => typeOf(type).short;

/** The colour that tells a Work Item's type, as a CSS value, for a row's edge where the Work Item isn't a strip. */
export const typeColour = (type: string) => `var(${typeOf(type).role})`;

/**
 * A Work Item's type as a small holder-coloured mark and its short name, for places that aren't strips (ADR 0011): an
 * Inbox row, a panel's header. The type is told by its holder colour, never a status colour; the word says it too.
 */
export function TypeMark({ type }: { type: string }) {
  const t = typeOf(type);
  return (
    <Hint text={type}>
      <span className="inline-flex shrink-0 items-center gap-(--gap-tight) font-(family-name:--typeface-code) text-(length:--type-label) text-(--text-muted) uppercase">
        <span aria-hidden className="h-(--mark-height) w-(--mark-width) rounded-(--corner-tag)" style={{ background: `var(${t.role})` }} />
        {t.short}
      </span>
    </Hint>
  );
}
