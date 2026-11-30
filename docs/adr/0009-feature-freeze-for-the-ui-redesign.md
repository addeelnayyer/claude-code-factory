# Features freeze while the whole UI is redesigned from one design artifact

**Status:** lifted. The freeze lifted when the last screen moved and the old components and tokens were deleted, in #333.

The web UI grew screen by screen: the strip board (ADR 0007), then Reviews, Arrivals, Assessments and Repo Bindings, each designed as it was built, some after throwaway prototypes (`prototype/board-ui`, `prototype/reviews-ui`, `prototype/arrivals-dialog`). The screens no longer read as one product. We redesign the whole UI from one design artifact, then move every screen onto it. To give the design a fixed target, features freeze at the tag `v1-freeze`. What the app does at that tag is written down in `docs/redesign/prd-v1.md` (why and for whom) and `docs/redesign/screen-inventory.md` (every screen's purpose, data, actions, states and flows). The design is drawn from those documents and checked against them.

During the freeze `main` takes only:

- bug fixes, with a test;
- docs (glossary, ADRs, the redesign documents);
- the redesign: shared design-system components, then one screen moved per pull request.

It takes no new features, no new screens, and no changes to the server's API or domain model made for the UI's sake. The redesign changes how things look and are laid out, not what the app does. A feature the redesign turns up goes in as an issue labelled `ready-for-human` and waits until the freeze lifts.

## Considered Options

- **A full PRD and SRS before designing**: rejected. `CONTEXT.md` and the ADRs already hold the domain rules a SRS would repeat, and a second copy goes stale. A thin PRD plus a screen inventory gives the designer what they use.
- **Redesign screen by screen as features keep landing**: rejected. That is how the screens drifted apart, and a target that keeps moving can't be designed for.
- **A rewrite on a long-lived branch**: rejected. It would drift from `main` and land as one change too large to review. Screens move one at a time on `main`, behind the same API.

## Consequences

- Before the tag, each open branch is merged or parked on purpose. Prototype branches stay as reference and are never merged.
- Each screen in the inventory gets a smoke test of its flows before it moves, so a missing action or state shows up as a failing test, not a user report.
- A design decision that replaces something in ADR 0007 (such as the strip-board look or the single dark theme) gets its own ADR superseding that part.
- The freeze lifts when the last screen has moved and the old components are deleted. That is recorded as a status change on this ADR.
