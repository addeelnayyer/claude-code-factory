import { useEffect, useState } from "react";
import { TRACKER_NAMES, type Tracker } from "../../server/tracker.ts";
import { api, type RepoBinding, type RepoBindingInput } from "../api.ts";
import { Field } from "./form.tsx";
import { Button } from "./ds/Button.tsx";
import { PANEL } from "./ds/classes.ts";
import { useConfirm } from "./ds/Confirm.tsx";
import { ErrorBox } from "./ds/ErrorBox.tsx";
import { Choice, ChoiceContent, ChoiceItem, ChoiceTrigger, ChoiceValue, TextInput } from "./ds/Field.tsx";

const EMPTY: Omit<RepoBindingInput, "tracker"> = { project: "", repo: "", localPath: "", baseBranch: "main", worktreeRoot: "" };

/** What Settings offer to bind: the ADO organization's projects, and the GitHub repositories. */
type Scope = { organization: string; projects: string[]; repositories: string[] };

type RepoList =
  | { state: "no-project" }
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ok"; names: string[] };

const REPO_PROMPTS: Record<RepoList["state"], string> = {
  "no-project": "Choose a project first",
  loading: "Loading…",
  error: "Couldn't load repos",
  ok: "Choose a repo",
};

/** The options, with the current value kept selectable even if it's no longer offered. */
const withCurrent = (value: string, options: string[]) => [...new Set([value, ...options].filter(Boolean))];

// The look, as Settings': plain console panels from the design system's semantic roles (docs/design/README.md), never
// strips (ADR 0011).
const PATH = "truncate font-(family-name:--typeface-code) text-(length:--type-mono) text-(--text)";

/** Lists Repo Bindings, with a form to add one or edit the one being edited; `prefill` opens a new one for that repo. */
export function RepoBindingsView({ prefill }: { prefill?: { project: string; repo: string } }) {
  const [bindings, setBindings] = useState<RepoBinding[] | null>(null);
  const [scope, setScope] = useState<Scope>({ organization: "", projects: [], repositories: [] });
  const [editing, setEditing] = useState<RepoBinding | "new" | null>(prefill ? "new" : null);
  const [error, setError] = useState<string | null>(null);
  const [ask, confirmation] = useConfirm();

  const load = () =>
    api.repoBindings().then(
      b => {
        setBindings(b);
        setError(null);
      },
      e => setError((e as Error).message),
    );
  useEffect(() => {
    void load();
    api.settings().then(s => setScope({ organization: s.organization ?? "", projects: s.projects, repositories: s.repositories }), () => {});
  }, []);

  async function remove(b: RepoBinding) {
    const confirmed = await ask({
      question: `Delete the Repo Binding for ${b.repo}?`,
      detail: "The local clone and worktrees are left alone.",
      action: "Delete Repo Binding",
    });
    if (!confirmed) return;
    try {
      await api.deleteRepoBinding(b.id);
      if (editing !== "new" && editing?.id === b.id) setEditing(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="w-full overflow-y-auto font-(family-name:--typeface-body) text-(length:--type-body) text-(--text)">
      {confirmation}
      <div className="mx-auto max-w-3xl px-(--pad-page) py-(--pad-page)">
        {/* As tall with the button as without it, so opening the form doesn't shift the page. */}
        <div className="flex items-end gap-(--gap-group) border-b border-(--border-subtle) pb-(--pad-row)">
          <h1 className="flex min-h-(--row-height) items-end font-(family-name:--typeface-plate) text-(length:--type-plate) leading-none font-bold tracking-[0.06em] uppercase">
            Repo Bindings
          </h1>
          {editing === null && (
            <Button onClick={() => setEditing("new")} variant="primary" className="ml-auto">
              Add Repo Binding
            </Button>
          )}
        </div>
        <p className="mt-(--gap-group) text-(--text-muted)">
          Each one links an Azure DevOps repo or a GitHub repository to its clone on this machine. Work Item Folders are created under
          its worktree root, with worktrees starting from its base branch.
        </p>
        {error && <ErrorBox className="mt-(--gap-loose)">{error}</ErrorBox>}

        {editing !== null && (
          <RepoBindingForm
            key={editing === "new" ? "new" : editing.id}
            binding={editing === "new" ? null : editing}
            prefill={editing === "new" ? prefill : undefined}
            scope={scope}
            onSaved={() => {
              setEditing(null);
              // The address that opened a new one for a repo goes back to the list, so reloading doesn't open it again.
              if (prefill) history.replaceState(null, "", "#/repo-bindings");
              void load();
            }}
            onCancel={() => setEditing(null)}
          />
        )}

        {/* The empty state shows only while the form is closed. */}
        {bindings && (bindings.length > 0 || editing === null) && (
          <ul className={`mt-(--gap-section) overflow-hidden ${PANEL}`}>
            {bindings.map(b => (
              <li key={b.id} className="border-b border-(--border-subtle) px-(--pad-panel) pt-(--gap) pb-(--pad-row) last:border-b-0">
                <div className="flex min-h-(--row-height) items-center gap-(--gap)">
                  <span className="font-semibold">{b.repo}</span>
                  <span className="text-(length:--type-dense) text-(--text-muted)">{b.tracker === "github" ? TRACKER_NAMES.github : b.project}</span>
                  <span className="ml-auto flex gap-(--gap)">
                    <Button onClick={() => setEditing(b)} variant="ghost" size="small">
                      Edit
                    </Button>
                    {/* Quiet like Edit: the Confirm it opens carries the danger button. */}
                    <Button onClick={() => remove(b)} variant="ghost" size="small">
                      Delete
                    </Button>
                  </span>
                </div>
                <dl className="mt-(--gap-tight) grid grid-cols-[max-content_minmax(0,1fr)] gap-x-(--gap-loose) gap-y-(--gap-tight) text-(length:--type-label) leading-5 text-(--text-muted)">
                  <dt>Local clone</dt>
                  <dd className={PATH}>{b.localPath}</dd>
                  <dt>Base branch</dt>
                  <dd className={PATH}>{b.baseBranch}</dd>
                  <dt>Worktree root</dt>
                  <dd className={PATH}>{b.worktreeRoot}</dd>
                </dl>
              </li>
            ))}
            {bindings.length === 0 && (
              <li className="px-(--pad-panel) py-(--pad-empty) text-center text-(--text-muted)">
                No Repo Bindings yet. Add one for each repo that Pipelines will work in.
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}

function RepoBindingForm(props: {
  binding: RepoBinding | null;
  prefill?: { project: string; repo: string };
  scope: Scope;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const { projects, repositories } = props.scope;
  // A new one starts in ADO, unless only GitHub is configured.
  const startIn: Tracker = props.prefill || props.scope.organization || !repositories.length ? "ado" : "github";
  /** A new one in the Tracker starts in its first project: ADO's first in Settings; a GitHub repository is chosen as its own. */
  const firstProject = (tracker: Tracker) => (tracker === "ado" ? (projects[0] ?? "") : "");
  const [form, setForm] = useState<RepoBindingInput>(props.binding ?? { ...EMPTY, tracker: startIn, project: firstProject(startIn), ...props.prefill });
  const trackers = (["ado", "github"] as const).filter(
    t => t === form.tracker || (t === "ado" ? !!props.scope.organization : repositories.length > 0),
  );
  const [repos, setRepos] = useState<RepoList>({ state: "loading" });
  const [status, setStatus] = useState<{ saving: boolean; error: string | null }>({ saving: false, error: null });
  const set = (key: keyof RepoBindingInput, value: string) => setForm(f => ({ ...f, [key]: value }));

  // An ADO repo list follows the chosen project.
  useEffect(() => {
    if (form.tracker !== "ado") return;
    if (!form.project) return setRepos({ state: "no-project" });
    setRepos({ state: "loading" });
    let current = true;
    api.adoRepos(form.project).then(
      r => current && setRepos({ state: "ok", names: r.map(repo => repo.name) }),
      e => current && setRepos({ state: "error", message: (e as Error).message }),
    );
    return () => {
      current = false;
    };
  }, [form.tracker, form.project]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setStatus({ saving: true, error: null });
    try {
      await (props.binding ? api.updateRepoBinding(props.binding.id, form) : api.createRepoBinding(form));
      props.onSaved();
    } catch (err) {
      setStatus({ saving: false, error: (err as Error).message });
    }
  }

  const projectOptions = withCurrent(form.project, projects);
  const repoOptions = withCurrent(form.repo, repos.state === "ok" ? repos.names : []);
  const repositoryOptions = withCurrent(form.repo, repositories);
  const github = form.tracker === "github";

  return (
    <form onSubmit={save} className={`mt-(--gap-section) ${PANEL}`}>
      <div className="space-y-(--gap-field) p-(--pad-section)">
        <h2 className="text-(length:--type-heading) leading-7 font-semibold">{props.binding ? `Edit ${props.binding.repo}` : "New Repo Binding"}</h2>
        {projects.length === 0 && repositories.length === 0 && !props.binding && (
          <p className="text-(--text-muted)">
            Add your Azure DevOps projects or GitHub repositories in{" "}
            <a href="#/settings" className="text-(--text) underline">
              Settings
            </a>{" "}
            first.
          </p>
        )}
        {trackers.length > 1 && !props.binding && (
          <Field label="Tracker">
            <Choice
              value={form.tracker}
              onValueChange={v => {
                const tracker = v as Tracker;
                setForm(f => ({ ...f, tracker, project: firstProject(tracker), repo: "" }));
              }}
            >
              <ChoiceTrigger>
                <ChoiceValue />
              </ChoiceTrigger>
              <ChoiceContent>
                {trackers.map(t => (
                  <ChoiceItem key={t} value={t}>
                    {TRACKER_NAMES[t]}
                  </ChoiceItem>
                ))}
              </ChoiceContent>
            </Choice>
          </Field>
        )}
        {github ? (
          <Field label="Repository" hint="One of the GitHub repositories in Settings.">
            <Choice value={form.repo} onValueChange={v => setForm(f => ({ ...f, project: v, repo: v }))}>
              <ChoiceTrigger>
                <ChoiceValue placeholder="Choose a repository" />
              </ChoiceTrigger>
              <ChoiceContent>
                {repositoryOptions.map(r => (
                  <ChoiceItem key={r} value={r}>
                    {r}
                  </ChoiceItem>
                ))}
              </ChoiceContent>
            </Choice>
          </Field>
        ) : (
          <div className="grid grid-cols-2 gap-(--gap-loose)">
            <Field label="Project">
              <Choice value={form.project} onValueChange={v => setForm(f => ({ ...f, project: v, repo: "" }))}>
                <ChoiceTrigger>
                  <ChoiceValue />
                </ChoiceTrigger>
                <ChoiceContent>
                  {projectOptions.map(p => (
                    <ChoiceItem key={p} value={p}>
                      {p}
                    </ChoiceItem>
                  ))}
                </ChoiceContent>
              </Choice>
            </Field>
            <Field label="Repo">
              <Choice value={form.repo} onValueChange={v => set("repo", v)} disabled={repos.state !== "ok"}>
                <ChoiceTrigger>
                  <ChoiceValue placeholder={REPO_PROMPTS[repos.state]} />
                </ChoiceTrigger>
                <ChoiceContent>
                  {repoOptions.map(r => (
                    <ChoiceItem key={r} value={r}>
                      {r}
                    </ChoiceItem>
                  ))}
                </ChoiceContent>
              </Choice>
            </Field>
          </div>
        )}
        {!github && repos.state === "error" && <p className="text-(length:--type-dense) text-(--error-text)">{repos.message}</p>}
        <Field label="Local clone" hint="The folder of this repo's git clone on this machine.">
          <TextInput value={form.localPath} onChange={e => set("localPath", e.target.value)} placeholder="~/repos/web-app" />
        </Field>
        <Field label="Base branch" hint="Worktrees for Work Items start from this branch.">
          <TextInput value={form.baseBranch} onChange={e => set("baseBranch", e.target.value)} placeholder="main" />
        </Field>
        <Field label="Worktree root" hint="Work Item Folders (ado-<id>/ or github-<number>/) are created here. It's created if it doesn't exist.">
          <TextInput value={form.worktreeRoot} onChange={e => set("worktreeRoot", e.target.value)} placeholder="~/worktrees/web-app" />
        </Field>
      </div>
      <div className="flex items-center gap-(--gap-group) rounded-b-(--corner-panel) border-t border-(--border-subtle) px-(--pad-section) py-(--pad-row)">
        <Button type="submit" variant="primary" pending={status.saving}>
          {status.saving ? "Checking…" : "Save"}
        </Button>
        <Button onClick={props.onCancel} variant="ghost">
          Cancel
        </Button>
        {status.error && <span className="min-w-0 text-(length:--type-dense) break-words text-(--error-text)">{status.error}</span>}
      </div>
    </form>
  );
}
