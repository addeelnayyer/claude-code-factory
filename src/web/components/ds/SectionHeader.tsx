import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Lamp, type Status } from "./Status.tsx";

type Level = 1 | 2 | 3 | 4;

/**
 * The header over a group of rows: its status lamp, its title and its count, then a hint and any actions. The heading's
 * accessible name is the title and the count ("Failed 3"), so a screen can be found by it; the lamp is decorative, as the
 * title says what the group is. `sticky` keeps it at the top of its scrolling list.
 */
export function SectionHeader({
  title,
  count,
  status,
  hint,
  actions,
  level = 2,
  sticky = false,
  className,
}: {
  title: string;
  count?: number;
  status?: Status;
  hint?: ReactNode;
  actions?: ReactNode;
  level?: Level;
  sticky?: boolean;
  className?: string;
}) {
  const Heading = `h${level}` as const;
  return (
    <header
      className={cn(
        "flex min-h-(--row-height) items-center gap-(--gap) border-b border-(--border-subtle) px-(--pad-row)",
        sticky && "sticky top-0 z-10 bg-(--surface)",
        className,
      )}
    >
      {status && <Lamp status={status} />}
      <Heading className="flex items-baseline gap-(--gap) text-(length:--type-dense) font-semibold text-(--text)">
        {title}
        {count !== undefined && (
          <>
            {" "}
            <span className="font-(family-name:--typeface-code) text-(length:--type-mono) font-normal text-(--text-muted)">{count}</span>
          </>
        )}
      </Heading>
      {hint && <span className="min-w-0 truncate text-(length:--type-label) text-(--text-faint)">{hint}</span>}
      {actions && <span className="ml-auto flex items-center gap-(--gap)">{actions}</span>}
    </header>
  );
}
