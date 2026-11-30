# Status Buckets write state back to Azure DevOps; Prompt Buckets never do

Buckets were first designed to exist only in the orchestrator, because agent steps such as "Analyze" and "Implement" don't correspond to ADO's states. We added a second kind, the Status Bucket, so the board can also move Work Items through their real ADO states without leaving the app. To keep this predictable, a Bucket is either a Prompt Bucket (runs Claude, writes nothing to ADO) or a Status Bucket (sets one ADO state, runs nothing), never both. A Status Bucket's state is picked from the Pipeline's project states, and a move is blocked if that state isn't valid for the Work Item's type. There is no per-type mapping of states.

## Considered Options

- **Mirror every Bucket to an ADO state**: rejected because agent steps aren't ADO states.
- **Optional state write-back on any Bucket**: rejected because a Bucket that both runs a Prompt and changes ADO makes it unclear what a drag will do.

## Amendment: State changes from the Backlog

The Work Item drawer can also set the State of a Work Item that is still in the Backlog, picked from the States its type allows in its project. This is the only write to ADO outside a Status Bucket. Once a Work Item is in a Pipeline, its State changes only through Status Buckets, so moving through a Pipeline stays predictable. We allowed this because triaging Backlog Work Items shouldn't mean leaving the app, and a Work Item in the Backlog has no Bucket whose meaning a State change could blur.

## Amendment: Prompt Buckets may post their results as comments

A Prompt Bucket can be set to post each finished Run's result to its Work Item as an ADO comment. This is the only write to ADO a Prompt Bucket makes, and it never changes the Work Item's State or any other field, so a drag into a Prompt Bucket still never changes where the Work Item is in ADO's process. We allowed it because the people following the Work Item in ADO should see what Claude found or did without opening the board. A comment ADO refuses is recorded on the Run, which stays finished.

## Amendment: Every Tracker follows these rules

Since ADR 0004 added GitHub as a second Tracker, everything above that says ADO applies to whichever Tracker a Work Item comes from. A GitHub Status Bucket reopens or closes the issue, the Backlog drawer's State change becomes close or reopen, and a Prompt Bucket's result comment goes on the issue, never on a pull request a Run opened.
