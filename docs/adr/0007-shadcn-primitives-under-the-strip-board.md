# shadcn/ui primitives under the strip board

Status: partly superseded. Its look and single-theme parts are replaced by ADR 0011; its shadcn/Radix adoption stands.

The web UI's interactive pieces were hand-rolled: the Question dialog, the Work Item drawer, MultiSelect, native selects, `role="tab"` tabs, `title=` tooltips and a `useDismiss` hook, with no focus trapping anywhere. We adopt shadcn/ui on Radix for their behaviour (focus, keyboard, ARIA, dismissal) and to build new screens faster, not for its look: shadcn's semantic variables (`--primary`, `--popover`, `--destructive`, `--ring`, …) are mapped onto the strip-board tokens in `index.css`, so nothing reads as shadcn's default neutral style. The domain pieces with no shadcn counterpart, the Work Item strips, Pipeline rows, Bucket bays and the Run log scope, stay hand-built.

## Considered Options

- **Keep hand-rolling primitives**: rejected; each one re-solves focus, keyboard and dismissal, and none had a focus trap.
- **Rebuild every component on shadcn**: rejected; the strips and bays are the board's identity and shadcn has nothing that fits them.
- **shadcn's default look**: rejected; it is the generic dark-zinc style the strip board replaced.
- **Base UI instead of Radix**: rejected; Radix is shadcn's mature default and nothing here needs Base UI.

## Consequences

- Generated components live in `src/web/components/ui/`, imported via an `@/` alias for `src/web`. The `form.tsx` class constants become `Button` and `Input` variants keeping their names (`primary`, `signal`, `alarm`, `danger`, `secondary`, `search`), and `useDismiss` goes once its callers are on Popover.
- The Question dialog stays undismissable on `AlertDialog`: Escape and outside clicks are blocked and it has no close button.
- Radix tooltips don't fire on disabled buttons or on touch, so a disabled action's reason is wrapped for the Tooltip and also shown as text beside the action.
- One dark theme: tokens are mapped once on `:root`, with no `.dark` class or theme toggle.
