import { useEffect, useId, useState, type CSSProperties } from "react";
import {
  checkBucketEmpty,
  checkMove,
  checkPipelineDeletion,
  checkPrompt,
  checkEnabled,
  DEFAULT_PROMPT_OPTIONS,
  PROMPT_TOKEN,
  repoLabel,
} from "../../server/board.ts";
import { TRACKER_NAMES, type Tracker } from "../../server/tracker.ts";
import { api, type BoardWorkItem, type Bucket, type BucketInput, type Pipeline, type ProjectState, type PromptOptions, type WorkItem } from "../api.ts";
import { useBoardInteraction } from "../board-state.ts";
import { effortsFor, offeredModel, useModels } from "../models.ts";
import { AllowlistEditor } from "./AllowlistEditor.tsx";
import { AllowlistReview } from "./AllowlistReview.tsx";
import { CopyDialog } from "./CopyDialog.tsx";
import { StateSelect, stateWarning } from "./StateSelect.tsx";
import { WorkItemCard } from "./WorkItemCard.tsx";
import { Hint } from "./Hint.tsx";
import { ActionWithReason, Reason } from "./ds/ActionWithReason.tsx";
import { Button } from "./ds/Button.tsx";
import { useConfirm } from "./ds/Confirm.tsx";
import { focusRing } from "./ds/focus.ts";
import { Lamp } from "./ds/Status.tsx";

type PipelineRowProps = {
  pipeline: Pipeline;
  pipelines: Pipeline[];
  /** Whether the viewer has folded the swimlane down to its Buckets' names, counts and Run lamps. */
  collapsed: boolean;
  onCollapse: (collapsed: boolean) => void;
  onMove: (item: WorkItem, bucketId: number) => void;
  onError: (message: string) => void;
  /** The user made a copy of the Pipeline, with this ID. */
  onCopied: (id: number) => void;
};

/**
 * One Pipeline as a swimlane (ADR 0012): a sticky header, then its Buckets side by side. Its heading is a button that
 * collapses the lane to one line, which still shows each Bucket's name, its count and a lamp per Run.
 */
export function PipelineRow({ pipeline, pipelines, collapsed, onCollapse, onMove, onError, onCopied }: PipelineRowProps) {
  const [adding, setAdding] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [ask, confirmation] = useConfirm();
  const bodyId = useId();
  const notDeletable = checkPipelineDeletion(pipeline);
  const run = (action: Promise<unknown>) => action.catch(e => onError((e as Error).message));

  return (
    <section id={`pipeline-${pipeline.id}`} aria-label={pipeline.name} className="border-b border-(--border-subtle)">
      <header className="sticky top-0 z-10 flex min-h-(--header-height) flex-wrap items-center gap-x-(--gap-loose) gap-y-(--gap) border-b border-(--border-subtle) bg-(--surface) px-(--pad-panel) py-(--gap)">
        <h2 className="text-(length:--type-body) font-semibold text-(--text)">
          <button
            onClick={() => onCollapse(!collapsed)}
            aria-expanded={!collapsed}
            aria-controls={collapsed ? undefined : bodyId}
            className={`flex items-center gap-(--gap) rounded-(--corner-control) hover:text-(--text) ${focusRing}`}
          >
            <span aria-hidden className="w-(--caret-width) text-(--text-muted)">
              {collapsed ? "▸" : "▾"}
            </span>
            {pipeline.name}
          </button>
        </h2>
        <span className="truncate font-(family-name:--typeface-code) text-(length:--type-mono) text-(--text-faint)">{repoLabel(pipeline)}</span>
        {collapsed ? (
          <CollapsedBuckets pipeline={pipeline} />
        ) : (
          <span className="ml-auto flex flex-wrap items-center gap-(--gap)">
            <Button onClick={() => setAdding(true)} disabled={adding} size="small">
              Add Bucket
            </Button>
            <Hint text="Copy this Pipeline onto any Repo Binding">
              <Button onClick={() => setCopyOpen(true)} size="small">
                Copy
              </Button>
            </Hint>
            <ActionWithReason reason={notDeletable} hint="Delete this Pipeline">
              <Button
                onClick={async () =>
                  (await ask({
                    question: `Delete the Pipeline ${pipeline.name}?`,
                    action: "Delete Pipeline",
                  })) && run(api.deletePipeline(pipeline.id))
                }
                aria-label={`Delete Pipeline ${pipeline.name}`}
                disabled={!!notDeletable}
                variant="danger"
                size="small"
              >
                Delete Pipeline
              </Button>
            </ActionWithReason>
          </span>
        )}
      </header>
      {confirmation}
      {copyOpen && (
        <CopyDialog
          pipeline={pipeline}
          onCopied={id => {
            setCopyOpen(false);
            onCopied(id);
          }}
          onClose={() => setCopyOpen(false)}
        />
      )}
      {!collapsed && (
        <div id={bodyId} className="flex items-start overflow-x-auto px-(--pad-panel) py-(--pad-row)">
          {pipeline.buckets.map((b, i) => (
            <div key={b.id} className="flex shrink-0 items-start">
              {i > 0 && <Handoff />}
              <BucketView bucket={b} index={i} pipeline={pipeline} pipelines={pipelines} onMove={onMove} run={run} />
            </div>
          ))}
          {adding && (
            <div
              className={`w-72 shrink-0 rounded-(--corner-panel) border border-(--border-subtle) bg-(--surface-raised) p-(--pad-row) ${pipeline.buckets.length ? "ml-(--gap)" : ""}`}
            >
              <BucketEditor
                pipelineId={pipeline.id}
                tracker={pipeline.tracker}
                initial={{ name: "", prompt: null, ...DEFAULT_PROMPT_OPTIONS }}
                onSave={async input => {
                  await api.addBucket(pipeline.id, input);
                  setAdding(false);
                }}
                onCancel={() => setAdding(false)}
              />
            </div>
          )}
          {pipeline.buckets.length === 0 && !adding && (
            <p className="py-(--pad-row) text-(length:--type-dense) text-(--text-muted)">
              No Buckets yet. Add the first one; Work Items enter the Pipeline there.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** A collapsed swimlane's Buckets in one line: each one's name and count, and a lamp named by each of its Runs' status. */
function CollapsedBuckets({ pipeline }: { pipeline: Pipeline }) {
  return (
    <ul className="ml-auto flex flex-wrap items-center gap-x-(--gap-loose) gap-y-(--gap-tight) text-(length:--type-label) text-(--text-muted)">
      {pipeline.buckets.map((b, i) => (
        <li key={b.id} className="flex items-center gap-(--gap-tight)">
          {i > 0 && (
            <span aria-hidden className="mr-(--gap) text-(--text-faint)">
              ›
            </span>
          )}
          <span className="text-(--text)">{b.name}</span> <span className="font-(family-name:--typeface-code)">{b.workItems.length}</span>
          {b.workItems.map(w => w.run && <Lamp key={w.id} status={`run:${w.run.status}`} label />)}
        </li>
      ))}
    </ul>
  );
}

/** The arrow between two Buckets: Work Items move left to right. */
function Handoff() {
  return (
    <div
      aria-hidden
      className="flex w-(--handoff-width) shrink-0 justify-center pt-(--pad-row) font-(family-name:--typeface-code) text-(length:--type-dense) text-(--text-faint)"
    >
      ›
    </div>
  );
}

// A Bucket that can't accept Work Items yet is taped off.
const HATCHED: CSSProperties = {
  background: "repeating-linear-gradient(-45deg, var(--surface-sunken) 0 9px, var(--surface) 9px 18px)",
};

function BucketView(props: {
  bucket: Bucket;
  index: number;
  pipeline: Pipeline;
  pipelines: Pipeline[];
  onMove: PipelineRowProps["onMove"];
  run: (action: Promise<unknown>) => void;
}) {
  const { bucket, index, pipeline, run } = props;
  const board = useBoardInteraction();
  const [editing, setEditing] = useState(false);
  const [allowlistOpen, setAllowlistOpen] = useState(false);
  const [ask, confirmation] = useConfirm();
  const dragging = board?.dragging;
  const blocked = dragging ? checkMove(props.pipelines, dragging, bucket.id) : null;
  const notEmpty = checkBucketEmpty(bucket);
  const last = index === pipeline.buckets.length - 1;
  const next = pipeline.buckets[index + 1];
  const disabled = !!checkEnabled(bucket);
  const quiet = `text-left hover:text-(--text) ${focusRing}`;

  return (
    <div
      role="group"
      aria-label={bucket.name}
      onDragOver={e => e.preventDefault()} // accept every drop, so a blocked one can say why
      onDrop={e => {
        e.preventDefault();
        if (dragging) props.onMove(dragging, bucket.id);
        board?.setDragging(null);
      }}
      style={disabled ? HATCHED : undefined}
      className={`flex max-h-[70vh] min-h-40 w-72 flex-col overflow-y-auto rounded-(--corner-panel) border border-(--border-subtle) bg-(--surface-sunken) transition ${
        !dragging ? "" : blocked ? "opacity-35" : "outline-2 outline-offset-2 outline-(--selection-outline)"
      }`}
    >
      {editing ? (
        <div className="border-b border-(--border-subtle) p-(--pad-row)">
          <BucketEditor
            pipelineId={pipeline.id}
            tracker={pipeline.tracker}
            initial={bucket}
            kindFixed
            onSave={async input => {
              await api.updateBucket(bucket.id, input);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        </div>
      ) : (
        <>
          {/* The Bucket's name stays in view while its strips scroll under it. */}
          <div className="sticky top-0 z-[1] flex min-h-(--row-height) items-center gap-(--gap) border-b border-(--border-subtle) bg-(--surface-sunken) px-(--pad-row)">
            <Hint text={bucket.kind === "prompt" ? "Prompt Bucket: runs Claude" : `Status Bucket: sets the state in ${TRACKER_NAMES[pipeline.tracker]}`}>
              <span className="text-(length:--type-dense) text-(--text-muted)">{bucket.kind === "prompt" ? "✦" : "◆"}</span>
            </Hint>
            <Hint text={bucket.kind === "prompt" ? "Edit name and Prompt" : "Edit name and state"}>
              <button
                onClick={() => setEditing(true)}
                className={`truncate text-(length:--type-dense) font-semibold text-(--text) ${focusRing} rounded-(--corner-tag)`}
              >
                {bucket.name}
              </button>
            </Hint>
            <span className="ml-auto font-(family-name:--typeface-code) text-(length:--type-mono) text-(--text-muted)">{bucket.workItems.length}</span>
          </div>
          <div className="space-y-(--gap-tight) border-b border-(--border-subtle) px-(--pad-row) py-(--gap) text-(length:--type-label) text-(--text-muted)">
            {bucket.kind === "status" ? (
              <button onClick={() => setEditing(true)} className={quiet}>
                Sets the state to <span className="font-(family-name:--typeface-code) text-(--text)">{bucket.state}</span> in {TRACKER_NAMES[pipeline.tracker]}
              </button>
            ) : bucket.prompt !== null ? (
              <button onClick={() => setEditing(true)} className={`line-clamp-2 font-(family-name:--typeface-code) ${quiet}`}>
                {bucket.prompt}
              </button>
            ) : (
              <button onClick={() => setEditing(true)} className={`text-(--text) underline-offset-2 hover:underline ${quiet}`}>
                ⚠ No Prompt. Write one to enable this Bucket.
              </button>
            )}
            {bucket.kind === "prompt" && <OptionsSummary options={bucket} tracker={pipeline.tracker} />}
            {bucket.kind === "prompt" && bucket.review && <AllowlistReview bucket={{ ...bucket, review: bucket.review }} run={run} />}
            {bucket.kind === "prompt" && !bucket.review && (
              <>
                <Hint text="Tools its Runs may use without asking">
                  <button
                    onClick={() => setAllowlistOpen(o => !o)}
                    aria-expanded={allowlistOpen}
                    className={`block font-(family-name:--typeface-code) ${quiet}`}
                  >
                    {allowlistOpen ? "▾" : "▸"} Allowlist · {bucket.allowlist.length}
                  </button>
                </Hint>
                {allowlistOpen && <AllowlistEditor patterns={bucket.allowlist} save={patterns => run(api.saveAllowlist(bucket.id, patterns))} />}
              </>
            )}
            <div className="flex items-center gap-(--gap-tight) pt-(--gap-tight)">
              <BucketControl label="◀" hint="Move left" reason={notEmpty} disabled={index === 0} onClick={() => run(api.reorderBucket(bucket.id, index - 1))} />
              <BucketControl label="▶" hint="Move right" reason={notEmpty} disabled={last} onClick={() => run(api.reorderBucket(bucket.id, index + 1))} />
              <span className="ml-auto">
                <BucketControl
                  label="Delete"
                  hint="Delete this Bucket"
                  reason={notEmpty}
                  onClick={async () =>
                    (await ask({
                      question: `Delete the Bucket ${bucket.name}?`,
                      action: "Delete Bucket",
                    })) && run(api.deleteBucket(bucket.id))
                  }
                />
                {confirmation}
              </span>
            </div>
            {/* The three controls share one reason, so it's written once below them. */}
            {notEmpty && (
              <p className="leading-snug">
                <Reason>{notEmpty}</Reason>
              </p>
            )}
          </div>
        </>
      )}
      <div className="flex-1 space-y-(--gap-group) p-(--gap)">
        {/* Tooltips don't show mid-drag, so a blocked drop says why in the Bucket itself. */}
        {blocked && <p className="px-(--gap-tight) text-(length:--type-label) text-(--text)">{blocked}</p>}
        {bucket.workItems.map(item => (
          <div key={item.id} className="space-y-(--gap-tight)">
            <WorkItemCard item={item} />
            {next && <MoveToNext item={item} next={next} pipelines={props.pipelines} onMove={props.onMove} />}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Moves the Work Item on to the next Bucket, as dropping it there does (ADR 0012), or says as text why it can't go yet.
 * It sits under the strip, not on it, so a click on the strip still opens it.
 */
function MoveToNext({ item, next, pipelines, onMove }: { item: BoardWorkItem; next: Bucket; pipelines: Pipeline[]; onMove: PipelineRowProps["onMove"] }) {
  const reason = checkMove(pipelines, item, next.id);
  return (
    <div className="pl-(--gap) text-(length:--type-label)">
      <ActionWithReason reason={reason}>
        <Button onClick={() => onMove(item, next.id)} disabled={!!reason} variant="ghost" size="small">
          {`Move to ${next.name}`}
        </Button>
      </ActionWithReason>
    </div>
  );
}

/**
 * The Prompt Bucket's options that differ from the defaults, in one line; nothing when there are none. Its model shows by
 * name, with a warning once the models have loaded without it.
 */
function OptionsSummary({ options, tracker }: { options: PromptOptions; tracker: Tracker }) {
  const { models } = useModels();
  const offered = offeredModel(models, options.model);
  const notOffered = !!options.model && !!models && !offered;
  const parts = [
    options.model && (offered?.displayName ?? options.model),
    options.effort && `${options.effort} effort`,
    options.postResult && `posts results to ${TRACKER_NAMES[tracker]}`,
  ].filter(Boolean);
  if (!parts.length) return null;
  return (
    <p className="font-(family-name:--typeface-code)">
      {notOffered && (
        <Hint text={`This Instance's Claude Code doesn't offer ${options.model}, so its Runs may fail.`}>
          <span className="text-(--text)">⚠ </span>
        </Hint>
      )}
      {parts.join(" · ")}
    </p>
  );
}

/** A Bucket control, disabled with its tooltip saying why while `reason` is set, or when `disabled` (as at either end). */
function BucketControl(props: { label: string; hint: string; reason: string | null; disabled?: boolean; onClick: () => void }) {
  const button = (
    <Button onClick={props.onClick} disabled={!!props.reason || props.disabled} variant="ghost" size="small">
      {props.label}
    </Button>
  );
  return <Hint text={props.reason ?? props.hint}>{button}</Hint>;
}

/** A form field in a Bucket's editor. */
const FIELD_BOX = `w-full min-w-0 rounded-(--corner-control) border border-(--border-subtle) bg-(--surface-sunken) px-(--gap) text-(length:--type-label) text-(--text) placeholder:text-(--text-faint) disabled:opacity-(--action-disabled-opacity) ${focusRing}`;
const FIELD = `h-(--row-height) ${FIELD_BOX}`;

/** The States a Status Bucket in the Pipeline can set, loaded once `pipelineId` is given. */
function useProjectStates(pipelineId: number | null) {
  const [states, setStates] = useState<ProjectState[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (pipelineId === null || states) return;
    api.pipelineStates(pipelineId).then(setStates, e => setError((e as Error).message));
  }, [pipelineId, states]);
  return { states, error };
}

/**
 * Name and Prompt of a Prompt Bucket, or name and state of a Status Bucket. A new Bucket can be either kind; an existing
 * one (`kindFixed`) keeps its kind. Prompt Tokens are checked as you type; the server checks again on save.
 */
function BucketEditor(props: {
  pipelineId: number;
  /** The Pipeline's Tracker, where its Status Buckets set States and its Prompt Buckets post their results. */
  tracker: Tracker;
  initial: BucketInput;
  kindFixed?: boolean;
  onSave: (input: BucketInput) => Promise<void>;
  onCancel: () => void;
}) {
  const { initial } = props;
  const [kind, setKind] = useState<Bucket["kind"]>("state" in initial ? "status" : "prompt");
  const [name, setName] = useState(initial.name);
  const [prompt, setPrompt] = useState(("prompt" in initial && initial.prompt) || "");
  const [state, setState] = useState("state" in initial ? initial.state : "");
  const [options, setOptions] = useState<PromptOptions>(
    "state" in initial
      ? DEFAULT_PROMPT_OPTIONS
      : {
          model: initial.model,
          effort: initial.effort,
          postResult: initial.postResult,
        },
  );
  const [error, setError] = useState<string | null>(null);
  const projectStates = useProjectStates(kind === "status" ? props.pipelineId : null);
  const tokenError = kind === "prompt" ? checkPrompt(prompt) : null;
  const warning = stateWarning(projectStates.states, state);
  const shownError = tokenError ?? projectStates.error ?? error;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      await props.onSave(kind === "prompt" ? { name, prompt: prompt.trim() || null, ...options } : { name, state });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form onSubmit={save} className="space-y-(--gap)">
      {!props.kindFixed && (
        <div className="flex gap-(--gap-tight) text-(length:--type-label)" role="radiogroup" aria-label="Kind of Bucket">
          {(["prompt", "status"] as const).map(k => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              onClick={() => setKind(k)}
              className={`flex-1 rounded-(--corner-control) px-(--gap) py-(--gap-tight) ${focusRing} ${kind === k ? "bg-(--selection-fill) text-(--text) ring-1 ring-(--border-strong)" : "text-(--text-muted) hover:text-(--text)"}`}
            >
              {k === "prompt" ? "✦ Prompt Bucket" : "◆ Status Bucket"}
            </button>
          ))}
        </div>
      )}
      <input autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="Bucket name" aria-label="Bucket name" className={FIELD} />
      {kind === "prompt" ? (
        <>
          <PromptFields prompt={prompt} setPrompt={setPrompt} />
          <OptionFields options={options} setOptions={setOptions} tracker={props.tracker} />
        </>
      ) : (
        <>
          <StateSelect
            states={projectStates.states}
            value={state}
            onChange={picked => {
              setState(picked);
              if (!name.trim()) setName(picked);
            }}
            label="State"
            className={FIELD}
          />
          <p className="text-(length:--type-label) text-(--text-muted)">
            Moving a Work Item in sets this state in {TRACKER_NAMES[props.tracker]}. The Bucket runs no Prompt.
          </p>
          {warning && <p className="text-(length:--type-label) text-(--text)">⚠ {warning}</p>}
        </>
      )}
      {shownError && <p className="text-(length:--type-label) text-(--error-text)">{shownError}</p>}
      <div className="flex items-center gap-(--gap)">
        <Button type="submit" disabled={!!tokenError || !name.trim() || (kind === "status" && !state)} variant="primary" size="small">
          Save
        </Button>
        <Button onClick={props.onCancel} variant="ghost" size="small">
          Cancel
        </Button>
      </div>
    </form>
  );
}

/**
 * The model and effort a Prompt Bucket's Runs use, and whether they post their results to the Pipeline's Tracker. The models are
 * the ones this Instance's Claude Code offers, plus the Bucket's saved one while it's still chosen, if Claude Code no
 * longer offers it: once the user picks another, it's gone. The efforts are the chosen model's; picking a model without the chosen effort resets it to the default.
 */
function OptionFields({ options, setOptions, tracker }: { options: PromptOptions; setOptions: (options: PromptOptions) => void; tracker: Tracker }) {
  const { models, error, retry } = useModels();
  const offered = offeredModel(models, options.model);
  const efforts = effortsFor(models, options.model);
  const kept = options.model !== null && !offered ? options.model : null; // the saved model, not (or not yet known to be) offered
  const noEffort = !!offered && !offered.efforts.length;

  function pickModel(value: string) {
    const model = value || null;
    const allowed = effortsFor(models, model);
    setOptions({
      ...options,
      model,
      effort: options.effort && allowed.includes(options.effort) ? options.effort : null,
    });
  }

  const effortSelect = (
    <select
      value={options.effort ?? ""}
      onChange={e =>
        setOptions({
          ...options,
          effort: (e.target.value || null) as PromptOptions["effort"],
        })
      }
      aria-label="Effort"
      disabled={noEffort}
      className={FIELD}
    >
      <option value="">{noEffort ? "No effort setting" : "Effort (default)"}</option>
      {efforts.map(e => (
        <option key={e} value={e}>
          {e}
        </option>
      ))}
    </select>
  );

  return (
    <>
      <div className="flex gap-(--gap)">
        <Hint text={offered?.description ?? "The Claude model its Runs use. Default uses Claude Code's."}>
          <select value={options.model ?? ""} onChange={e => pickModel(e.target.value)} aria-label="Model" disabled={!models && !error} className={FIELD}>
            {!models && !error ? (
              <option value={options.model ?? ""}>Loading models…</option>
            ) : (
              <>
                {kept !== null && (
                  <option value={kept}>
                    {kept}
                    {models ? " (not offered by this Instance)" : ""}
                  </option>
                )}
                {models ? (
                  models.map(m => (
                    <option key={m.value ?? ""} value={m.value ?? ""}>
                      {m.displayName}
                    </option>
                  ))
                ) : (
                  <option value="">Default</option>
                )}
              </>
            )}
          </select>
        </Hint>
        {/* With no effort setting the select already reads "No effort setting", so its reason needs no text beside it. */}
        <Hint text={noEffort ? `${offered.displayName} has no effort setting.` : "The effort its Runs use. Default uses Claude Code's."}>{effortSelect}</Hint>
      </div>
      {offered && <p className="text-(length:--type-label) text-(--text-muted)">{offered.description}</p>}
      {error && (
        <p className="text-(length:--type-label) text-(--error-text)">
          {error}{" "}
          <button type="button" onClick={retry} className={`underline hover:text-(--text) ${focusRing}`}>
            Retry
          </button>
        </p>
      )}
      <label className="flex items-start gap-(--gap) text-(length:--type-label) text-(--text-muted)">
        <input
          type="checkbox"
          className={`mt-(--gap-tight) accent-(--text) ${focusRing}`}
          checked={options.postResult}
          onChange={e => setOptions({ ...options, postResult: e.target.checked })}
        />
        Post each finished Run's result as a comment on the Work Item in {TRACKER_NAMES[tracker]}
      </label>
    </>
  );
}

function PromptFields({ prompt, setPrompt }: { prompt: string; setPrompt: (prompt: string) => void }) {
  return (
    <>
      <textarea
        value={prompt}
        onChange={e => setPrompt(e.target.value)}
        rows={5}
        placeholder={`Prompt, e.g. "Implement ${PROMPT_TOKEN} test-first."`}
        aria-label="Prompt"
        className={`${FIELD_BOX} py-(--gap) font-(family-name:--typeface-code)`}
      />
      <p className="text-(length:--type-label) text-(--text-muted)">
        <code className="font-(family-name:--typeface-code) text-(--text)">{PROMPT_TOKEN}</code> becomes the Work Item's URL. Without a Prompt, the Bucket
        accepts no Work Items.
      </p>
    </>
  );
}
