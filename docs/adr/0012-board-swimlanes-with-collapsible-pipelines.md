# The Board scales by collapsing Pipeline swimlanes, and moves by button as well as drag

The Board keeps its shape: the Backlog column, then one swimlane per Pipeline with its Buckets side by side (variant A of the `prototype/board-ui` branch). To scale to many Pipelines and Buckets:

- Each Pipeline row can be collapsed. A collapsed row shows each Bucket's name, its Work Item count and a lamp per Run. Collapsed state is remembered per browser (localStorage); it is a view preference, not domain data.
- `#/pipeline/<id>` expands that Pipeline and scrolls to it. Routes do not change.
- Pipeline and Bucket headers are sticky while their content scrolls.
- The Detail panel (ADR 0013) has a "Move to <next Bucket>" button that does what dropping on that Bucket does, through the same move call, and shows the same move-check reason as text when the move is blocked. Drag and drop stays.

Live updates re-render rows in place: collapse state, scroll position, selection and the open Detail panel survive a `board.changed` event.

## Considered Options

- **Inbox plus a Pipeline × Bucket matrix (variant B)**: rejected; it hides the strips and makes the Board a table, losing the one place the metaphor earns its keep (ADR 0011).
- **Flow graph with chips (variant C)**: rejected; best for showing Bucket order, worst for reading many Work Items, and the heaviest to build and test.
- **Pagination or a Pipeline picker**: rejected; it hides Pipelines that need the user, while a collapsed row still shows their lamps.
