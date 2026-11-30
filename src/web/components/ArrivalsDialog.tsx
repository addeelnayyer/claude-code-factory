// The Arrivals dialog: the modal rack that puts Arrivals to the user, one bay per project.
import { useState } from "react";
import { api, type Arrival, type ArrivalGroup } from "../api.ts";
import { arrivalsLabel } from "../arrivals-state.ts";
import { useRangeTicking } from "../range-ticks.ts";
import { ActionWithReason } from "./ds/ActionWithReason.tsx";
import { Button } from "./ds/Button.tsx";
import { CONTROL, DIALOG_TITLE, DialogFooter, DialogHeader, MENU, MENU_ITEM } from "./ds/DialogParts.tsx";
import { ErrorBox } from "./ds/ErrorBox.tsx";
import { TRACKER_MARKS, WorkItemCard } from "./WorkItemCard.tsx";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.tsx";

/** The picker's value for leaving a bay out of Line Up. */
const LEFT_OUT = "left-out";

/** A small label in the bay's header: the Tracker, "Line up for". */
const LABEL = "text-(length:--type-label) font-semibold text-(--text-muted)";

/**
 * The bays and the footer, rendered while `useArrivals` says the dialog is open. Ticks and Pipeline choices last as long as
 * it stays open; every Arrival starts ticked. While `held`, it stands aside, keeping its ticks, for a Question that must have
 * the user's attention.
 */
export function ArrivalsDialog({ groups, total, held, onClose }: { groups: ArrivalGroup[]; total: number; held: boolean; onClose: () => void }) {
  const [unticked, setUnticked] = useState<ReadonlySet<number>>(new Set());
  const tick = useRangeTicking(setUnticked);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [acting, setActing] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const tickedIn = (group: ArrivalGroup) => group.arrivals.filter(a => !unticked.has(a.id));
  /** The Pipeline a bay would be Lined Up for: none when it's left out or its project has none. */
  const pipelineOf = (group: ArrivalGroup) => {
    const choice = chosen[group.key];
    if (choice === LEFT_OUT) return undefined;
    return group.pipelines.find(p => String(p.id) === choice) ?? group.pipelines.find(p => p.id === group.startingPipelineId);
  };
  const lineUps = groups.flatMap(group => {
    const pipeline = pipelineOf(group);
    const workItemIds = tickedIn(group).map(a => a.id);
    return pipeline && workItemIds.length ? [{ project: group.project, workItemIds, pipelineId: pipeline.id }] : [];
  });
  const count = lineUps.reduce((n, l) => n + l.workItemIds.length, 0);
  const tickedIds = groups.flatMap(tickedIn).map(a => a.id);

  /**
   * A click ticks or unticks the strip, and ⌘ or Ctrl opens it in its Tracker instead. Shift takes a range from the last
   * strip clicked, if that was in this bay.
   */
  function clickStrip(group: ArrivalGroup, arrival: Arrival, click: MouseEvent) {
    if (click.metaKey || click.ctrlKey) {
      window.open(arrival.url, "_blank", "noreferrer");
      return;
    }
    // Flipping a strip's untick flips its tick, so the range can work on what's unticked.
    tick(group.arrivals.map(a => a.id), arrival.id, click.shiftKey);
  }

  /**
   * Runs a decision on the ticked Arrivals, showing what it reports as refused; the server then announces the change,
   * which takes those decided out of the dialog.
   */
  async function act(decide: () => Promise<string[]>) {
    setActing(true);
    setErrors([]);
    try {
      setErrors(await decide());
    } catch (e) {
      setErrors([(e as Error).message]);
    } finally {
      setActing(false);
    }
  }

  /** Lines Up each bay in turn, a refused one not stopping the rest. */
  const lineUp = () =>
    act(async () => {
      const refused: string[] = [];
      for (const { project, ...input } of lineUps) {
        try {
          await api.lineUp(input);
        } catch (e) {
          refused.push(`${project} wasn't Lined Up: ${(e as Error).message}`);
        }
      }
      return refused;
    });

  const pass = () =>
    act(async () => {
      await api.passArrivals(tickedIds);
      return [];
    });

  return (
    <Dialog open={!held} onOpenChange={next => !next && onClose()}>
      {/* The title says it all; this tells Radix there's deliberately no description. */}
      <DialogContent aria-describedby={undefined} className="max-h-[calc(100vh-5rem)] max-w-3xl font-(family-name:--typeface-body) text-(length:--type-body)">
        <DialogHeader className="flex flex-wrap items-baseline gap-x-(--gap-group)">
          <DialogTitle className={DIALOG_TITLE}>{arrivalsLabel(total)}</DialogTitle>
          <p className="text-(--text-muted)">New since you last looked. Line them up?</p>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-(--gap-loose) overflow-y-auto p-(--pad-panel)">
          {groups.map(group => {
            const pipeline = pipelineOf(group);
            return (
              <section key={group.key} aria-label={group.project} className="rounded-(--corner-panel) border border-(--border-subtle) bg-(--surface-raised)">
                <div className="flex flex-wrap items-center gap-x-(--gap-group) gap-y-(--gap) border-b border-(--border-subtle) px-(--pad-row) py-(--gap)">
                  <span className={LABEL}>{TRACKER_MARKS[group.tracker]}</span>
                  <h3 className="font-semibold text-(--text)">{group.project}</h3>
                  <span className="font-(family-name:--typeface-code) text-(length:--type-mono) text-(--text-muted)">
                    {tickedIn(group).length}/{group.arrivals.length}
                  </span>
                  <div className="ml-auto flex items-center gap-(--gap)">
                    <span className={LABEL}>Line up for</span>
                    <ActionWithReason reason={group.pipelines.length ? null : `${group.project} has no Pipeline.`}>
                      <Select
                        value={pipeline ? String(pipeline.id) : group.pipelines.length ? LEFT_OUT : ""}
                        disabled={!group.pipelines.length}
                        onValueChange={v => setChosen(c => ({ ...c, [group.key]: v }))}
                      >
                        <SelectTrigger aria-label={`Pipeline for ${group.project}`} className={`${CONTROL} mt-0 w-52`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className={MENU}>
                          {group.pipelines.map(p => (
                            <SelectItem key={p.id} value={String(p.id)} className={MENU_ITEM}>
                              {p.name}
                            </SelectItem>
                          ))}
                          <SelectItem value={LEFT_OUT} className={MENU_ITEM}>
                            Don't Line Up yet
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    </ActionWithReason>
                  </div>
                </div>
                <div className="space-y-(--gap) p-(--gap)">
                  {group.arrivals.map(arrival => {
                    const ticked = !unticked.has(arrival.id);
                    return (
                      <div
                        key={arrival.id}
                        onClick={e => clickStrip(group, arrival, e.nativeEvent)}
                        className={`cursor-pointer select-none transition-all ${ticked ? "" : "opacity-45 saturate-50"}`}
                      >
                        <WorkItemCard item={arrival} checked={ticked} onCheck={click => clickStrip(group, arrival, click)} />
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
        {errors.length > 0 && (
          <div className="space-y-(--gap) px-(--pad-dialog) pb-(--pad-row)">
            {errors.map(error => (
              <ErrorBox key={error}>{error}</ErrorBox>
            ))}
          </div>
        )}
        <DialogFooter className="justify-between rounded-b-(--corner-panel)">
          <span className="text-(length:--type-label) text-(--text-muted)">Click a strip to tick or untick it, Shift-click for a range, ⌘- or Ctrl-click to open it.</span>
          <div className="flex items-center gap-(--gap)">
            <ActionWithReason reason={tickedIds.length === 0 ? "Nothing is ticked." : null}>
              <Button disabled={tickedIds.length === 0 || acting} onClick={pass}>
                Pass {tickedIds.length}
              </Button>
            </ActionWithReason>
            <ActionWithReason reason={count === 0 ? "Nothing to Line Up." : null}>
              <Button variant="primary" disabled={count === 0 || acting} onClick={lineUp}>
                Line Up {count}
              </Button>
            </ActionWithReason>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
