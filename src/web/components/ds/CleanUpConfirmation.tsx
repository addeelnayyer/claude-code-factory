import type { api } from "../../api.ts";
import { cn } from "@/lib/utils";
import { Button } from "./Button.tsx";

type Losses = Awaited<ReturnType<typeof api.cleanUpLosses>>;

/**
 * Clean Up's inline confirmation (it stays inline, not a Confirm dialog: ADR 0015): what Clean Up deletes, where the Work
 * Item goes, and any work that exists nowhere else and would be lost, named and listed. It can't be confirmed until the
 * losses are read (`losses`); with work to lose, the confirm is the alarm button "Delete it all and Clean Up". Reading
 * the losses and Cleaning Up is `useCleanUp`'s job (WorkItemPanel.tsx).
 */
export function CleanUpConfirmation({
  number,
  trackerName,
  outOfScope,
  losses,
  busy,
  error,
  onConfirm,
  onCancel,
  className,
}: {
  number: number;
  trackerName: string;
  outOfScope: boolean;
  losses: Losses | null;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  className?: string;
}) {
  const losing = !!losses && (losses.uncommittedFiles.length > 0 || losses.unpushedCommits.length > 0);
  const code = "font-(family-name:--typeface-code) text-(--text)";
  return (
    <section
      className={cn(
        "flex flex-col gap-(--gap) p-(--pad-panel) text-(length:--type-dense) text-(--text-muted)",
        losing && "bg-(--error-surface)",
        className,
      )}
    >
      <h3 className={cn("text-(length:--type-body) font-semibold", losing ? "text-(--error-text)" : "text-(--text)")}>Clean Up #{number}?</h3>
      <p>
        Its folder{losses?.branch && <>, local branch <span className={code}>{losses.branch}</span></>} and Runs are deleted, and{" "}
        {outOfScope ? "it leaves the board." : "it goes back to the Backlog."} Nothing in {trackerName}, remote branches or PRs changes.
      </p>
      {losses?.checkout && (
        <p>
          <span className={code}>repo</span> is on <span className={code}>{losses.checkout.name}</span>
          {losses.checkout.detached && " (detached)"}, not <span className={code}>{losses.branch}</span>.
        </p>
      )}
      {losing && (
        <div className="flex flex-col gap-(--gap)">
          <p className="font-semibold text-(--error-text)">This work exists nowhere else and will be lost:</p>
          <LossList items={losses.unpushedCommits.map(c => c.subject)} one="unpushed commit" many="unpushed commits" />
          <LossList items={losses.uncommittedFiles} one="uncommitted file" many="uncommitted files" />
        </div>
      )}
      <div className="flex gap-(--gap)">
        <Button variant={losing ? "alarm" : "primary"} disabled={!losses} pending={busy} onClick={onConfirm}>
          {losing ? "Delete it all and Clean Up" : "Clean Up"}
        </Button>
        <Button disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {error && <p className="text-(--error-text)">{error}</p>}
    </section>
  );
}

/** One kind of work Clean Up would lose, counted and listed; nothing when there's none. */
function LossList({ items, one, many }: { items: string[]; one: string; many: string }) {
  if (!items.length) return null;
  return (
    <div>
      <p>
        {items.length} {items.length === 1 ? one : many}
      </p>
      <ul className="font-(family-name:--typeface-code) text-(length:--type-mono) text-(--text)">
        {items.map((item, i) => (
          <li key={i}>• {item}</li>
        ))}
      </ul>
    </div>
  );
}
