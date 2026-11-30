# Strips mark Work Items only; the UI stays dark-only, on two layers of tokens

Supersedes the look parts of ADR 0007 ("shadcn/ui primitives under the strip board"): its last consequence, and its premise that the strip board is the look of the whole UI. ADR 0007's adoption of shadcn/Radix stands.

The flight-strip metaphor now marks one thing: a Work Item. Strips appear on the Board, in the Backlog and wherever a Work Item is shown as a card. Reviews, Findings, Assessments, Assessment Findings, settings and lists are plain console rows and panels with sans-serif titles. The stencil plate face is kept for a few large headings at most, never for row or panel titles. We picked this after a throwaway prototype (branch `prototype/look`) showed both looks on the Board, Reviews and an Assessment at 1440px and 800px: with strips everywhere the Reviews list reads as solid cream, and a strip stops telling you "this is a Work Item".

The UI stays dark-only. Tokens come in two layers: raw values (`--paper`, `--signal`, …), then role names that components use (`--surface`, `--text-muted`, `--status-needs-you`, …). Components use role names only, so a second theme stays possible later without touching components. No light theme or toggle is built now.

Focus rings and selection use the neutral foreground colour, never amber. Amber is kept for "needs you" (ADR 0015).

## Considered Options

- **Strips everywhere** (pull requests, Findings and Assessment Findings drawn as paper strips): prototyped and rejected; too loud in dense lists, and the strip stops meaning "Work Item".
- **Drop the metaphor**: rejected; on the Board, strips by type are the fastest way to read a Bucket, and nothing better was proposed.
- **Add a light theme now**: rejected under the feature freeze (ADR 0009); the role-token layer keeps the door open.

## Consequences

- Removes ADR 0007's "One dark theme: tokens are mapped once on `:root`, with no `.dark` class or theme toggle" and replaces it with the two-layer rule above. shadcn's semantic variables map onto role tokens, not raw ones.
- `--ring` and the selected-strip outline move from `signal` to the foreground colour.
