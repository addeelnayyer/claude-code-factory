# Design system

The rules for the web UI's look. The decisions behind them are in the ADRs:

- [0011](../adr/0011-strips-for-work-items-only-dark-only.md): strips mark Work Items only; dark-only; two layers of tokens; neutral focus and selection.
- [0012](../adr/0012-board-swimlanes-with-collapsible-pipelines.md): Board swimlanes, collapsible Pipelines, sticky headers.
- [0013](../adr/0013-one-docked-detail-panel.md): one docked Detail panel.
- [0014](../adr/0014-one-density-and-instance-identity.md): one density, the Nav rail, the 720px minimum, Instance identity.
- [0015](../adr/0015-design-artifact-and-status-colours.md): where the design lives, the status-colour table, Confirm, Allow/Deny vs Vote Approve.

ADR 0007's shadcn/Radix adoption still stands: design-system components wrap `src/web/components/ui/`, never re-implement it.

## Where things live

| What | Where |
|---|---|
| Tokens | `src/web/design/tokens.css`, imported by `src/web/index.css` |
| Primitives (shadcn on Radix) | `src/web/components/ui/` |
| Design-system components | `src/web/components/ds/` |
| Specimen page | `src/web/design.html`: run `bun run dev`, open `http://127.0.0.1:5173/design.html` |

The specimen page is served by the dev server only. `vite build` builds `index.html` alone, so it never ships. It lists
every token straight from `tokens.css`, so a new token shows up there by itself; add each new design-system component to
it in every state.

## Tokens

Two layers, on `:root`, dark-only:

1. **Primitives** are raw values: the slate, paper, strip and lamp colours, Instance hues, type sizes, the 4px spacing
   grid (`--space-*`) and radii (`--corner-*`). Only `tokens.css` reads them.
2. **Semantic roles** are what components read: `--surface*`, `--text*`, `--border-*`, `--focus-ring`, `--selection-*`,
   `--status-*`, `--severity-*`, the type roles (`--type-*`, `--typeface-*`), density and geometry (`--row-height`, `--gap*`, `--pad-*`,
   `--corner-control`, …), `--instance-*` and the strip roles (below, under Strips). A role reads primitives only, never
   another role.

So a component never names a primitive: write `var(--status-run-failed)`, not `var(--alarm)`, and `gap-(--gap-group)`,
not `gap-(--space-3)`. A test in `tests/design-system.test.tsx` fails on any primitive read outside `tokens.css`. To change a colour, change
the role's primitive in `tokens.css`; to add a theme later, redefine the roles.

`index.css` holds no colours of its own: it points Tailwind's default faces at `--typeface-*`, defines the strip and lamp
animations, and draws the neutral `--focus-ring` in the base layer for anything without `focusRing`.

## Status colours

Colour means status, never kind. Every status shows its word (or a shape) beside its lamp, so colour is never the only
signal.

| Status | Role | Colour | Lamp |
|---|---|---|---|
| Run waiting (queued) | `--status-run-waiting` | faint | steady |
| Run running | `--status-run-running` | radar | pulsing |
| Run awaiting approval | `--status-run-awaiting-approval` | **amber** | pulsing |
| Run awaiting answer | `--status-run-awaiting-answer` | **amber** | pulsing |
| Run finished | `--status-run-finished` | phosphor | steady |
| Run failed | `--status-run-failed` | alarm | steady |
| Run interrupted | `--status-run-interrupted` | caution | steady |
| Run stopped | `--status-run-stopped` | caution | steady |
| Bucket enabled | `--status-bucket-enabled` | neutral | none |
| Bucket disabled | `--status-bucket-disabled` | hatched bay, reason as text | none |
| Bucket's Allowlist waiting for review | `--status-allowlist-waiting` | **amber** | pulsing |

The Nav's indicators read their own roles:

| Status | Role | Colour | Lamp |
|---|---|---|---|
| Connection connected | `--status-connection-connected` | phosphor | steady |
| Connection signed out | `--status-connection-signed-out` | **amber** | pulsing |
| Connection refused | `--status-connection-refused` | alarm | pulsing |
| Connection not checked | `--status-connection-unchecked` | faint | steady |
| Inbox count | `--status-inbox-count` | **amber** | none (a count badge) |
| Usage Limit gauge under 80% / from 80% / limited or at the cap | `--usage-under` / `--usage-near` / `--usage-limited` | phosphor / caution / alarm | none (a bar) |

**Amber means "needs you" and nothing else.** Use it only through the roles marked amber above: never for a kind, a
highlight, focus, selection or a primary button. If a new status needs the user, give it its own role reading `--signal`
and add it to this table.

Errors (an action that failed, a screen that couldn't load) are not a status: they read `--error-text` and
`--error-surface`, in the alarm hue, and always say what went wrong in words.

A diff's lines aren't statuses either: added lines read `--diff-added` on `--diff-added-surface` (phosphor), removed
lines `--diff-removed` on `--diff-removed-surface` (alarm), and a hunk's header `--diff-hunk` (radar). Each line keeps
its `+` or `-`, so colour is never the only signal.

`--severity-high` (alarm) marks a risky pattern in a Bucket's Allowlist review, always beside its word.

A form's messages aren't statuses either: "Saved." reads `--text-saved` (phosphor), an error `--error-text` (alarm), and
a field's warning `--text-warning` (caution), such as a State some Work Item type lacks.

## Focus and selection

Focus rings (`--focus-ring`) and selection (`--selection-outline`, `--selection-fill`, `--selection-text`) use the neutral
foreground, never amber and never a status colour, so where focus is can't be mistaken for a status.

## Components

In `src/web/components/ds/`. Each reads semantic roles only and draws the one neutral focus ring (`ds/focus.ts`). The
`ui/` primitives read the same roles, so one used bare looks like its design-system wrapper. The specimen page shows each in every state.

| Component | Use it for |
|---|---|
| `Button` | Every action. `primary`: the one main action of a row, panel or dialog, including answers to "needs you" such as Allow. Never two in one header: when a Work Item's Retry shows, it is the primary and its Move is `secondary`. `secondary` (the default): every other action. `danger`: removing something, named by what it removes ("Delete Bucket"). `alarm`: an action that can't be undone and costs work (Stop, Discard uncommitted changes, Clean Up that deletes unpushed work). `ghost`: quiet actions inside a row or header (Dismiss, Edit, collapse). `size="small"` inside dense rows. `pending` while it waits on the server: it shows a spinner, is `aria-busy` and can't be pressed again, and keeps its name. `asChild` draws a link as a button. |
| `ActionWithReason` | Any action that can be disabled: the reason shows beside it as text and in its tooltip, so it can be read without hovering. |
| `StatusPill` | A status in a row or a header: its lamp and its word, in the status's colour. `label` puts it in the screen's own words ("Allowlist to review"); the colour still comes from the status. |
| `Lamp` | A status's dot (or, for a status with no lamp, its square). Beside a word it is decorative; on its own, pass `label` and it is an image named by its status. |
| `SectionHeader` | The header over a group of rows: lamp, title and count, then a hint and actions. The heading's name is "<title> <count>". `sticky` keeps it at the top of a scrolling list. |
| `ListRow` | One 32px row of a plain list (Repo Bindings, settings), never a Work Item. `asChild` makes the row's own `<button>` or `<a>`; `selected` marks it `aria-current` with the neutral selection. |
| `DetailPanel` | The one Detail panel (ADR 0013) for a Work Item, placed beside its list in a flex row. Docked and non-modal: the list stays scrollable, selectable and live. Below about 1100px it overlays the list. Its width is dragged (or moved with the arrow keys, Home and End on its handle) between 440 and 720px and remembered per viewer, falling back to 440px without browser storage. It takes its role and name from its user: `role="dialog"` named by its `title` for a Work Item, `role="complementary"` with `label="Review of !<id>"` for a Review. The header holds `identity` ("Pipeline › Bucket"), `title`, `status` (the lamp and word, nothing more: other lines about the item go in a `DetailSection`) and `actions`; `id` lets the row that opens it name it in `aria-controls`. Escape and its close button call `onClose` and hand focus back to the row that opened it (or `returnFocus`); an Escape aimed at a dialog or dropdown above it, or typed in a text field, is left alone, so typed text is never lost. `autoFocus` moves focus onto the panel when it opens, for a list whose rows can't be tabbed to (the Work Item's strips); it still traps nothing. `onEscape` hears an Escape first and answers true when the screen took it itself, such as to close an inline confirmation in the panel, which leaves the panel open. It never closes itself on a live update. |
| `DetailSection` | One titled section of a Detail panel's body, a region named by its title, with any count, lamp, `hint` ("2 Closed") and actions. A pending Approval or Question comes first; the Transcript is always last. |
| `Confirm` | Asking before an action, in place of `window.confirm`: `const [ask, confirmation] = useConfirm()`, render `confirmation`, then `if (await ask({ question, detail, action })) …`. An `alertdialog` named by its question, with `detail` under it, a Cancel (focused, so Enter never confirms by mistake) and the action, `danger` unless `variant` says `primary` or `alarm`. Cancel and Escape answer false. A confirmation that lists what will be lost, such as Clean Up, stays inline instead. |
| `TypeMark`, `typeColour` | A Work Item's type where it isn't a strip (an Inbox row, a panel header): a holder-coloured mark and its short name. `typeColour(type)` draws a row's edge in the same `--work-item-*` colour. |
| `ApprovalRequests` | A Run's requests to use a tool, answered with Allow (primary) and Deny, with the "+ pattern" chip naming what Allow adds to which Allowlist. The request's lamp is amber; the buttons aren't. Answer them with `useApprovalAnswers` (`RunParts.tsx`). |
| `CleanUpConfirmation` | Clean Up's inline confirmation: what it deletes, where the Work Item goes, and any work that would be lost, with "Delete it all and Clean Up" as an alarm button when there is some. It stays inline, not a Confirm. Drive it with `useCleanUp` (`WorkItemPanel.tsx`). |
| `RunHistory`, `Transcript` | A Work Item's Runs, the Detail panel's last section: the totals, a tab per Run ("Bucket · status") and the chosen Run's live `Transcript` (`ds/Transcript.tsx`). The Transcript follows new entries only while it's scrolled to the bottom, so reading back is never interrupted, and a running Run's Nudge box sits under it. |
| `TextInput`, `TextArea`, `Choice` | A form's controls (`ds/Field.tsx`), each inside a `Field` from `form.tsx` for its label and hint: a one-line text, number or date box, a multi-line box, and a select (`Choice`, `ChoiceTrigger`, `ChoiceValue`, `ChoiceContent`, `ChoiceItem`, wrapping `ui/select`). One-line controls are 32px rows on `--surface-sunken`. |
| `ErrorBox` | What went wrong, in words: an action that failed or a screen that couldn't load, in `--error-text` on `--error-surface`. Every error box is one; a line of error text in a form reads `--error-text` alone. |
| `classes.ts` | Class lists for elements too plain to be components: `CODE` (monospace at the mono size), `PANEL` (a screen's plain console panel) and `CHECK` (a native checkbox or radio). |
| `DialogParts` | The inside of a form dialog (Copy, Raise Bug, Arrivals, the Question): `DialogHeader` with a `DIALOG_TITLE` title (sans, never the plate face), a `DIALOG_BODY`, `CONTROL` / `TEXT_AREA` / `MENU` / `MENU_ITEM` / `CHECK` for its fields, `NOTE` for small print, an `ErrorBox` for a failure, and a `DialogFooter` whose last button is the `primary` one. |

`Dialog` and `AlertDialog` in `ui/` are the panels every dialog shares: `--surface-overlay` with a subtle border over the
`--scrim`. A Dialog closes from its X, Escape or a click outside; an AlertDialog only from its own answers and Escape.

The statuses a lamp or pill can show are the `Status` keys in `ds/Status.tsx`, one per row of the table above, plus the
severity scale; their words are the ones the screens use today ("waiting", "awaiting approval", "Needs you", …).

No button is amber. A Run waiting on you shows amber on its lamp and pill; the Allow that answers it is a primary button.

## Strips

The flight strip marks a Work Item and nothing else: on the Board, in the Backlog, and wherever a Work Item is a card. Its
paper and holder tell its type. Settings and lists are plain rows and panels with
sans-serif titles. The stencil face (`--typeface-plate`) is for a few large headings at most, never row or panel titles.

Only a Work Item reads the strip roles:

| Role | What it colours |
|---|---|
| `--surface-strip` | Plain strip paper, and text reversed out of the ink on a strip. |
| `--strip-paper-story`, `-bug`, `-feature`, `-task`, `-issue`, `-other` | The paper, by Work Item type. |
| `--strip-holder-story`, `-bug`, `-feature`, `-task`, `-issue`, `-other` | The holder the paper sits in, by type. |
| `--text-on-strip`, `--text-on-strip-muted` | The ink written on the paper, and its quieter lines. |
| `--strip-rule` | The ruled lines between a strip's fields. |
| `--strip-stamp` | A rubber stamp in red ink on a strip. |
| `--strip-note-lined-up`, `--strip-note-waiting` | The handwritten note on a strip that is lined up, or waiting. |
| `--strip-lift` | The shadow under a strip lifted off the board (dragged or focused). |
| `--strip-run` | The Run written under a strip in its Bucket. |

The primitives behind them (`--strip-story`, `--holder-story`, `--paper`, `--ink`, …) stay in `tokens.css`.

## Spacing, sizes and radii

Components read these roles, never `--space-*`, `--corner-*` or `--size-*`. Each reads one primitive, so the look is the
4px grid's; a new need gets a role named for what it spaces or sizes.

| Role | Value | Use it for |
|---|---|---|
| `--gap-tight` / `--gap` | 4 / 8px | The space between a row's parts, and a chip's or code box's small inset. |
| `--gap-group` | 12px | Between a group's controls (a toolbar, a checkbox and its label) and under a heading's rule. |
| `--gap-loose` | 16px | Between a list's blocks and a panel's paragraphs. |
| `--gap-field` | 20px | Between a form's fields. |
| `--gap-section` | 24px | Between a screen's panels and sections. |
| `--pad-row` / `--pad-panel` | 12 / 16px | Inside a row or a small box; inside a panel or a Detail section. |
| `--pad-dialog` | 20px | Inside a dialog's header, body and footer. |
| `--pad-section` | 24px | Inside a form panel or settings group, and a dense list screen's gutter (Inbox). |
| `--pad-page` | 32px | A full screen's gutter (Settings, Repo Bindings). |
| `--pad-empty` | 40px | Around an empty state's words. |
| `--pad-scrim`, `--pad-dialog-close`, `--pad-select-indicator`, `--indent-list` | 40, 48, 32, 20px | A dialog's margin from the window, room for its ✕, room for a select's tick, and a list's indent. |
| `--row-height` / `--control-height-small` / `--header-height` | 32 / 24 / 48px | A row or control; a small button, chip or filter; a Pipeline's sticky header. |
| `--pill-height`, `--lamp-size`, `--spinner-size`, `--icon-size` | 20, 8, 12, 16px | A status pill or count badge, a lamp, a pending spinner, a Nav icon or checkbox. |
| `--mark-width` × `--mark-height`, `--bar-height` | 4 × 12, 4px | A Work Item type mark; a thin bar (the Instance band, a Usage gauge). |
| `--instance-square-size`, `--caret-width`, `--handoff-width`, `--file-status-width` | 32, 12, 20, 24px | The Instance square, a collapse caret's column, the arrow between Buckets, a changed file's status column. |
| `--resize-handle-width`, `--detail-panel-gutter`, `--transcript-min-height`, `--toast-offset` | 8, 48, 56, 24px | The Detail panel's handle and the window it always leaves; a Transcript's least height; a toast's lift off the bottom. |
| `--corner-strip`, `--strip-holder-width`, `--strip-id-width`, `--strip-nudge-hover` / `-selected` | 2, 4, 56, 4 / 8px | A Work Item strip's corners, holder, number column, and its offset when hovered or selected. |
| `--corner-tag` / `--corner-control` / `--corner-panel` / `--corner-pill` / `--corner-lamp` | 2 / 4 / 6px / round / round | A chip, inline code or mark; a control; a panel; a pill or badge; a lamp or spinner. |
| `--type-title` | 16px | A Detail panel's title (beside `--type-body`, `--type-dense`, `--type-mono`, `--type-label`, `--type-heading`, `--type-plate`). |

## Density

One density: `--type-body` (14px) text, `--type-dense` (13px) in dense lists, `--type-mono` (12px) monospace, the 4px grid,
and `--row-height` (32px) rows.

## Instance identity

`--instance-band` and `--instance-chrome` are neutral until the app colours them from the Instance's hue: a hash of the
Instance name picks one of `--instance-hue-0` to `--instance-hue-7`, which are kept clear of the lamp hues.

`instanceHue` in `ds/Instance.tsx` is the hash (the top 3 bits of the name's FNV-1a), so the same name always gets the same
hue. `useInstanceIdentity` sets `data-instance-hue` on `<html>`, which colours the roles, and copies `--instance-chrome`
into the `theme-color` meta for the PWA's window chrome. `InstanceBand` is the thin band across the top of the Nav;
`InstanceSquare` is the square with the name's initial, decorative beside the name and, with `label`, an image named
"Instance <name>" on its own in the rail.

## The Nav rail

Below 1200px the Nav is a 56px icon rail (`--nav-rail-width`; `--nav-width` above). The `rail:` Tailwind variant in
`index.css` styles that width. Every link and lamp keeps its accessible name there: hide words with `rail:sr-only`, never
`rail:hidden`. The rail keeps the band, the square, the lamps, the gauges and the Inbox count; the Pipelines list goes, as
the Board shows every Pipeline.
