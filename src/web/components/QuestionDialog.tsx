// The Question dialog: while any Run waits on a Question, it blocks the whole app until the user answers, oldest first.
import { useState } from "react";
import { api, type Choice, type PendingQuestion } from "../api.ts";
import { Ago } from "./Ago.tsx";
import { Button } from "./ds/Button.tsx";
import { CHECK, CONTROL, DIALOG_TITLE, DialogFooter, DialogHeader, TEXT_AREA } from "./ds/DialogParts.tsx";
import { ErrorBox } from "./ds/ErrorBox.tsx";
import { focusRing } from "./ds/focus.ts";
import { Lamp } from "./ds/Status.tsx";
import { RecentOutput } from "./ds/Transcript.tsx";
import { TypeMark } from "./ds/WorkItemType.tsx";
import { AlertDialog, AlertDialogContent, AlertDialogTitle } from "@/components/ui/alert-dialog.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import { cn } from "@/lib/utils";

/**
 * Shows the oldest pending Question over every view. It can't be dismissed: no close button, and Escape and clicks
 * outside do nothing; the user Answers, Skips or Stops the Run. It closes once no Question is left.
 */
export function QuestionDialog({ questions }: { questions: PendingQuestion[] }) {
  const question = questions[0];
  if (!question) return null;
  return (
    <AlertDialog open>
      <AlertDialogContent
        // The title says it all; this tells Radix there's deliberately no description.
        aria-describedby={undefined}
        onEscapeKeyDown={e => e.preventDefault()}
        className="font-(family-name:--typeface-body) text-(length:--type-body)"
      >
        <QuestionForm key={question.id} question={question} count={questions.length} />
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** What the user has picked for one question: offered labels, and Other text when Other is picked. */
type Selection = { labels: string[]; other: boolean; otherText: string };
const NOTHING: Selection = { labels: [], other: false, otherText: "" };

/** The values to send for a question, or null until it's answered. */
function valuesOf({ multiSelect }: Choice, { labels, other, otherText }: Selection): string[] | null {
  if (other && !otherText.trim()) return null;
  const values = other ? [...labels, otherText.trim()] : labels;
  return multiSelect ? (values.length ? values : null) : values.length === 1 ? values : null;
}

/** The asking Run's identity in the header: monospace and in the main text colour. */
const IDENTITY = "font-(family-name:--typeface-code) font-bold text-(--text)";

/**
 * The Question's choices to answer, under the Work Item and Bucket that asked; Send answers once
 * every one is answered. Skip declines with an optional note, and Stop Run stops the Run, which abandons the Question once
 * Claude has exited.
 */
function QuestionForm({ question, count }: { question: PendingQuestion; count: number }) {
  const [picks, setPicks] = useState<Selection[]>(() => question.questions.map(() => NOTHING));
  const [state, setState] = useState<"idle" | "sending" | "skipping" | "stopping" | "done">("idle");
  /** The note to Claude while the user is skipping, or null until they choose Skip. */
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const values = question.questions.map((c, i) => valuesOf(c, picks[i]!));
  const complete = values.every(v => v !== null);
  const update = (i: number, change: (pick: Selection) => Selection) => setPicks(all => all.map((p, j) => (j === i ? change(p) : p)));

  /** Does `request` in `doing` state; once it's accepted, the board reloads without the Question, bringing the next one. */
  async function act(doing: "sending" | "skipping" | "stopping", request: () => Promise<unknown>) {
    setState(doing);
    setError(null);
    try {
      await request();
      setState("done");
    } catch (e) {
      setError((e as Error).message);
      setState("idle");
    }
  }
  function send() {
    if (!complete) return;
    void act("sending", () => api.answerQuestion(question.id, Object.fromEntries(question.questions.map((c, i) => [c.question, values[i]!]))));
  }

  const { workItem } = question;
  const stop = () => api.stop(workItem.id);
  const title = workItem.title;
  return (
    <>
      <DialogHeader className="space-y-(--gap) pr-(--pad-dialog)">
        <div className="flex flex-wrap items-center gap-x-(--gap-group) gap-y-(--gap-tight) text-(length:--type-label) text-(--text-muted)">
          {/* A Run awaiting an answer: its amber lamp, and the words that say so. */}
          <span className="flex items-center gap-(--gap) font-semibold text-(--status-run-awaiting-answer)">
            <Lamp status="run:awaiting_answer" />
            Claude is asking
          </span>
          <TypeMark type={workItem.type} />
          <span className={IDENTITY}>#{workItem.id}</span>
          <span>
            {question.pipelineName} <span className="text-(--text-faint)">›</span> {question.bucketName}
          </span>
          <span className="ml-auto flex items-center gap-(--gap-group)">
            <Ago at={question.requestedAt} verb="asked" className="text-(length:--type-label)" />
            <span className="font-(family-name:--typeface-code) text-(--text-faint)">1 of {count}</span>
          </span>
        </div>
        <AlertDialogTitle className={DIALOG_TITLE}>{title}</AlertDialogTitle>
      </DialogHeader>

      <form
        className="space-y-(--gap-section) px-(--pad-dialog) pt-(--pad-dialog)"
        onSubmit={e => {
          e.preventDefault();
          send();
        }}
      >
        {question.questions.map((choice, i) => (
          <ChoiceField key={i} index={i} choice={choice} pick={picks[i]!} onChange={change => update(i, change)} disabled={state !== "idle" || note !== null} />
        ))}
        <RecentOutputToggle runId={question.runId} />
        {error && <ErrorBox>{error}</ErrorBox>}
        {note === null ? (
          <DialogFooter className="-mx-(--pad-dialog) justify-start">
            <Button variant="alarm" pending={state === "stopping"} disabled={state !== "idle"} onClick={() => void act("stopping", stop)}>
              {state === "stopping" ? "Stopping…" : "■ Stop Run"}
            </Button>
            <Button disabled={state !== "idle"} onClick={() => setNote("")}>
              Skip…
            </Button>
            <span className="ml-auto flex items-center gap-(--gap-group)">
              {!complete && <span className="text-(length:--type-label) text-(--text-muted)">Answer every question to send.</span>}
              <Button type="submit" variant="primary" pending={state === "sending"} disabled={!complete || state !== "idle"}>
                {state === "sending" ? "Sending…" : "Send answers"}
              </Button>
            </span>
          </DialogFooter>
        ) : (
          <div className="-mx-(--pad-dialog) space-y-(--gap) border-t border-(--border-subtle) bg-(--surface-raised) px-(--pad-dialog) py-(--pad-row)">
            <label className="block text-(length:--type-dense) text-(--text-muted)">
              Skip without answering. Claude is told you declined and uses its best judgement.
              <Textarea
                autoFocus
                rows={2}
                value={note}
                disabled={state !== "idle"}
                onChange={e => setNote(e.target.value)}
                placeholder="A note for Claude (optional), such as “don’t merge, wait for QA”"
                className={TEXT_AREA}
              />
            </label>
            <div className="flex items-center justify-end gap-(--gap)">
              <Button disabled={state !== "idle"} onClick={() => setNote(null)}>
                Back to answering
              </Button>
              <Button
                variant="primary"
                pending={state === "skipping"}
                disabled={state !== "idle"}
                onClick={() => void act("skipping", () => api.skipQuestion(question.id, note))}
              >
                {state === "skipping" ? "Skipping…" : "Skip question"}
              </Button>
            </div>
          </div>
        )}
      </form>
    </>
  );
}

/** One option to pick: a sunken row, outlined in the neutral selection colour once picked, never amber. */
const OPTION =
  "flex cursor-pointer items-start gap-(--gap-group) rounded-(--corner-control) border border-(--border-subtle) bg-(--surface-sunken) px-(--pad-row) py-(--gap) hover:border-(--border-strong) has-checked:border-(--selection-outline) has-checked:bg-(--selection-fill)";

/** One question: its header chip and text, its options as radio buttons or checkboxes, and Other. Nothing starts picked. */
function ChoiceField(props: { index: number; choice: Choice; pick: Selection; onChange: (change: (pick: Selection) => Selection) => void; disabled: boolean }) {
  const { index, choice, pick, onChange, disabled } = props;
  const type = choice.multiSelect ? "checkbox" : "radio";
  const name = `choice-${index}`;
  const toggle = (label: string, on: boolean) =>
    onChange(p =>
      choice.multiSelect
        ? { ...p, labels: on ? [...p.labels, label] : p.labels.filter(l => l !== label) }
        : { ...p, labels: on ? [label] : [], other: false },
    );
  const toggleOther = (on: boolean) => onChange(p => (choice.multiSelect ? { ...p, other: on } : { ...p, labels: [], other: on }));

  return (
    <fieldset className="space-y-(--gap) disabled:opacity-(--action-disabled-opacity)" disabled={disabled}>
      <legend className="mb-(--gap) space-y-(--gap-tight)">
        {choice.header && (
          <span className="inline-block rounded-(--corner-tag) border border-(--border-subtle) bg-(--surface-raised) px-(--gap) py-px text-(length:--type-label) font-semibold text-(--text-muted)">
            {choice.header}
          </span>
        )}
        <span className="block font-semibold text-(--text)">{choice.question}</span>
        {choice.multiSelect && <span className="block text-(length:--type-label) text-(--text-muted)">Pick one or more</span>}
      </legend>
      {choice.options.map(option => (
        <label key={option.label} className={OPTION}>
          <input
            type={type}
            name={name}
            checked={pick.labels.includes(option.label)}
            onChange={e => toggle(option.label, e.target.checked)}
            className={cn(CHECK, "mt-0.5")}
          />
          <span className="min-w-0">
            <span className="block text-(--text)">{option.label}</span>
            {option.description && <span className="block text-(length:--type-dense) text-(--text-muted)">{option.description}</span>}
          </span>
        </label>
      ))}
      <label className={cn(OPTION, "border-dashed")}>
        <input type={type} name={name} checked={pick.other} onChange={e => toggleOther(e.target.checked)} className={cn(CHECK, "mt-0.5")} />
        <span className="min-w-0 flex-1">
          <span className="block text-(--text-muted)">Other…</span>
          {pick.other && (
            <Input
              autoFocus
              value={pick.otherText}
              onChange={e => onChange(p => ({ ...p, otherText: e.target.value }))}
              placeholder="Your answer"
              aria-label={`Other answer to ${choice.question}`}
              className={CONTROL}
            />
          )}
        </span>
      </label>
    </fieldset>
  );
}

/** The tail of the asking Run's Transcript, collapsed until the user opens it, and only loaded then. */
function RecentOutputToggle({ runId }: { runId: number }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="rounded-(--corner-control) border border-(--border-subtle)" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary
        className={cn(
          "cursor-pointer rounded-(--corner-control) px-(--pad-row) py-(--gap) text-(length:--type-label) font-semibold text-(--text-muted) hover:text-(--text)",
          focusRing,
        )}
      >
        Recent output
      </summary>
      {open && <RecentOutput runId={runId} />}
    </details>
  );
}
