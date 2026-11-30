# Claude Code Factory

A personal, local board for Work Items from Azure DevOps and GitHub. Each Work Item moves forward through a Pipeline of Buckets. Some Buckets run Claude Code with a Prompt; others set the Work Item's State in its Tracker.

## Language

### Board

**Tracker**:
The system a Work Item lives in: Azure DevOps or GitHub. One board can hold Work Items from both, but each Pipeline's Work Items all come from the Tracker that hosts its repository.
_Avoid_: Provider, source

**Work Item**:
An item assigned to the user that isn't closed, from the scope configured in Settings: in Azure DevOps, a user story, feature, bug or task from the configured organization and projects; in GitHub, an issue (never a pull request) from the configured repositories. Once it is in a Pipeline, it stays on the board even if it later falls out of that scope (closed, reassigned or in a project Settings no longer cover). It is then marked out of scope and can no longer move between Buckets or run again; Cleaning it Up then takes it off the board altogether.
_Avoid_: Ticket, task (when meaning any type), story

**State**:
Where a Work Item is in its Tracker's process. In Azure DevOps it is a state such as "New", "Active" or "Dev In Progress"; each project's process defines its own states for each Work Item type, and the same name in different projects or types counts as one State. In GitHub it is open, or closed as completed or as not planned.
_Avoid_: Status (reserved for Status Bucket)

**Child**:
An item directly under a Work Item in its Tracker (in GitHub, a sub-issue), whoever it's assigned to and whatever its State. Children are shown with the Work Item for a quick view of progress, but they are never on the board themselves.
_Avoid_: Subtask, child task, child Work Item

**Predecessor**:
An item linked to a Work Item as one that must be done before it can start: in Azure DevOps a predecessor link, in GitHub an issue it is blocked by. Its project, assignee and type don't matter, and it is never on the board itself just for being a Predecessor.
_Avoid_: Dependency, blocker (as a noun for the item)

**Blocked**:
A Work Item is Blocked while any of its Predecessors is not yet resolved, completed or removed in its Tracker (in Azure DevOps a State its process counts as resolved, completed or removed, such as "Resolved", "Done", "Closed" or "Removed", or one of the Unblocking States for the Predecessor's type; in GitHub closed for either reason). It stops being Blocked when every Predecessor gets there or its link is removed. Whether it is Blocked is worked out again at each Backlog refresh.
_Avoid_: Waiting, on hold

**Unblocking States**:
Azure DevOps States, chosen in Settings for each Work Item type, that count as done for a Predecessor even though its process counts them as still in progress, such as "DEV - Completed" for a Task or "Resolved" for a User Story in a process that files them that way. They are picked from the States each type has in the configured projects, and the same name counts in every project. States the process already counts as resolved, completed or removed always count and can't be left out. None are chosen until the user picks them, and a change takes effect at the Backlog refresh that saving it starts. GitHub has none: a closed issue is done.
_Avoid_: Done States, resolved states

**Backlog**:
The pool of Work Items that aren't in any Pipeline yet and, unless Lined Up, were created on or after the Creation Cutoff.
_Avoid_: Unassigned

**Creation Cutoff**:
The earliest creation date a Work Item can have to show in the Backlog, chosen in Settings for the whole board and both Trackers: All time (no cutoff, unless changed), the last 7, 30 or 90 days, or a Custom date no later than today. The last-N-days choices roll forward with each check of the Trackers; a Custom date stays fixed. A Work Item created on the cutoff day itself, in this machine's time zone, still shows. It only keeps Work Items out of the Backlog: one already in a Pipeline or Lined Up is never put out of scope or dropped for its age, and Children and Predecessors are shown and counted whatever their age. While it is set, the Backlog says so.
_Avoid_: Date filter, since-date, age filter

**Ready Tag**:
The tag that marks a Work Item as ready for Claude to work on, `ready-for-agent` unless changed in Settings: an Azure DevOps tag, or a GitHub label of the same name. Whoever triages the Work Item in its Tracker sets it.
_Avoid_: Label, ready label

**Lined Up**:
A Backlog Work Item the user has picked a Pipeline for, in its own project. It enters that Pipeline's first Bucket on its own once it has the Ready Tag, isn't Blocked and the first Bucket can accept Work Items; until then it waits in the Backlog showing why. Both are checked only on entry. It stops being Lined Up if the user clears the Pipeline, the Pipeline is deleted or the Work Item leaves the Backlog, and isn't remembered if it comes back. Dragging a Work Item into a Pipeline instead enters it straight away, without either check.
_Avoid_: Assigned, queued, scheduled

**Arrival**:
A Work Item seen in the Backlog for the first time between two checks of its Tracker, in a project this Instance has a Pipeline for, whether it was just created, just assigned to the user or newly in scope for another reason. One that comes back to the Backlog after Clean Up is not an Arrival, and nor is anything already there when the board starts tracking Arrivals, or brought in by a change to Settings (a wider Creation Cutoff, a new project or repository). Arrivals are put to the user together, whatever the Backlog Filter and in Backlog Order, all ticked, in one section per project, each with its own Pipeline, to Line Up with or without the Ready Tag. A section starts on the Pipeline last used to Line Up its project's Work Items, from anywhere, or the project's first if that one is gone or there's none; it can be left out, and its Arrivals stay pending. Each section is Lined Up apart, so one refused stays pending without costing the others. They pile up while the board isn't open and are put to the user again on each new Arrival and each visit. An Arrival stays one until the user Lines it Up or Passes it, or it otherwise leaves the Backlog, enters a Pipeline or loses the last Pipeline of its project; closing the dialog, reloading or another check never ends one. Once ended it is never an Arrival again. Each Instance keeps its own Arrivals.
_Avoid_: New ticket, new item, new Work Item

**Pass**:
Ending Arrivals the user doesn't want to Line Up. They stay in the Backlog as ordinary Work Items, nothing changes in their Tracker, and they can still be Lined Up from the Backlog. It can't be undone and asks for no confirmation.
_Avoid_: Ignore, Skip (that is for Questions), Dismiss (that is for Runs in the Inbox)

**Picked**:
A Backlog Work Item the user has ticked, alone or with others, to Line Up for one Pipeline or to clear from the one it is Lined Up for. A Shift-click picks or unpicks every Work Item the Backlog shows from the last one clicked to this one. A Picked Work Item stops being Picked once the Backlog no longer shows it. Picked Work Items can be Lined Up or cleared only when they all come from one project of one Tracker. Picks end once they are Lined Up or cleared, and aren't remembered between visits.
_Avoid_: Selected (that is the one Work Item whose drawer is open), checked

**Backlog Filter**:
The search text and the types, project, tag, sprint and States chosen to narrow the Backlog. A Work Item matches when it is any one of the chosen types, as with States; the same type name from either Tracker counts as one type. For a GitHub Work Item, its type is its issue type (or "Issue" when it has none), its project its repository, its tags its labels, its sprint its milestone, and the States offered for it are open and closed. It is remembered on this machine between visits. A chosen value the Backlog no longer offers, such as a project removed from Settings or a sprint with no Work Items left, is dropped and stays dropped.
_Avoid_: Saved view, query

**Backlog Order**:
Whether the Backlog lists its Work Items oldest or newest first, by when each was created in its Tracker; oldest first unless changed. Work Items whose creation date isn't known yet come last either way. It is not part of the Backlog Filter, so clearing filters keeps it, and it is remembered on this machine between visits.
_Avoid_: Sort

**Poll Interval**:
How often, in minutes, the board checks its Trackers on its own while the server is running, 5 unless changed in Settings. Each check reloads the Backlog and lets Lined Up Work Items enter, just as Refresh does; Refresh still checks straight away. A check is skipped while one is still under way, and one that can't reach a Tracker changes nothing for that Tracker's Work Items.
_Avoid_: Sync, schedule

**Pipeline**:
An ordered sequence of Prompt Buckets and Status Buckets, in any mix, that the user designs for a batch of Work Items. It is tied to one Repo Binding, and therefore to that repository's Tracker and project (in GitHub, the repository itself is the project). A Work Item is in at most one Pipeline at a time and moves only forward, to the next Bucket. It advances on its own as soon as its Run in a Prompt Bucket finishes, or its Tracker accepts a Status Bucket's State; anything else (a failed, interrupted or stopped Run, an Approval, a refused state) leaves it in place for the user. It stops at the last Bucket.
_Avoid_: Flow, workflow, playbook, board

**Copy**:
Making a new Pipeline from an existing one, on any Repo Binding of this Instance (the original's own unless the user picks another), under a name the user gives (offered as "<original> (copy)"). It has the same Buckets in the same order, each with its name, Prompt (or none), model, effort and post-result setting, and each Prompt Bucket keeps its Allowlist. Each Status Bucket sets a State of the copy's project that the user picks, offered as the State of the same name (matched case-insensitively) when there is one; a Pipeline with Status Buckets can't be copied until each has one, nor while the copy's project States can't be read. On the original's own Repo Binding each keeps its review as it was: one awaiting review still awaits it. On another, each Prompt Bucket with a Prompt awaits review again, of its copied Allowlist alongside what Claude proposes for the new repository. Nothing else comes along: no Work Items, Lined Up Work Items, Runs, Approvals, Questions or Dismissals. It is made in one go or not at all, any Pipeline can be copied, Work in Progress or not, and the copy owes nothing to the original afterwards.
_Avoid_: Clone (that is a repository's local clone), duplicate

**Bucket**:
One step in a Pipeline. Every Bucket is either a Prompt Bucket or a Status Bucket.
_Avoid_: Lane, stage, column

**Work in Progress**:
A Pipeline is Work in Progress while any of its Buckets holds a Work Item, out-of-scope ones included, except one whose Run finished in the last Bucket and was Dismissed. Lined Up Work Items don't count: they are still in the Backlog. The board can show only Work in Progress Pipelines, remembered on this machine between visits; a Pipeline just created, copied or jumped to from the navigation stays shown until the user leaves the board, and the Pipelines listed for navigation and for Lining Up are never narrowed.
_Avoid_: WIP, active, occupied

**Prompt Bucket**:
A Bucket that starts a Run when a Work Item enters it. It can't accept Work Items until its Prompt is written and the Allowlist for that Prompt has been reviewed. It can optionally set the Claude model its Runs use, from those its Instance's Claude Code offers, and an effort that model supports (otherwise Claude Code's own default), and post each finished Run's result as a comment on the Work Item in its Tracker.
_Avoid_: Agent bucket, action bucket

**Status Bucket**:
A Bucket bound to one State from the Pipeline's project, such as "Dev In Progress" or "Done" in Azure DevOps, or open, closed as completed or closed as not planned in GitHub. The State is picked when the Bucket is created, or when its Pipeline is Copied. Moving a Work Item into it sets that State on the Work Item in its Tracker, and the move is blocked if the State isn't valid for that Work Item's type.
_Avoid_: State column, sync bucket

### Execution

**Prompt**:
The instruction template that a Prompt Bucket runs. Each Prompt Bucket has exactly one.
_Avoid_: Prompt rule, instruction

**Prompt Token**:
A placeholder in a Prompt that is replaced before the Run starts. The only one is `{workItem}`, which becomes the Work Item's URL. Everything else comes from the Bucket's configuration.
_Avoid_: Variable, placeholder

**Run**:
One Claude Code CLI execution, for one Work Item in one Prompt Bucket.
_Avoid_: Job, execution, task

**Transcript**:
What a Run did, in order: Claude's messages, and the tool calls it made between them with their results. Consecutive tool calls read as one entry summarising them ("Read 2 files, ran 3 commands"), opened to see each call; a subagent reads as a single call with its final result. Each Approval and Question reads as its own entry, with what came of it, where the Run made it, and each Nudge as the user's own message, where it was sent. While the Run is active, the Transcript ends with what Claude is doing now.
_Avoid_: Log, console, session

**Run Limit**:
The most Runs that execute at once across the board, 10 unless changed in Settings. A Run started beyond it, or while the Claude Connection isn't Connected, is queued, shown as "waiting", and starts on its own when a slot frees up and the Claude Connection is Connected, oldest first, except that a Resume the board started on its own goes first. A Work Item with a queued Run can't move, just like one with a running Run.
_Avoid_: Concurrency, pool size

**Usage Limit**:
The share of the Claude plan's 5-hour and weekly allowance used so far, as Claude last reported it during a Run. It covers all of the user's Claude usage, not only Runs, but it is only as fresh as the latest Run.
_Avoid_: Quota, rate limit

**Stop**:
Halting an active Run: Claude gets SIGINT, then SIGTERM if it hasn't exited after a timeout. The Run stays active until Claude has exited, and is then stopped. If it left uncommitted changes in the worktree, they lock the Work Item (no moves, Retry or Prompt changes to its Bucket) until the user discards them or commits them as WIP on the Work Item's branch.
_Avoid_: Cancel, kill, abort

**Repo Binding**:
The link from one repository in a Tracker to its local clone on this machine. It also records the base branch that worktrees start from (the remote's copy of it, so the user's unpushed local commits never reach a Work Item's branch) and the root folder where they are created.
_Avoid_: Repo mapping, workspace

**Allowlist**:
The set of tools that a Prompt Bucket's Runs may use without asking. It starts with a read-only baseline (Read, Grep, Glob, `git status`, `git diff`) that the user can edit, and it grows permanently whenever the user Allows a tool during a Run. It never allows AskUserQuestion or ExitPlanMode: a Run always puts those to the user, and approving one doesn't add it. Whenever a Prompt is saved, Claude reads it and proposes the tools its Runs will need; the Bucket accepts no Work Items until the user has reviewed that proposal, which flags risky entries such as pushes, deletions and commands that change a Tracker.
_Avoid_: Permissions, whitelist

**Approval**:
A tool call outside the Allowlist that a Run asks the user about. The Run awaits approval until the user answers: Allow allows the call and adds its exact pattern to the Bucket's Allowlist (except for AskUserQuestion and ExitPlanMode); Deny tells Claude no, and the Run continues. One Claude asks for as a Now Nudge cuts its turn short is abandoned, never put to the user, as is a Question asked then.
_Avoid_: Permission prompt, consent; Approve as its answer

**Question**:
Something a Run asks the user mid-Run, made of one to four choices that each offer a few options plus a free-text "Other". The Run waits until the user Answers, by picking options, or Skips, optionally with a note; either way the Run continues. Pending Questions are put to the user one at a time, oldest first, and hold their attention until each is Answered, Skipped or its Run is Stopped. A Question still pending when its Run ends is abandoned. A Question is never an Approval: it is always put to the user and never touches the Allowlist.
_Avoid_: AskUserQuestion prompt, approval

**Nudge**:
Something the user tells an active Work Item Run mid-Run, to steer it without Stopping it. It can be sent only while the Run is running: not while it is queued, awaiting approval or awaiting an answer, nor once it has ended. It is sent from the Run's Transcript, either to be heard Next (once the tool calls under way finish) or Now (cancelling the tool calls under way, after which the Run carries on). It reads in the Transcript as the user's own message, where it was sent, marked waiting until Claude hears it. Until then the user can withdraw it, and it stays in the Transcript marked withdrawn; a Next Nudge can't be turned into a Now one. A Run doesn't finish, and so doesn't advance, until Claude has heard every Nudge sent to it; one still unheard when the Run is Stopped, fails or is interrupted is never heard, and is marked so. The Run's result is then Claude's last reply. A Nudge belongs to its Run alone: Retry doesn't send it again, and it never changes the Bucket's Prompt.
_Avoid_: Message, follow-up, reply, prompt

**Work Item Folder**:
The one folder that holds everything created for a Work Item: its worktree and its artifacts. Clean Up deletes it.
_Avoid_: Workspace, sandbox

**Clean Up**:
Taking a Work Item out of its Pipeline, from any Bucket, and deleting everything made for it on this machine: its Work Item Folder, its local branch and its Runs. It goes back to the Backlog, not Lined Up, and placing it again starts afresh; an out-of-scope Work Item leaves the board instead. It is refused while a Run is active or queued. Uncommitted changes and commits that no remote and no other local branch hold are deleted too, but only once the user confirms a warning that names them; commits another branch still holds aren't lost, so they are never named, and nor are commits whose changes the base branch already has, as after a squash or rebase merge of the Work Item's pull request; the check reads the remote's latest copy of the base branch when it can reach it. This holds whichever branch or commit the worktree is on: if a Run left it off the Work Item's branch, such as on the base branch, commits only its checkout holds are named too, and nothing else stops Clean Up. It never touches anything remote: the Work Item's State and comments in its Tracker, remote branches and pull requests all stay as they are. For a pull request on the Reviews screen, Clean Up deletes its folder, worktree, Reviews and Findings instead, and it is then reviewed again afresh; it is refused while a Review is active or queued, and never touches Azure DevOps.
_Avoid_: Remove, reset, discard

**Sticky Notification**:
An operating-system notification, raised through the browser, telling the user a Run, a Tracker Connection or the Claude Connection needs attention. It stays on screen until the user moves or acts on the Work Item, or until the connection is Connected again. It names the Instance it came from.
_Avoid_: Toast, alert

**Chime**:
A sound the Instance plays on this machine when a Run starts waiting on the user with a Question or an Approval, whether or not the board is open or in front of them. While any Question or Approval is still pending it plays again every Chime Interval: once for all of them, never once each. A new one plays straight away and starts the interval over. It stops once nothing is pending. It is on unless turned off in Settings.
_Avoid_: Alert, beep, sound notification

**Chime Interval**:
How many minutes apart the Chime repeats while a Question or Approval is pending, 2 unless changed in Settings.
_Avoid_: Reminder, nag interval

**Inbox**:
The Work Items in a Pipeline whose latest Run needs the user: awaiting approval, failed, finished but unable to advance, or finished in the last Bucket. A Work Item leaves the Inbox when the user acts on it, or, for a Run finished in the last Bucket, when the user Cleans it Up or Dismisses it.
_Avoid_: Queue, notifications

**Dismiss**:
Taking a Run that finished in its Pipeline's last Bucket out of the Inbox without Cleaning Up its Work Item, which stays in that Bucket. It hides only that Run: a later Run that needs the user shows up again. It is kept by the board, not the browser.
_Avoid_: Archive, acknowledge, mark done

### Setup

**Tracker Connection**:
How the board is signed in to one enabled Tracker, shown on every view. It is Connected (through the `az` or `gh` sign-in, or a personal access token: the Instance's own, else the one all Instances share), Signed out (none of these), or Refused (signed in, but the Tracker rejects the sign-in or can't be reached). It is updated by every call the board makes to the Tracker, including each Poll Interval check, and by Check again; losing it raises a Sticky Notification once. The board shows the command that fixes it but never signs in on the user's behalf.
_Avoid_: Auth status, login, health

**Claude Connection**:
How an Instance is signed in to its Claude Code account, shown on every view. It is Connected, Signed out (no sign-in, or one that expired and couldn't be refreshed) or Refused (signed in, but Claude rejects the sign-in or can't be reached). It is updated by each Poll Interval check, by Check again and by any Run that fails to sign in; losing it raises a Sticky Notification once. It names the account's email. Like a Tracker Connection, the board shows the command that fixes it but never signs in or out on the user's behalf; the user runs the command themselves, then Checks again. While it isn't Connected, new Runs wait as they do beyond the Run Limit and start on their own once it is Connected again; Runs that already failed stay failed.
_Avoid_: Auth status, login, Claude account

**Instance**:
One running orchestrator with its own name, Claude Code account, Azure DevOps sign-in, board and address. Pipelines, Settings, Runs and notifications belong to one Instance and are never shared. All Instances share the user's GitHub sign-in and personal access tokens, so they see the same GitHub Work Items, unless an Instance has a token of its own, which it uses instead; each reaches Azure DevOps through its own sign-in, or through the shared token when it has none. The user keeps each Work Item in only one Instance.
_Avoid_: Profile, tenant, account
