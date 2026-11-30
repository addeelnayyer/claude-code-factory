# One docked Detail panel for Work Items, Reviews and Assessments

The Work Item drawer (a 440px sheet), the Review drawer (its own overlay) and inline Assessment detail are replaced by one pattern, the Detail panel:

- It sits on the right, docked and non-modal: the list or Board beside it stays usable and keeps live updating. Its width can be dragged between 440 and 720px.
- Below about 1100px it becomes an overlay Sheet over the right of the page. It still does not trap focus for the whole page, and Escape closes it.
- It opens from the existing routes (`#/work-item/<id>`, `#/reviews/<id>`, `#/assessments/<id>`) and from selecting a row. Routes do not change.
- Layout: a header with the identity line, title, status lamp and label, then the actions with any disabled reason shown as text beside them; then a body of titled sections, with the Transcript always last. A pending Approval or Question shows in its own section at the top of the body.

The screens built on it:

- **Reviews**: a master–detail list (variant C of `prototype/reviews-ui`) grouped into the six Reviews groups of `CONTEXT.md`: Needs you, Ready to read, With author, In flight, Parked, No local clone. Needs you comes first. (Variant B had five lanes and no With author; the glossary and the flow tests win, and each group is a `region` named by it.) j/k move through the list.
- **Assessments**: a list of Repo Bindings with score, status and age; selecting one opens its Assessment in the Detail panel, replacing the inline expansion.

## Considered Options

- **A modal drawer (Reviews variant D)**: rejected; a modal blocks the list while live updates move it, which is when the user most needs to see it.
- **Inline expansion everywhere**: rejected; it moves the user's place in a live list each time a row grows or a new row arrives.
- **A full-page detail route**: rejected; routes must stay the same, and losing the list costs the triage flow.

## Consequences

- The Question dialog keeps its own undismissable AlertDialog (ADR 0007); it is not a Detail panel.
- The panel is one shared component in `src/web/components/ds/` (ADR 0015); each screen passes its header, actions and sections.
- Flow smoke tests (ADR 0010) find the panel by role and name, so it keeps each user's role and accessible name rather than one shared "Detail": for a Work Item, a `dialog` named by the Work Item's title; for a Review, a `complementary` region named "Review of !<id>". The panel takes both from the screen that uses it.
