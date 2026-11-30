# Nudges steer a live Run

A Run used to be one-shot: `claude -p` with the rendered Prompt on stdin, finished when Claude exited. To let the user steer a Run without Stopping it, a Work Item Run now keeps Claude's input open (`--input-format stream-json`) so the user can send Nudges while it is running, each heard either Next (once the tool calls under way finish) or Now (cancelling them). A Run no longer finishes on Claude's first result: it finishes only once Claude has replied after hearing every Nudge sent to it, and only then does the board close Claude's input, let it exit and advance the Work Item. The Run's result, its summary and any comment posted to the Tracker, is that last reply.

## Considered Options

- **Follow-ups as new Runs, resuming the finished Run's session with `--resume`**: rejected because a finished Run has usually already advanced its Work Item (ADR-0003), often starting the next Bucket's Run, so a follow-up would land in a Bucket the Work Item has left. It would only have worked for Runs that stay put.
- **Nudges to Reviews as well**: rejected; a Review's Findings should depend only on its pull request, and a Review restarts on every new commit, dropping any steering.
- **Only Next, with Stop for anything more urgent**: rejected; the user wants to redirect a Run that is heading the wrong way without losing it, which Stop can't do.
- **Nudging while a Run awaits an Approval or an answer**: not offered, since the board holds the user's attention on the Approval or Question until it is answered.

## Consequences

- A Nudge can make a Run last longer than it would have, holding its slot under the Run Limit.
- A Nudge still unheard when its Run is Stopped, fails or is interrupted is never heard, and isn't sent again by Retry.
- Raw `claude -p --input-format stream-json` input takes the Agent SDK's user-message shape, and works with `--resume`, `--permission-prompt-tool`, `--allowedTools` and `--append-system-prompt` (checked against Claude Code 2.1.306, #152). Its `priority: "now"` doesn't cancel the tool calls under way, though, so a Now Nudge is an interrupt control request followed by the message. The interrupted turn ends with an error `result`, which isn't the Run's.
- Each `result` on that input reports its own turn's `usage` but the process's running `total_cost_usd` (checked against Claude Code, #153), so a Run's tokens add up its turns and its cost is its last result's.
