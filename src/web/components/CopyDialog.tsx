// The Copy dialog: names the copy of a Pipeline, picks its Repo Binding and its Status Buckets' States, then makes it.
import { useEffect, useState } from "react";
import { repoLabel } from "../../server/board.ts";
import { api, type Pipeline, type RepoBinding } from "../api.ts";
import { copyBlocked, prefillStates, startCopy, unpickedStates, type TargetStates } from "../copy-dialog.ts";
import { ActionWithReason } from "./ds/ActionWithReason.tsx";
import { Button } from "./ds/Button.tsx";
import { CONTROL, DIALOG_BODY, DIALOG_TITLE, DialogFooter, DialogHeader, NOTE } from "./ds/DialogParts.tsx";
import { ErrorBox } from "./ds/ErrorBox.tsx";
import { Field } from "./form.tsx";
import { RepoBindingSelect } from "./RepoBindingSelect.tsx";
import { StateSelect, stateWarning } from "./StateSelect.tsx";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog.tsx";
import { Input } from "@/components/ui/input.tsx";

/** Copies `pipeline`, then calls `onCopied` with the copy's ID; `onClose` closes the dialog without copying. */
export function CopyDialog({ pipeline, onCopied, onClose }: { pipeline: Pipeline; onCopied: (id: number) => void; onClose: () => void }) {
  const [form, setForm] = useState(() => startCopy(pipeline));
  const [copying, setCopying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bindings, setBindings] = useState<RepoBinding[] | null>(null);
  const [target, setTarget] = useState<TargetStates>(null);
  const blocked = copyBlocked(pipeline, form, target);
  const elsewhere = form.repoBindingId !== pipeline.repoBindingId;
  const statusBuckets = pipeline.buckets.filter(b => b.kind === "status");
  const offered = target && "states" in target ? target.states : null;
  const needed = new Set(unpickedStates(pipeline, form.states).map(b => b.id));

  useEffect(() => {
    api.repoBindings().then(setBindings, e => setError((e as Error).message));
  }, []);

  // Each Repo Binding's States are read afresh, pre-filling each Status Bucket with the same-named one.
  useEffect(() => {
    if (!statusBuckets.length) return;
    let current = true;
    setTarget(null);
    api.repoBindingStates(form.repoBindingId).then(
      states => {
        if (!current) return;
        setTarget({ states });
        setForm(form => ({ ...form, states: prefillStates(pipeline, states) }));
      },
      e => current && setTarget({ error: (e as Error).message }),
    );
    return () => {
      current = false;
    };
  }, [form.repoBindingId]);

  const pickState = (bucketId: number, state: string) => setForm({ ...form, states: { ...form.states, [bucketId]: state } });

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    setCopying(true);
    setError(null);
    try {
      const { id } = await api.copyPipeline(pipeline.id, form);
      onCopied(id);
    } catch (err) {
      setError((err as Error).message);
      setCopying(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-w-lg font-(family-name:--typeface-body) text-(length:--type-body)">
        <form onSubmit={confirm}>
          <DialogHeader>
            <DialogTitle className={DIALOG_TITLE}>Copy {pipeline.name}</DialogTitle>
          </DialogHeader>
          <div className={DIALOG_BODY}>
            <Field label="Name">
              <Input autoFocus value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className={CONTROL} />
            </Field>
            <Field label="Repo Binding">
              <RepoBindingSelect
                bindings={bindings}
                value={form.repoBindingId}
                onChange={repoBindingId => setForm({ ...form, repoBindingId, states: {} })}
                loadingLabel={repoLabel(pipeline)}
              />
            </Field>
            {statusBuckets.map(bucket => {
              const warning = stateWarning(offered, form.states[bucket.id]);
              return (
                <Field
                  key={bucket.id}
                  label={`${bucket.name}: sets ${bucket.state}`}
                  hint={
                    offered && needed.has(bucket.id) ? (
                      <span className="text-(--text-warning)">The copy's project has no State named {bucket.state}. Pick one.</span>
                    ) : (
                      warning && <span className="text-(--text-warning)">⚠ {warning}</span>
                    )
                  }
                >
                  <StateSelect
                    states={offered}
                    value={form.states[bucket.id] ?? ""}
                    onChange={state => pickState(bucket.id, state)}
                    label={`State for ${bucket.name}`}
                    disabled={!!target && "error" in target}
                    className={CONTROL}
                  />
                </Field>
              );
            })}
            {target && "error" in target && <ErrorBox>{target.error}</ErrorBox>}
            <p className={NOTE}>
              The copy gets every Bucket with its Prompt, options and Allowlist. It starts out empty: no Work Items or Runs come along.
              {elsewhere && " On another Repo Binding, each Prompt's Allowlist awaits your review again, alongside what Claude proposes for that repository."}
            </p>
            {error && <ErrorBox>{error}</ErrorBox>}
          </div>
          <DialogFooter>
            <Button onClick={onClose}>Cancel</Button>
            <ActionWithReason reason={blocked}>
              <Button type="submit" variant="primary" pending={copying} disabled={!!blocked}>
                Copy
              </Button>
            </ActionWithReason>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
