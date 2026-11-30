import type { LinedUp, RunBrief, WorkItem } from "../api.ts";
import { UNREADABLE } from "../../server/board.ts";
import { TRACKER_NAMES, type Tracker } from "../../server/tracker.ts";
import { useBoardInteraction } from "../board-state.ts";
import { useLastLine } from "./RunParts.tsx";
import { Hint } from "./Hint.tsx";
import { focusRing } from "./ds/focus.ts";
import { StatusPill } from "./ds/Status.tsx";
import { typeShort } from "./ds/WorkItemType.tsx";

/** The Tracker's short name, as written on a strip. */
export const TRACKER_MARKS: Record<Tracker, string> = { ado: "ADO", github: "GitHub" };

/** Focuses the Work Item's strip on the board, if it's shown, e.g. when its Detail panel closes. */
export function focusStrip(workItemId: number) {
  document.querySelector<HTMLElement>(`[data-work-item-id="${workItemId}"]`)?.focus();
}

/**
 * A strip's paper and holder by Work Item type, as design-system roles (ADR 0011). Written out whole so Tailwind sees each
 * class.
 */
const PAPERS: Record<string, { paper: string; holder: string }> = {
  "User Story": { paper: "bg-(--strip-paper-story)", holder: "bg-(--strip-holder-story)" },
  Feature: { paper: "bg-(--strip-paper-feature)", holder: "bg-(--strip-holder-feature)" },
  Bug: { paper: "bg-(--strip-paper-bug)", holder: "bg-(--strip-holder-bug)" },
  Task: { paper: "bg-(--strip-paper-task)", holder: "bg-(--strip-holder-task)" },
  Issue: { paper: "bg-(--strip-paper-issue)", holder: "bg-(--strip-holder-issue)" },
};

/** The strip's paper and holder classes for a Work Item type. */
export const paperOf = (type: string) => PAPERS[type] ?? { paper: "bg-(--strip-paper-other)", holder: "bg-(--strip-holder-other)" };

/**
 * A Work Item as a flight strip: paper in a holder coloured by its type. On the board, the strip can be dragged into a
 * Bucket and clicked to open its Detail panel; the selected strip sits offset in its bay, as a controller cocks a strip they're
 * working. In a Bucket, it shows its Run beneath the paper. With `showBlocked` (in the Backlog), a Blocked Work Item is
 * stamped and lists its open Predecessors. In the Backlog it also shows the Pipeline it's Lined Up for, and a box to pick
 * it with others when `onCheck` is given, and a pending Arrival is marked New. In the Arrivals dialog, an Arrival says why
 * it would wait if it were Lined Up.
 */
export function WorkItemCard(props: {
  item: WorkItem & { run?: RunBrief | null; outOfScope?: boolean; linedUp?: LinedUp | null; arrival?: boolean; waiting?: string | null };
  showBlocked?: boolean;
  checked?: boolean;
  onCheck?: (click: MouseEvent) => void;
}) {
  const { item, showBlocked = false, checked, onCheck } = props;
  const board = useBoardInteraction();
  const lastLine = useLastLine(item.run ?? null);
  const selected = board?.selected?.id === item.id;
  const paper = paperOf(item.type);
  const blocked = showBlocked && item.predecessors.length > 0;

  return (
    <article
      draggable={!!board}
      onDragStart={e => {
        e.dataTransfer.setData("text/plain", String(item.id));
        e.dataTransfer.effectAllowed = "move";
        board?.setDragging(item);
      }}
      onDragEnd={() => board?.setDragging(null)}
      onClick={() => board?.select(selected ? null : item)}
      aria-current={selected || undefined}
      // Focusable from script only, for focusStrip.
      data-work-item-id={item.id}
      tabIndex={-1}
      className={`group animate-strip-in flex rounded-(--corner-strip) font-(family-name:--typeface-body) text-(--text-on-strip) shadow-(--strip-lift) transition-transform duration-200 ${
        board ? "cursor-grab active:cursor-grabbing" : ""
      } ${selected ? "translate-x-(--strip-nudge-selected) outline-2 outline-offset-2 outline-(--selection-outline)" : "hover:translate-x-(--strip-nudge-hover)"} ${focusRing}`}
    >
      <div className={`w-(--strip-holder-width) shrink-0 rounded-l-(--corner-strip) ${paper.holder}`} />
      <div className="min-w-0 flex-1">
        <div className={`flex min-w-0 ${paper.paper} ${item.run ? "" : "rounded-r-(--corner-strip)"}`}>
          {/* The strip's first box: its number and type, as a callsign. */}
          <div className="flex w-(--strip-id-width) shrink-0 flex-col items-start gap-(--gap-tight) border-r border-dashed border-(--strip-rule) px-(--gap) py-(--gap)">
            {onCheck && (
              <input
                type="checkbox"
                aria-label={`Pick #${item.number}`}
                checked={!!checked}
                onClick={e => e.stopPropagation()}
                // A checkbox changes through a click, whose modifier keys its owner reads.
                onChange={e => onCheck(e.nativeEvent as MouseEvent)}
                className={`size-(--icon-size) accent-(--text-on-strip) ${focusRing}`}
              />
            )}
            <TrackerLink
              href={item.url}
              className="font-(family-name:--typeface-code) text-(length:--type-dense) leading-none font-bold"
              hint={`Open in ${TRACKER_NAMES[item.tracker]}`}
            >
              {item.number}
            </TrackerLink>
            <span className="font-(family-name:--typeface-code) text-[10px] leading-none font-bold tracking-wider text-(--text-on-strip-muted) uppercase">{typeShort(item.type)}</span>
            <Hint text={TRACKER_NAMES[item.tracker]}>
              <span className="font-(family-name:--typeface-code) text-[10px] leading-none tracking-wider text-(--text-on-strip-muted) uppercase">{TRACKER_MARKS[item.tracker]}</span>
            </Hint>
          </div>
          <div className="min-w-0 flex-1 px-(--gap) py-(--gap)">
            <h3 className="text-(length:--type-dense) leading-snug font-semibold">{item.title}</h3>
            <div className="mt-(--gap-tight) flex flex-wrap items-center gap-x-(--gap) gap-y-(--gap-tight) text-(length:--type-label) text-(--text-on-strip-muted)">
              {item.arrival && (
                <span className="rounded-(--corner-tag) bg-(--text-on-strip) px-(--gap-tight) font-(family-name:--typeface-code) font-bold text-(--surface-strip) uppercase">
                  New
                </span>
              )}
              <span className="rounded-(--corner-tag) border border-(--strip-rule) px-(--gap-tight) font-(family-name:--typeface-code) text-(--text-on-strip) uppercase">
                {item.state}
              </span>
              {item.tags.map(t => (
                <span key={t} className="font-(family-name:--typeface-code)">
                  #{t}
                </span>
              ))}
              <span className="ml-auto truncate">
                {item.project}
                {item.sprint && <> · {item.sprint}</>}
              </span>
            </div>
            {item.outOfScope && (
              <Stamp hint={`${TRACKER_NAMES[item.tracker]} no longer returns it as open and assigned to you. It stays here until you remove it from the Pipeline.`}>
                Out of scope in {TRACKER_MARKS[item.tracker]}
              </Stamp>
            )}
            {item.linedUp && (
              <p className="mt-(--gap) border-t border-(--strip-rule) pt-(--gap-tight) text-(length:--type-label) text-(--strip-note-lined-up)">
                <span className="font-semibold">Lined Up</span> for {item.linedUp.pipeline}
                {item.linedUp.waiting && <span className="block text-(--text-on-strip-muted)">{item.linedUp.waiting}</span>}
              </p>
            )}
            {item.waiting && (
              <p className="mt-(--gap) border-t border-(--strip-rule) pt-(--gap-tight) text-(length:--type-label) text-(--strip-note-waiting)">Will wait: {item.waiting}</p>
            )}
            {blocked && (
              <div className="mt-(--gap) text-(length:--type-label) leading-snug">
                <Stamp hint={`Its Predecessors in ${TRACKER_NAMES[item.tracker]} aren't all done yet.`}>Blocked</Stamp>{" "}
                <span className="text-(--text-on-strip-muted)">by </span>
                {item.predecessors.map((p, i) => (
                  <span key={p.id}>
                    {i > 0 && ", "}
                    <TrackerLink href={p.url} hint={`Open #${p.id} in ${TRACKER_NAMES[item.tracker]}`}>
                      #{p.id} {p.title ?? UNREADABLE}
                    </TrackerLink>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
        {item.run && (
          <div className="space-y-(--gap-tight) rounded-br-(--corner-strip) bg-(--strip-run) px-(--gap) py-(--gap)">
            <div className="flex items-center gap-(--gap)">
              <StatusPill status={`run:${item.run.status}`} />
              {item.run.dirty && <span className="font-(family-name:--typeface-code) text-(length:--type-label) text-(--text)">uncommitted changes</span>}
            </div>
            {/* What the Run is asking says more than its last line, which is only the tool it asked with. */}
            {item.run.question ? (
              <p className="flex min-w-0 gap-(--gap) text-(length:--type-label) text-(--status-run-awaiting-answer)">
                <Hint text={item.run.question.text}>
                  <span className="truncate">{item.run.question.text}</span>
                </Hint>
                {item.run.question.more > 0 && <span className="shrink-0 font-(family-name:--typeface-code)">+{item.run.question.more} more</span>}
              </p>
            ) : (
              lastLine && <p className="line-clamp-2 font-(family-name:--typeface-code) text-(length:--type-label) text-(--text-muted)">{lastLine}</p>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

/** A rubber stamp in red ink on the strip. */
function Stamp({ hint, children }: { hint: string; children: React.ReactNode }) {
  return (
    <Hint text={hint}>
      <span className="mt-(--gap) inline-block -rotate-2 rounded-(--corner-tag) border-2 border-(--strip-stamp) px-(--gap-tight) font-(family-name:--typeface-plate) text-(length:--type-label) leading-tight font-extrabold tracking-widest text-(--strip-stamp) uppercase">
        {children}
      </span>
    </Hint>
  );
}

/** A link to an item in its Tracker, opened in a new tab without also selecting the card. */
function TrackerLink({ className = "", hint, ...props }: { href: string; hint: string; className?: string; children: React.ReactNode }) {
  return (
    <Hint text={hint}>
      <a {...props} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()} className={`${className} hover:underline ${focusRing}`} />
    </Hint>
  );
}
