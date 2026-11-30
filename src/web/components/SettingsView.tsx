import { useEffect, useState } from "react";
import { localDay, ROLLING_DAYS, sameScope, type CreationCutoff, type RollingDays } from "../../server/settings.ts";
import type { Tracker } from "../../server/tracker.ts";
import { api, type Settings, type UnblockingStates, type UnblockingTypeOptions } from "../api.ts";
import { enablePush, pushState, type PushState } from "../push.ts";
import { Field, FieldGroup } from "./form.tsx";
import { Button } from "./ds/Button.tsx";
import { CHECK, PANEL } from "./ds/classes.ts";
import { cn } from "@/lib/utils";
import { Choice, ChoiceContent, ChoiceItem, ChoiceTrigger, ChoiceValue, TextArea, TextInput } from "./ds/Field.tsx";

export function SettingsView() {
  const [organization, setOrganization] = useState("");
  const [projects, setProjects] = useState("");
  const [repositories, setRepositories] = useState("");
  const [runLimit, setRunLimit] = useState("");
  const [readyTag, setReadyTag] = useState("");
  const [pollInterval, setPollInterval] = useState("");
  const [chime, setChime] = useState(true);
  const [chimeInterval, setChimeInterval] = useState("");
  // Until the server says otherwise, assume this machine can play the Chime.
  const [chimeAvailable, setChimeAvailable] = useState(true);
  const [cutoffChoice, setCutoffChoice] = useState<CutoffChoice>("all");
  const [cutoffDate, setCutoffDate] = useState("");
  const [unblockingStates, setUnblockingStates] = useState<UnblockingStates>({});
  const [azLogin, setAzLogin] = useState("az login");
  const [patSetup, setPatSetup] = useState<Record<Tracker, string> | null>(null);
  const [saved, setSaved] = useState<Settings | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);

  function show(s: Settings) {
    setSaved(s);
    setOrganization(s.organization ?? "");
    setProjects(s.projects.join("\n"));
    setRepositories(s.repositories.join("\n"));
    setRunLimit(String(s.runLimit));
    setReadyTag(s.readyTag);
    setPollInterval(String(s.pollInterval));
    setChime(s.chime);
    setChimeInterval(String(s.chimeInterval));
    setCutoffChoice(s.creationCutoff.kind === "last" ? `${s.creationCutoff.days}` : s.creationCutoff.kind);
    setCutoffDate(s.creationCutoff.kind === "custom" ? s.creationCutoff.date : "");
    setUnblockingStates(s.unblockingStates);
  }

  useEffect(() => {
    api.settings().then(show, err => setStatus({ ok: false, message: (err as Error).message }));
    api.chime().then(({ available }) => setChimeAvailable(available), () => {});
    api.instance().then(
      ({ azLogin, patSetup }) => {
        setAzLogin(azLogin);
        setPatSetup(patSetup);
      },
      () => {},
    );
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      const next = await api.saveSettings({
        organization,
        projects: projects.split(/[\n,]/),
        repositories: repositories.split(/[\n,]/),
        runLimit: Number(runLimit),
        readyTag,
        pollInterval: Number(pollInterval),
        chime,
        chimeInterval: Number(chimeInterval),
        creationCutoff: toCreationCutoff(cutoffChoice, cutoffDate),
        unblockingStates,
      });
      const rescoped = !saved || !sameScope(next, saved);
      const unblockingChanged = !saved || JSON.stringify(next.unblockingStates) !== JSON.stringify(saved.unblockingStates);
      show(next);
      setStatus({ ok: true, message: "Saved." });
      // Show the new scope's Work Items, and which are Blocked under the new Unblocking States, straight away.
      if (rescoped || unblockingChanged) api.refreshBacklog().catch(() => {});
    } catch (err) {
      setStatus({ ok: false, message: (err as Error).message });
    }
  }

  return (
    <div className="w-full overflow-y-auto font-(family-name:--typeface-body) text-(length:--type-body) text-(--text)">
      <div className="mx-auto max-w-3xl px-(--pad-page) py-(--pad-page)">
        <h1 className="border-b border-(--border-subtle) pb-(--pad-row) font-(family-name:--typeface-plate) text-(length:--type-plate) leading-none font-bold tracking-[0.06em] uppercase">
          Settings
        </h1>
        <form onSubmit={save} className={`mt-(--gap-section) ${PANEL}`}>
          <div className="space-y-(--gap-field) p-(--pad-section)">
            <Field label="Azure DevOps organization" hint="The name in https://dev.azure.com/<organization>. Leave it empty to turn Azure DevOps off.">
              <TextInput value={organization} onChange={e => setOrganization(e.target.value)} placeholder="contoso" />
            </Field>
            <Field label="Azure DevOps projects">
              <TextArea
                value={projects}
                onChange={e => setProjects(e.target.value)}
                rows={4}
                placeholder={"One project per line"}
              />
            </Field>
            <Field label="GitHub repositories" hint="Your open issues from these github.com repositories appear in the Backlog. List one to turn GitHub on.">
              <TextArea
                value={repositories}
                onChange={e => setRepositories(e.target.value)}
                rows={3}
                placeholder={"owner/repo, one per line"}
              />
            </Field>
            <Field label="Creation Cutoff" hint="The Backlog leaves out Work Items created before this day. The last-N-days choices move on each day; a Custom date stays put. Work Items in a Pipeline or Lined Up stay whatever their age.">
              <div className="flex gap-(--gap-loose)">
                <Choice value={cutoffChoice} onValueChange={v => setCutoffChoice(v as CutoffChoice)}>
                  <ChoiceTrigger className="w-56">
                    <ChoiceValue />
                  </ChoiceTrigger>
                  <ChoiceContent>
                    <ChoiceItem value="all">
                      All time
                    </ChoiceItem>
                    {ROLLING_DAYS.map(days => (
                      <ChoiceItem key={days} value={String(days)}>
                        Last {days} days
                      </ChoiceItem>
                    ))}
                    <ChoiceItem value="custom">
                      Custom
                    </ChoiceItem>
                  </ChoiceContent>
                </Choice>
                {cutoffChoice === "custom" && (
                  <TextInput
                    type="date"
                    value={cutoffDate}
                    max={localDay(new Date())}
                    onChange={e => setCutoffDate(e.target.value)}
                    className="w-44"
                  />
                )}
              </div>
            </Field>
            <UnblockingStatesField saved={saved} chosen={unblockingStates} onChange={setUnblockingStates} />
            <div className="grid grid-cols-2 gap-(--gap-loose)">
              <Field label="Run Limit" hint="The most Runs that execute at once. Any more wait their turn, in the order they were dropped.">
                <TextInput type="number" min={1} step={1} value={runLimit} onChange={e => setRunLimit(e.target.value)} />
              </Field>
              <Field label="Poll Interval (minutes)" hint="How often the board checks its Trackers on its own, as Refresh does.">
                <TextInput type="number" min={1} step={1} value={pollInterval} onChange={e => setPollInterval(e.target.value)} />
              </Field>
            </div>
            <Field label="Ready Tag" hint="The Azure DevOps tag, or GitHub label, that marks a Work Item as ready. A Lined Up Work Item enters its Pipeline once it has it.">
              <TextInput value={readyTag} onChange={e => setReadyTag(e.target.value)} placeholder="ready-for-agent" />
            </Field>
          </div>
          <div className={`space-y-(--gap-field) ${GROUP}`}>
            <label className={`flex items-start gap-(--gap-group) ${chimeAvailable ? "" : "opacity-(--action-disabled-opacity)"}`}>
              <input type="checkbox" checked={chime} disabled={!chimeAvailable} onChange={e => setChime(e.target.checked)} className={cn(CHECK, "mt-0.5")} />
              <span>
                <span className="leading-5 font-semibold">Chime</span>
                <span className={HINT}>
                  {chimeAvailable
                    ? "Plays a sound on this Mac when a Run asks you a Question or for an Approval, and again every Chime Interval until you answer."
                    : "Sound needs macOS."}
                </span>
              </span>
            </label>
            <Field label="Chime Interval (minutes)" hint="How often the Chime plays again while a Question or Approval is waiting on you.">
              <TextInput
                type="number"
                min={1}
                step={1}
                value={chimeInterval}
                disabled={!chimeAvailable || !chime}
                onChange={e => setChimeInterval(e.target.value)}
                className="block w-56"
              />
            </Field>
          </div>
          <div className="sticky bottom-0 flex items-center gap-(--gap-group) rounded-b-(--corner-panel) border-t border-(--border-subtle) bg-(--surface-raised) px-(--pad-section) py-(--pad-row)">
            <Button type="submit" variant="primary">
              Save
            </Button>
            {status && (
              <span className={`text-(length:--type-dense) ${status.ok ? "text-(--text-saved)" : "text-(--error-text)"}`}>{status.message}</span>
            )}
          </div>
        </form>
        <NotificationsSection />
        <section className={`mt-(--gap-section) p-(--pad-section) ${PANEL}`}>
          <h2 className={SECTION_TITLE}>Signing in</h2>
          <p className="mt-(--gap) text-(--text-muted)">
            For Azure DevOps, the app uses your <code className={INLINE_CODE}>{azLogin}</code> session. Without one, it falls back
            to a personal access token kept in this machine's secret store, or set in the Instance's environment:
          </p>
          {patSetup && <pre className={COMMAND}>{patSetup.ado}</pre>}
          <p className="mt-(--gap-loose) text-(--text-muted)">
            For GitHub, it uses your <code className={INLINE_CODE}>gh auth login</code> session. Without one, it falls back to a
            personal access token (with read access to issues) kept under its own name:
          </p>
          {patSetup && <pre className={COMMAND}>{patSetup.github}</pre>}
          <p className="mt-(--gap-loose) text-(--text-muted)">The app never signs in for you.</p>
        </section>
      </div>
    </div>
  );
}

// Settings' look, from the design system's semantic roles (docs/design/README.md). Settings is plain console panels, never
// strips (ADR 0011); its controls are 32px rows, and focus is the neutral focus colour.
/** A later group of the form's fields, ruled off from the one above. */
const GROUP = "border-t border-(--border-subtle) p-(--pad-section)";
const SECTION_TITLE = "text-(length:--type-heading) leading-7 font-semibold";
const HINT = "mt-(--gap-tight) block text-(length:--type-label) leading-4 text-(--text-muted)";
const INLINE_CODE =
  "rounded-(--corner-tag) bg-(--surface-sunken) px-(--gap-tight) font-(family-name:--typeface-code) text-(length:--type-mono) text-(--text)";
const COMMAND =
  "mt-(--gap) overflow-x-auto rounded-(--corner-control) border border-(--border-subtle) bg-(--surface-scope) px-(--pad-row) py-(--pad-row) font-(family-name:--typeface-code) text-(length:--type-mono) text-(--text)";

/**
 * Picks the Unblocking States from each Azure DevOps type's States in the saved projects; those its process already counts
 * as done are ticked for good.
 */
function UnblockingStatesField({ saved, chosen, onChange }: { saved: Settings | null; chosen: UnblockingStates; onChange: (next: UnblockingStates) => void }) {
  const [options, setOptions] = useState<UnblockingTypeOptions[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Offered from the saved organization and projects, so it reloads once they're saved.
  const scope = saved && JSON.stringify([saved.organization, saved.projects]);

  useEffect(() => {
    if (!scope) return;
    setError(null);
    api.unblockingStateOptions().then(setOptions, err => setError((err as Error).message));
  }, [scope]);

  function toggle(type: string, name: string, on: boolean) {
    const names = (chosen[type] ?? []).filter(n => n !== name);
    onChange({ ...chosen, [type]: on ? [...names, name] : names });
  }

  return (
    <FieldGroup
      label="Unblocking States"
      hint="Azure DevOps States, by type, in which a Predecessor no longer Blocks, though its process counts them as still in progress. Resolved, completed and removed States always count."
    >
      {error ? (
        <p className="mt-(--gap) text-(length:--type-dense) text-(--error-text)">{error}</p>
      ) : !options?.length ? (
        <p className="mt-(--gap) text-(length:--type-dense) text-(--text-muted)">
          {saved?.organization && !options ? "Loading States…" : "Set an Azure DevOps organization and projects first."}
        </p>
      ) : (
        <div className="mt-(--gap) rounded-(--corner-control) border border-(--border-subtle) bg-(--surface-sunken)">
          {options.map(({ type, states }) => (
            // A row per type: the legend floats left as its first column, so the fieldset stays named by it.
            <fieldset key={type} className="flow-root border-b border-(--border-subtle) px-(--pad-row) last:border-b-0">
              <legend className="float-left flex h-(--row-height) w-28 items-center text-(length:--type-label) font-semibold text-(--text-muted)">
                {type}
              </legend>
              <div className="flex min-h-(--row-height) flex-wrap items-center gap-x-(--gap-loose)">
                {states.map(({ name, done }) => (
                  <label
                    key={name}
                    className={`flex h-(--row-height) items-center gap-(--gap) text-(length:--type-dense) ${done ? "text-(--text-faint)" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={done || (chosen[type] ?? []).includes(name)}
                      disabled={done}
                      onChange={e => toggle(type, name, e.target.checked)}
                      className="size-4 shrink-0 accent-(--action-primary)"
                    />
                    {name}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
        </div>
      )}
    </FieldGroup>
  );
}

/** A Creation Cutoff option, as the select holds it: All time, Custom, or a rolling day count such as "30". */
type CutoffChoice = "all" | "custom" | `${RollingDays}`;

/** The Creation Cutoff the picked choice and Custom date stand for. */
function toCreationCutoff(choice: CutoffChoice, date: string): CreationCutoff {
  if (choice === "all") return { kind: "all" };
  if (choice === "custom") return { kind: "custom", date };
  return { kind: "last", days: Number(choice) as RollingDays };
}

const PUSH_STATE_TEXT: Record<PushState, string> = {
  granted: "On. Runs that finish, fail or await approval notify you until you deal with their Work Item.",
  default: "Off.",
  denied: "Blocked by the browser. Allow notifications for this site in its settings, then reload.",
  unsupported: "This browser can't receive push notifications.",
};

function NotificationsSection() {
  const [state, setState] = useState<PushState>(pushState);
  const [error, setError] = useState<string | null>(null);

  async function enable() {
    setError(null);
    try {
      setState(await enablePush());
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <section className={`mt-(--gap-section) p-(--pad-section) ${PANEL}`}>
      <h2 className={SECTION_TITLE}>Notifications</h2>
      <p className="mt-(--gap) text-(--text-muted)">{PUSH_STATE_TEXT[state]}</p>
      {state === "default" && (
        <Button onClick={enable} variant="primary" className="mt-(--gap-group)">
          Turn on notifications
        </Button>
      )}
      {error && <p className="mt-(--gap) text-(length:--type-dense) text-(--error-text)">{error}</p>}
    </section>
  );
}
