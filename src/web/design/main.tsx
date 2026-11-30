/// <reference types="vite/client" />
/*
 * The design specimen page (ADR 0015), dev-only: see ../design.html. It shows every token in tokens.css, read from the
 * stylesheet itself so a new token shows up here without touching this file, the status table of ADR 0015 drawn with the
 * design system's own lamps and pills, and every design-system component in each of its states.
 */
import { StrictMode, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import { Field } from "../components/form.tsx";
import tokensCss from "./tokens.css?raw";
import { ActionWithReason } from "../components/ds/ActionWithReason.tsx";
import { ApprovalRequests } from "../components/ds/ApprovalRequests.tsx";
import { Button } from "../components/ds/Button.tsx";
import { CleanUpConfirmation } from "../components/ds/CleanUpConfirmation.tsx";
import { InstanceBand, InstanceSquare, instanceHue } from "../components/ds/Instance.tsx";
import { DetailPanel, DetailSection } from "../components/ds/DetailPanel.tsx";
import { useConfirm, type ConfirmQuestion } from "../components/ds/Confirm.tsx";
import { CONTROL, DIALOG_BODY, DIALOG_TITLE, DialogFooter, DialogHeader, NOTE, TEXT_AREA } from "../components/ds/DialogParts.tsx";
import { ErrorBox } from "../components/ds/ErrorBox.tsx";
import { AlertDialog, AlertDialogContent, AlertDialogTitle } from "../components/ui/alert-dialog.tsx";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog.tsx";
import { Choice, ChoiceContent, ChoiceItem, ChoiceTrigger, ChoiceValue, TextArea, TextInput } from "../components/ds/Field.tsx";
import { ListRow } from "../components/ds/ListRow.tsx";
import { SectionHeader } from "../components/ds/SectionHeader.tsx";
import { Lamp, STATUS, StatusPill, type Status } from "../components/ds/Status.tsx";
import { TypeMark } from "../components/ds/WorkItemType.tsx";
import { TooltipProvider } from "../components/ui/tooltip.tsx";

type Token = { name: string; value: string };
type Group = { title: string; layer: "Primitives" | "Semantic roles"; tokens: Token[] };

/** tokens.css's custom properties, grouped under the comment that heads each run of them. */
function readTokens(css: string): Group[] {
  const groups: Group[] = [];
  let layer: Group["layer"] = "Primitives";
  let title = "";
  for (const line of css.split("\n")) {
    const heading = line.match(/^\s*\/\*\s*-+\s*(Primitives|Semantic roles)\s*-+/);
    if (heading) {
      layer = heading[1] as Group["layer"];
      continue;
    }
    const comment = line.match(/^\s*\/\*\s*(.+?)(?:\*\/|$)/);
    if (comment && !/^\s*--/.test(line)) {
      title = comment[1]!.replace(/\s*[.:(].*$/, "").trim();
      continue;
    }
    const decl = line.match(/^\s*(--[a-z0-9-]+):\s*(.+);/);
    if (!decl) continue;
    let group = groups.at(-1);
    if (!group || group.title !== title || group.layer !== layer) groups.push((group = { title, layer, tokens: [] }));
    group.tokens.push({ name: decl[1]!, value: decl[2]! });
  }
  return groups;
}

const isColour = (t: Token) => /^(#|color-mix|var\(--(slate|paper|ink|strip|holder|signal|phosphor|radar|alarm|caution))/.test(t.value);

const label: CSSProperties = { fontFamily: "var(--typeface-code)", fontSize: "var(--type-mono)", color: "var(--text-muted)" };

function Swatch({ token }: { token: Token }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "var(--gap)", minHeight: "var(--row-height)" }}>
      <span
        style={{
          width: 40,
          height: 24,
          borderRadius: "var(--corner-control)",
          border: "1px solid var(--border-subtle)",
          background: `var(${token.name})`,
          flexShrink: 0,
        }}
      />
      <TokenName token={token} />
    </div>
  );
}

function TokenName({ token }: { token: Token }) {
  return (
    <span style={{ display: "grid", minWidth: 0 }}>
      <code style={{ ...label, color: "var(--text)" }}>{token.name}</code>
      <code style={{ ...label, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={token.value}>
        {token.value}
      </code>
    </span>
  );
}

/** How a non-colour token is shown, by what it sets. */
function Specimen({ token }: { token: Token }) {
  const row: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--gap-loose)", minHeight: "var(--row-height)" };
  const v = `var(${token.name})`;
  if (token.name.startsWith("--instance-hue-"))
    return (
      <div style={row}>
        <span style={{ width: 4, height: 32, background: `hsl(${v} 45% 42%)` }} />
        <span
          style={{
            display: "grid",
            placeItems: "center",
            width: 32,
            height: 32,
            borderRadius: "var(--corner-control)",
            background: `hsl(${v} 45% 42%)`,
            color: "var(--text)",
            fontWeight: 700,
          }}
        >
          C
        </span>
        <span style={{ width: 48, height: 24, background: `hsl(${v} 45% 22%)` }} title="theme-color" />
        <TokenName token={token} />
      </div>
    );
  if (/^--(size|type)-/.test(token.name))
    return (
      <div style={row}>
        <span style={{ fontSize: v, minWidth: "9rem", fontFamily: token.name === "--type-mono" ? "var(--typeface-code)" : token.name === "--type-plate" ? "var(--typeface-plate)" : undefined }}>
          Login page
        </span>
        <TokenName token={token} />
      </div>
    );
  if (/^--(face|typeface)-/.test(token.name))
    return (
      <div style={row}>
        <span style={{ fontFamily: v, fontSize: "var(--type-title)", minWidth: "9rem" }}>Run Build →</span>
        <TokenName token={token} />
      </div>
    );
  if (/^--(corner)/.test(token.name))
    return (
      <div style={row}>
        <span style={{ width: 40, height: 32, borderRadius: v, border: "1px solid var(--border-strong)", background: "var(--surface-raised)" }} />
        <TokenName token={token} />
      </div>
    );
  if (/opacity/.test(token.name))
    return (
      <div style={row}>
        <span style={{ width: 40, height: 24, borderRadius: "var(--corner-control)", background: "var(--text)", opacity: v }} />
        <TokenName token={token} />
      </div>
    );
  return (
    <div style={row}>
      <span style={{ width: v, height: 16, background: "var(--text-faint)", minWidth: 1 }} />
      <TokenName token={token} />
    </div>
  );
}

/* ADR 0015's status table, from the design system's own STATUS map: each status's pill, role and lamp. */
const NOTES: Partial<Record<Status, string>> = { "bucket:disabled": "hatched bay, reason as text" };

function StatusRow({ status }: { status: Status }) {
  const s = STATUS[status];
  return (
    <tr style={{ height: "var(--row-height)", borderTop: "1px solid var(--border-subtle)" }}>
      <td style={{ paddingInline: "var(--pad-row)" }}>
        <StatusPill status={status} />
      </td>
      <td style={{ paddingInline: "var(--pad-row)" }}>
        <Lamp status={status} label />
      </td>
      <td style={{ paddingInline: "var(--pad-row)", ...label }}>{status}</td>
      <td style={{ paddingInline: "var(--pad-row)", ...label }}>{s.role}</td>
      <td style={{ paddingInline: "var(--pad-row)", ...label }}>{s.lamp}</td>
      <td style={{ paddingInline: "var(--pad-row)", ...label }}>{NOTES[status] ?? ""}</td>
    </tr>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={title} style={{ marginBottom: 48 }}>
      <h2 id={title} style={{ fontSize: "var(--type-heading)", fontWeight: 700, marginBottom: "var(--gap-loose)" }}>
        {title}
      </h2>
      {children}
    </section>
  );
}

/* Every design-system component in each of its states. Focus is drawn here with the same ring a focused control gets,
   since a static page can't hold keyboard focus on several controls at once. */
const shownFocused = "outline-2 outline-offset-2 outline-(--focus-ring)";
const VARIANTS = ["primary", "secondary", "danger", "alarm", "ghost"] as const;
const NAMES: Record<(typeof VARIANTS)[number], string> = { primary: "Allow", secondary: "Retry", danger: "Delete Bucket", alarm: "Stop", ghost: "Dismiss" };

function Specimens({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ marginBottom: "var(--gap-section)" }}>
      <h3 style={{ ...label, textTransform: "uppercase", letterSpacing: "0.12em", color: "var(--text-faint)", marginBottom: "var(--gap)" }}>{title}</h3>
      {children}
    </div>
  );
}

function Grid({ columns, children }: { columns: string[]; children: ReactNode }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: `8rem repeat(${columns.length}, max-content)`, gap: "var(--gap-loose)", alignItems: "center" }}>
      <span />
      {columns.map(c => (
        <span key={c} style={label}>
          {c}
        </span>
      ))}
      {children}
    </div>
  );
}

const ROWS: { id: number; title: string; status: Status; repo: string; ago: string; state: string }[] = [
  { id: 412, title: "Saved filters on the audit log", status: "run:finished", repo: "web-app", ago: "3 min ago", state: "default" },
  { id: 409, title: "Export fails for reports over 10k rows", status: "run:running", repo: "web-app", ago: "12 min ago", state: "selected" },
  { id: 401, title: "Bump Node in the build image", status: "run:failed", repo: "infra", ago: "1h 4m ago", state: "focused" },
  { id: 398, title: "Login page", status: "run:stopped", repo: "infra", ago: "2d ago", state: "disabled" },
];

const APPROVAL = { id: 1, runId: 1, toolName: "Bash", input: { command: "git push origin feature/412" }, pattern: "Bash(git push:*)", decision: null, requestedAt: "" };
const NO_LOSSES = { uncommittedFiles: [], unpushedCommits: [], branch: "ado/4-bump-node", checkout: null };
/* Four Work Items, each opening the panel. */
const PANEL_ROWS: { id: number; title: string; status: Status; where: string }[] = [
  { id: 412, title: "Saved filters on the audit log", status: "run:running", where: "Web › Build" },
  { id: 407, title: "Add saved filters to the audit log", status: "run:awaiting_approval", where: "Web › Implement" },
  { id: 401, title: "Bump Node in the build image", status: "run:failed", where: "Infra › Test" },
  { id: 399, title: "Retry flaky upload test", status: "run:finished", where: "Web › Build" },
];

function DetailPanelSpecimen() {
  const [open, setOpen] = useState<number | null>(null);
  const [changing, setChanging] = useState(false);
  // A live update every second: the list redraws and the open panel stays on its item.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick(n => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const rows = Array.from({ length: 6 }, () => PANEL_ROWS).flat();
  const row = open === null ? undefined : rows[open];
  return (
    <div style={{ display: "flex", height: 520, background: "var(--surface-sunken)", borderRadius: "var(--corner-panel)", overflow: "hidden" }}>
      <div role="region" aria-label="Specimen list" style={{ flex: 1, minWidth: 0, overflowY: "auto" }}>
        <SectionHeader status="run:finished" title="Items" count={rows.length} sticky />
        {rows.map((r, i) => (
          <ListRow key={i} asChild selected={i === open}>
            <button onClick={() => setOpen(i)}>
              <span style={{ ...label, width: 48 }}>
                #{r.id}
              </span>
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.title}</span>
              <StatusPill status={r.status} />
              <span style={{ ...label, color: "var(--text-faint)", width: "5rem", textAlign: "right" }}>{tick + i}s ago</span>
            </button>
          </ListRow>
        ))}
      </div>
      {row && (
        <DetailPanel
          role="dialog"
          identity={row.where}
          title={row.title}
          status={<StatusPill status={row.status} />}
          actions={
            <>
              <Button variant="primary">Retry Build</Button>
              <Button onClick={() => setChanging(true)}>Change State</Button>
              <ActionWithReason reason="A Run is still going in this Bucket.">
                <Button disabled>Clean Up</Button>
              </ActionWithReason>
            </>
          }
          onClose={() => setOpen(null)}
        >
          <DetailSection title="Approval requests" status="run:awaiting_approval" count={1}>
            <p style={{ color: "var(--text-muted)" }}>A pending Approval or Question sits at the top of the body.</p>
          </DetailSection>
          <DetailSection title="Run History" count={3}>
            <p style={{ color: "var(--text-muted)" }}>Updated {tick}s ago. Live updates redraw this and leave the panel where it is.</p>
          </DetailSection>
          <DetailSection title="Transcript">
            {Array.from({ length: 30 }, (_, i) => (
              <p key={i} style={label}>
                line {i + 1}: the Transcript is always the last section
              </p>
            ))}
          </DetailSection>
        </DetailPanel>
      )}
      <Dialog open={changing} onOpenChange={setChanging}>
        <DialogContent className="w-96 p-(--pad-panel)">
          <DialogTitle>Change State</DialogTitle>
          <p style={{ color: "var(--text-muted)", marginTop: "var(--gap)" }}>Escape closes this dialog and leaves the panel open.</p>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Components() {
  const states = ["default", "focused", "disabled", "pending", "small"];
  return (
    <Section title="Components">
      <p style={{ color: "var(--text-muted)", marginBottom: "var(--gap-loose)" }}>
        In <code>src/web/components/ds/</code>. No button is amber: an answer to “needs you” is a primary button, and the amber stays on the request’s lamp.
      </p>

      <Specimens title="Button">
        <Grid columns={states}>
          {VARIANTS.map(v => (
            <div key={v} style={{ display: "contents" }}>
              <code style={label}>{v}</code>
              <Button variant={v}>{NAMES[v]}</Button>
              <Button variant={v} className={shownFocused}>
                {NAMES[v]}
              </Button>
              <Button variant={v} disabled>
                {NAMES[v]}
              </Button>
              <Button variant={v} pending>
                {NAMES[v]}
              </Button>
              <Button variant={v} size="small">
                {NAMES[v]}
              </Button>
            </div>
          ))}
        </Grid>
        <div style={{ marginTop: "var(--gap-loose)" }}>
          <Button asChild>
            <a href="#button">#412 ↗ (a link drawn as a button)</a>
          </Button>
        </div>
      </Specimens>

      <Specimens title="Action with reason">
        <div style={{ display: "grid", gap: "var(--gap-loose)", justifyItems: "start" }}>
          <ActionWithReason reason={null} hint="Starts a new Run in this Bucket">
            <Button>Retry</Button>
          </ActionWithReason>
          <ActionWithReason reason="A Run is still going in this Bucket.">
            <Button disabled>Retry</Button>
          </ActionWithReason>
          <ActionWithReason reason="Build is disabled: its Allowlist is waiting for review.">
            <Button variant="primary" disabled>
              Run Build →
            </Button>
          </ActionWithReason>
          <ActionWithReason reason={null}>
            <Button variant="primary" pending>
              Run Build →
            </Button>
          </ActionWithReason>
        </div>
        <p style={{ ...label, marginTop: "var(--gap)" }}>Enabled with a hint, disabled with its reason (twice), pending.</p>
      </Specimens>

      <Specimens title="Status lamp and pill">
        <p style={{ color: "var(--text-muted)", marginBottom: "var(--gap)" }}>Every status is in the table above. A pill in the screen’s own words, and lamps on their own:</p>
        <div style={{ display: "flex", gap: "var(--gap-loose)", flexWrap: "wrap", alignItems: "center" }}>
          <StatusPill status="allowlist:waiting" label="Allowlist to review" />
          <StatusPill status="run:awaiting_approval" label="2 requests" />
          <span style={{ display: "inline-flex", alignItems: "center", gap: "var(--gap-tight)" }}>
            <Lamp status="run:running" label />
            <Lamp status="run:finished" label />
            <Lamp status="run:failed" label />
            <Lamp status="run:awaiting_answer" label />
          </span>
          <span style={label}>a lamp alone is an image named by its status</span>
        </div>
      </Specimens>

      <Specimens title="Instance band and initial square">
        <div style={{ display: "flex", gap: "var(--gap-loose)", flexWrap: "wrap" }}>
          {["work", "Contoso", "home", "oss", "staging", "client-a", "Fabrikam", null].map(name => (
            <div key={name ?? "none"} data-instance-hue={instanceHue(name) ?? undefined} style={{ width: "9rem", background: "var(--surface-sunken)" }}>
              <InstanceBand />
              <div style={{ display: "flex", alignItems: "center", gap: "var(--gap)", padding: "var(--gap)" }}>
                <InstanceSquare name={name ?? "cc·factory"} />
                <span style={label}>{name ?? "no name"}</span>
              </div>
            </div>
          ))}
        </div>
        <p style={{ ...label, marginTop: "var(--gap)" }}>A hash of the Instance name picks its hue; with no name, both stay neutral.</p>
      </Specimens>

      <Specimens title="Section header">
        <div style={{ background: "var(--surface-sunken)", borderRadius: "var(--corner-panel)", overflow: "hidden" }}>
          <SectionHeader status="run:awaiting_approval" title="Awaiting approval" count={2} />
          <SectionHeader status="run:failed" title="Failed" count={1} />
          <SectionHeader status="run:finished" title="Finished — ready to advance" count={3} hint="Move them on to the next Bucket" />
          <SectionHeader
            level={3}
            title="Run History"
            actions={
              <Button variant="ghost" size="small">
                Collapse
              </Button>
            }
          />
        </div>
        <p style={{ ...label, marginTop: "var(--gap)" }}>With lamp and count, with a hint, and without a lamp or count but with an action.</p>
      </Specimens>

      <Specimens title="List row">
        <div style={{ background: "var(--surface-sunken)", borderRadius: "var(--corner-panel)", overflow: "hidden" }}>
          <SectionHeader status="run:finished" title="Work Items" count={ROWS.length} />
          {ROWS.map(r => (
            <ListRow key={r.id} asChild selected={r.state === "selected"} className={r.state === "focused" ? `${shownFocused} -outline-offset-2` : undefined}>
              <button disabled={r.state === "disabled"}>
                <span style={{ ...label, width: 48 }}>#{r.id}</span>
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.title}</span>
                <StatusPill status={r.status} />
                <span style={{ ...label, width: 56 }}>{r.repo}</span>
                <span style={{ ...label, color: "var(--text-faint)", width: "11rem", textAlign: "right", whiteSpace: "nowrap" }}>
                  {r.ago} · {r.state}
                </span>
              </button>
            </ListRow>
          ))}
        </div>
        <p style={{ ...label, marginTop: "var(--gap)" }}>Rows: default, hover (point at one), selected (aria-current), focused, disabled.</p>
      </Specimens>

      <Specimens title="Fields">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 18rem))", gap: "var(--gap-loose)" }}>
          <Field label="Local clone" hint="Default, with a placeholder.">
            <TextInput placeholder="~/repos/web-app" />
          </Field>
          <Field label="Base branch" hint="Focused.">
            <TextInput defaultValue="main" className={shownFocused} />
          </Field>
          <Field label="Chime Interval (minutes)" hint="Disabled.">
            <TextInput type="number" defaultValue="5" disabled />
          </Field>
          <Field label="Project" hint="A select with a value.">
            <Choice defaultValue="Web">
              <ChoiceTrigger>
                <ChoiceValue />
              </ChoiceTrigger>
              <ChoiceContent>
                {["Web", "Mobile"].map(p => (
                  <ChoiceItem key={p} value={p}>
                    {p}
                  </ChoiceItem>
                ))}
              </ChoiceContent>
            </Choice>
          </Field>
          <Field label="Repo" hint="A disabled select showing its placeholder.">
            <Choice disabled>
              <ChoiceTrigger>
                <ChoiceValue placeholder="Choose a project first" />
              </ChoiceTrigger>
              <ChoiceContent />
            </Choice>
          </Field>
          <Field label="Azure DevOps projects" hint="Multi-line.">
            <TextArea rows={3} placeholder="One project per line" />
          </Field>
        </div>
        <p style={{ ...label, marginTop: "var(--gap)" }}>In a form.tsx Field, which labels each control and shows its hint.</p>
      </Specimens>

      <Specimens title="Work Item type mark">
        <div style={{ display: "flex", gap: "var(--gap-loose)", flexWrap: "wrap", alignItems: "center" }}>
          {["User Story", "Feature", "Bug", "Task", "Issue", "Epic"].map(t => (
            <TypeMark key={t} type={t} />
          ))}
        </div>
        <p style={{ ...label, marginTop: "var(--gap)" }}>Where a Work Item isn't a strip. typeColour(type) draws a row's edge in the same colour.</p>
      </Specimens>

      <Specimens title="Approval requests">
        <div style={{ display: "grid", gap: "var(--gap-loose)", maxWidth: 640 }}>
          <ApprovalRequests approvals={[APPROVAL]} busy={null} error={null} onAnswer={() => {}} />
          <ApprovalRequests approvals={[{ ...APPROVAL, id: 2 }]} allowlist="the Build Allowlist" busy={2} error="The Run has ended." onAnswer={() => {}} />
        </div>
        <p style={{ ...label, marginTop: "var(--gap)" }}>Waiting for an answer; and while one is answered, with a failed answer under it.</p>
      </Specimens>

      <Specimens title="Clean Up confirmation">
        <div style={{ display: "grid", gap: "var(--gap-loose)", maxWidth: 640 }}>
          {[
            { losses: null },
            { losses: { ...NO_LOSSES } },
            { losses: { ...NO_LOSSES, uncommittedFiles: ["notes.txt"], unpushedCommits: [{ sha: "a1b2c3", subject: "Add the login form" }] } },
            { losses: { ...NO_LOSSES }, busy: true },
            { losses: { ...NO_LOSSES }, error: "The folder is in use." },
          ].map((s, i) => (
            <div key={i} style={{ background: "var(--surface-raised)", borderRadius: "var(--corner-panel)", overflow: "hidden" }}>
              <CleanUpConfirmation number={4} trackerName="Azure DevOps" outOfScope={false} busy={false} error={null} onConfirm={() => {}} onCancel={() => {}} {...s} />
            </div>
          ))}
        </div>
        <p style={{ ...label, marginTop: "var(--gap)" }}>Reading the losses, nothing to lose, work to lose, cleaning up, failed.</p>
      </Specimens>

      <Specimens title="Detail panel">
        <DetailPanelSpecimen />
        <p style={{ ...label, marginTop: "var(--gap)" }}>
          Open a row. The list stays scrollable, selectable and live (the ages tick). Drag the panel’s left edge, or focus it and use the arrow keys, between 440 and 720px; reload and the width is kept.
          Escape or ✕ closes it and focus returns to the row. Escape in the dialog it opens closes only that dialog. Below 1100px the panel overlays the list.
        </p>
      </Specimens>

      <Specimens title="Confirm and dialogs">
        <Dialogs />
        <p style={{ ...label, marginTop: "var(--gap)" }}>
          Each opens over the page. The Confirm in each of its button variants, with and without detail; then the base Dialog and AlertDialog they share their panel with.
        </p>
      </Specimens>
    </Section>
  );
}

const CONFIRMS: ConfirmQuestion[] = [
  { question: "Delete the Bucket Draft?", action: "Delete Bucket" },
  {
    question: "Delete the Repo Binding for web-app, with its Pipelines?",
    detail: "The local clone and worktrees are left alone.",
    action: "Delete Repo Binding",
  },
  { question: "Move it into the Pipeline anyway?", detail: "#101 is Blocked by its open Predecessors:\n#102 Auth service", action: "Move anyway", variant: "primary" },
  { question: "Discard every uncommitted change in the worktree?", detail: "This can't be undone.", action: "Discard changes", variant: "alarm" },
];

function Dialogs() {
  const [ask, confirmation] = useConfirm();
  const [answer, setAnswer] = useState<string>("");
  const [open, setOpen] = useState<"dialog" | "alert" | "form" | null>(null);
  return (
    <div style={{ display: "flex", gap: "var(--gap)", flexWrap: "wrap", alignItems: "center" }}>
      {CONFIRMS.map(c => (
        <Button key={c.action} variant={c.variant ?? "danger"} onClick={async () => setAnswer(`${c.action}: ${(await ask(c)) ? "confirmed" : "cancelled"}`)}>
          Confirm: {c.action}
        </Button>
      ))}
      <Button onClick={() => setOpen("dialog")}>Dialog</Button>
      <Button onClick={() => setOpen("alert")}>AlertDialog</Button>
      <Button onClick={() => setOpen("form")}>Form dialog</Button>
      <span style={label} aria-live="polite">
        {answer}
      </span>
      {confirmation}
      <Dialog open={open === "dialog"} onOpenChange={o => !o && setOpen(null)}>
        <DialogContent aria-describedby={undefined} className="max-w-lg p-(--pad-panel)">
          <DialogTitle className="text-(length:--type-heading) font-bold">Copy Features</DialogTitle>
          <p style={{ color: "var(--text-muted)", marginTop: "var(--gap)" }}>A base Dialog: its X, Escape or a click outside closes it.</p>
        </DialogContent>
      </Dialog>
      <AlertDialog open={open === "alert"} onOpenChange={o => !o && setOpen(null)}>
        <AlertDialogContent aria-describedby={undefined} className="max-w-lg p-(--pad-panel)">
          <AlertDialogTitle className="text-(length:--type-heading) font-bold">Claude is asking</AlertDialogTitle>
          <p style={{ color: "var(--text-muted)", marginBlock: "var(--gap)" }}>A base AlertDialog: only its own answers close it, and Escape.</p>
          <Button variant="primary" onClick={() => setOpen(null)}>
            Answer
          </Button>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog open={open === "form"} onOpenChange={o => !o && setOpen(null)}>
        <DialogContent aria-describedby={undefined} className="max-w-lg font-(family-name:--typeface-body) text-(length:--type-body)">
          <DialogHeader>
            <DialogTitle className={DIALOG_TITLE}>Copy Features</DialogTitle>
          </DialogHeader>
          <div className={DIALOG_BODY}>
            <Field label="Name">
              <input defaultValue="Features (copy)" className={`${CONTROL} w-full border`} />
            </Field>
            <Field label="Description">
              <textarea rows={3} placeholder="Optional" className={`${TEXT_AREA} w-full border`} />
            </Field>
            <p className={NOTE}>DialogParts: the header, body, controls, note, error and footer every form dialog shares.</p>
            <ErrorBox>The Repo Binding's States couldn't be read.</ErrorBox>
          </div>
          <DialogFooter>
            <Button onClick={() => setOpen(null)}>Cancel</Button>
            <Button variant="primary" onClick={() => setOpen(null)}>
              Copy
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DesignPage() {
  const groups = readTokens(tokensCss);
  return (
    <main style={{ padding: "var(--pad-page)", maxWidth: 1200, marginInline: "auto", color: "var(--text)", fontSize: "var(--type-body)" }}>
      <h1 style={{ fontFamily: "var(--typeface-plate)", fontSize: "var(--type-plate)", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.06em" }}>Design</h1>
      <p style={{ color: "var(--text-muted)", marginBlock: "var(--gap) var(--pad-empty)" }}>
        Every token in <code>src/web/design/tokens.css</code>. Components read semantic roles only. Rules: <code>docs/design/README.md</code>.
      </p>

      <Section title="Status">
        <p style={{ color: "var(--text-muted)", marginBottom: "var(--gap-loose)" }}>Amber means “needs you” and nothing else. Every status shows its word beside its lamp.</p>
        <table style={{ borderCollapse: "collapse", width: "100%", background: "var(--surface-raised)", borderRadius: "var(--corner-panel)" }}>
          <thead>
            <tr style={{ height: "var(--row-height)", textAlign: "left", ...label }}>
              {["Pill", "Lamp alone", "Status", "Role", "Lamp", "Note"].map(h => (
                <th key={h} style={{ paddingInline: "var(--pad-row)", fontWeight: 400 }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(Object.keys(STATUS) as Status[]).map(s => (
              <StatusRow key={s} status={s} />
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="Focus and selection">
        <div style={{ display: "flex", gap: "var(--gap-loose)", alignItems: "center" }}>
          <button style={{ height: "var(--row-height)", paddingInline: "var(--pad-row)", borderRadius: "var(--corner-control)", background: "var(--surface-raised)", outline: "2px solid var(--focus-ring)", outlineOffset: 2 }}>
            Focused button
          </button>
          <div style={{ height: "var(--row-height)", display: "flex", alignItems: "center", paddingInline: "var(--pad-row)", background: "var(--selection-fill)", outline: "1px solid var(--selection-outline)", borderRadius: "var(--corner-control)" }}>
            Selected row
          </div>
          <span style={{ background: "var(--selection-text)" }}>Selected text</span>
        </div>
      </Section>

      <Components />

      {(["Semantic roles", "Primitives"] as const).map(layer => (
        <Section key={layer} title={layer}>
          {groups
            .filter(g => g.layer === layer)
            .map(g => (
              <div key={g.title} style={{ marginBottom: "var(--gap-section)" }}>
                <h3 style={{ ...label, textTransform: "uppercase", letterSpacing: "0.12em", color: "var(--text-faint)", marginBottom: "var(--gap)" }}>{g.title}</h3>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(18rem, 1fr))", gap: "var(--gap) var(--gap-loose)" }}>
                  {g.tokens.map(t => (isColour(t) ? <Swatch key={t.name} token={t} /> : <Specimen key={t.name} token={t} />))}
                </div>
              </div>
            ))}
        </Section>
      ))}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TooltipProvider>
      <DesignPage />
    </TooltipProvider>
  </StrictMode>,
);
