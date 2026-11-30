# The design artifact lives in the repo, and colour means status only

ADR 0009 says the redesign works from one design artifact. That artifact is code and docs in this repo, not a separate design file:

- **Tokens**: `src/web/design/tokens.css`, imported by `index.css`, in the two layers of ADR 0011.
- **Primitives**: `src/web/components/ui/` (shadcn on Radix, ADR 0007).
- **Domain pieces**: `src/web/components/ds/`: Strip, Lamp, StatusLabel, Detail panel, Lane header, Bucket bay, Transcript, Confirm.
- **Specimen page**: `src/web/design.html`, dev-only, outside the router and left out of the production build. It shows every token, type size, status and component.
- **Rules**: `docs/design/README.md`.

No Storybook.

**Colour means status, never kind.** The kind of a thing (Prompt or Status Bucket, Work Item type, Finding kind) is shown by an icon or shape; a Work Item's type keeps its strip paper (ADR 0011). Every status is shown as a lamp plus its text label, never colour alone. Amber (`signal`) appears only where the user is needed.

| Status | Colour | Lamp |
|---|---|---|
| Run waiting (queued) | faint | steady |
| Run running | radar | pulsing |
| Run awaiting approval / awaiting answer | signal (amber) | pulsing |
| Run finished | phosphor | steady |
| Run failed | alarm | steady |
| Run interrupted / stopped | caution | steady |
| Bucket enabled | neutral | none |
| Bucket disabled | hatched bay, reason as text | none |
| Bucket's Allowlist waiting for review | signal | pulsing |
| Review lane Needs you | signal | pulsing |
| Review lane In flight | radar | steady |
| Review lane Ready to read | phosphor | steady |
| Review lanes Parked, No local clone | faint | steady |

Finding and Assessment severity has its own scale: alarm (high), caution (medium), muted (low).

## Consequences

- `window.confirm` (blocked move, Pipeline, Bucket and Repo Binding delete) is replaced by the shared Confirm, on Radix AlertDialog, keeping today's wording. Delete buttons use the danger variant and name what they delete.
- The two answers called "Approve" are told apart by wording (`CONTEXT.md`): a Run's Approval is answered Allow or Deny; the pull request vote is "Vote Approve", confirmed with "Vote Approve on !<id>?".
