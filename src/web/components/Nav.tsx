export const VIEWS = ["inbox", "backlog", "repo-bindings", "settings"] as const;
export type View = (typeof VIEWS)[number];

import { FolderGit2, Inbox, LayoutGrid, Settings, type LucideIcon } from "lucide-react";
import { workItemCount } from "../../server/board.ts";
import type { Pipeline } from "../api.ts";
import { ClaudeConnectionIndicator } from "./ClaudeConnectionIndicator.tsx";
import { focusRing } from "./ds/focus.ts";
import { InstanceBand, InstanceSquare, useInstanceIdentity } from "./ds/Instance.tsx";
import { TrackerConnectionIndicators } from "./TrackerConnectionIndicator.tsx";
import { UsageLimitMeter } from "./UsageLimitMeter.tsx";
import { cn } from "@/lib/utils";

/**
 * The app's navigation and status, on every route. A band and a square in the Instance's hue say which Instance this is
 * (ADR 0014). Below 1200px it's a 56px icon rail that keeps the band, the square, the lamps, the gauges and the Inbox
 * count; every link keeps its name.
 */
export function Nav({ instanceName, view, inboxCount, pipelines }: { instanceName: string | null; view: View; inboxCount: number; pipelines: Pipeline[] }) {
  useInstanceIdentity(instanceName);
  return (
    <nav className="flex w-(--nav-width) shrink-0 flex-col border-r border-(--border-subtle) bg-(--surface-sunken) font-(family-name:--typeface-body) text-(length:--type-body) rail:w-(--nav-rail-width)">
      <InstanceBand />
      <div className="flex items-center gap-(--gap) border-b border-(--border-subtle) px-(--pad-panel) py-(--pad-row) rail:justify-center rail:px-0">
        {instanceName ? (
          <>
            <InstanceSquare name={instanceName} className="rail:hidden" />
            <InstanceSquare name={instanceName} label className="hidden rail:grid" />
            <div className="min-w-0 rail:hidden">
              <div className="truncate text-(length:--type-heading) leading-tight font-semibold text-(--text)">{instanceName}</div>
              <Logo className="text-(length:--type-label) text-(--text-faint)" />
            </div>
          </>
        ) : (
          <>
            <InstanceSquare name="cc·factory" className="hidden rail:grid" />
            <Logo className="text-(length:--type-heading) leading-tight font-semibold text-(--text) rail:sr-only" />
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-(--gap-tight) border-b border-(--border-subtle) px-(--pad-row) py-(--gap) empty:hidden rail:flex-col rail:px-0">
        <ClaudeConnectionIndicator />
        <TrackerConnectionIndicators />
      </div>
      <UsageLimitMeter />
      <div className="flex flex-col gap-(--gap-tight) py-(--gap)">
        <NavLink to="inbox" active={view === "inbox"} label="Inbox" icon={Inbox} badge={inboxCount} />
        <NavLink to="backlog" active={view === "backlog"} label="Board" icon={LayoutGrid} />
      </div>

      <div className="flex min-h-0 flex-col rail:hidden">
        <div className="px-(--pad-panel) pt-(--pad-row) pb-(--gap-tight) text-(length:--type-label) font-semibold text-(--text-faint)">Pipelines</div>
        <div className="flex min-h-0 flex-col overflow-y-auto">
          {pipelines.map(p => (
            <a
              key={p.id}
              href={`#/pipeline/${p.id}`}
              className={cn(
                "flex min-h-(--row-height) items-center gap-(--gap) px-(--pad-panel) text-(length:--type-dense) text-(--text-muted) hover:bg-(--action-ghost-hover) hover:text-(--text)",
                focusRing,
                "focus-visible:-outline-offset-2",
              )}
            >
              <span className="truncate">{p.name}</span>
              <span className="ml-auto font-(family-name:--typeface-code) text-(length:--type-mono) text-(--text-faint)">{workItemCount(p)}</span>
            </a>
          ))}
          {pipelines.length === 0 && <div className="px-(--pad-panel) py-(--gap-tight) text-(length:--type-label) text-(--text-faint)">None yet</div>}
        </div>
      </div>

      <div className="mt-auto flex flex-col gap-(--gap-tight) border-t border-(--border-subtle) py-(--gap)">
        <NavLink to="repo-bindings" active={view === "repo-bindings"} label="Repo Bindings" icon={FolderGit2} />
        <NavLink to="settings" active={view === "settings"} label="Settings" icon={Settings} />
      </div>
    </nav>
  );
}

function Logo({ className }: { className?: string }) {
  return <div className={className}>cc·factory</div>;
}

/**
 * A link to a screen: its icon and name, and a count badge when there's a count. In the rail only the icon and the badge
 * show; the name is still the link's name. The current screen's link is `aria-current="page"` with a bar on its left.
 */
function NavLink({ to, active, label, icon: Icon, badge }: { to: View; active: boolean; label: string; icon: LucideIcon; badge?: number }) {
  return (
    <a
      href={`#/${to}`}
      aria-current={active ? "page" : undefined}
      title={label}
      className={cn(
        "relative flex min-h-(--row-height) items-center gap-(--gap-loose) px-(--pad-panel) text-(--text-muted) hover:bg-(--action-ghost-hover) hover:text-(--text) rail:justify-center rail:px-0",
        "aria-[current=page]:bg-(--selection-fill) aria-[current=page]:font-semibold aria-[current=page]:text-(--text) aria-[current=page]:shadow-[inset_2px_0_0_var(--selection-outline)]",
        focusRing,
        "focus-visible:-outline-offset-2",
      )}
    >
      <Icon aria-hidden className="size-(--icon-size) shrink-0" />
      <span className="truncate rail:sr-only">{label}</span>
      {!!badge && (
        <span className="ml-auto min-w-(--pill-height) rounded-(--corner-pill) bg-(--status-inbox-count) px-(--gap-tight) text-center font-(family-name:--typeface-code) text-(length:--type-mono) font-bold text-(--status-inbox-count-text) rail:absolute rail:top-0 rail:right-(--gap-tight) rail:ml-0">
          {badge}
        </span>
      )}
    </a>
  );
}
