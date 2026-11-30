# Work Items advance through their Pipeline on their own

The board was first built so that every move was the user's: a Run never moved its Work Item, and the user dragged it to the next Bucket after reading the result. We reversed that so a batch of Work Items can be relayed through a Pipeline unattended. A Work Item now advances to the next Bucket as soon as its Run in a Prompt Bucket finishes, or Azure DevOps accepts a Status Bucket's state, however it entered the Pipeline (dragged or Lined Up). Anything that isn't a clean success (a failed, interrupted or stopped Run, an Approval, a refused state, a next Bucket that can't accept Work Items) leaves it in place with a Sticky Notification, and the user takes over with Retry, Stop or a manual forward move, after which the relay continues on its own. Work Items Lined Up for a Pipeline enter it once they carry the Ready Tag and aren't Blocked; the board finds these by polling Azure DevOps, because a local app can't receive its webhooks.

## Considered Options

- **Auto-advance only for Lined Up Work Items, manual for dragged ones**: rejected because a Pipeline mixing both makes it unclear why one card moved and another didn't.
- **A Pipeline-level autopilot switch**: rejected because the user wants every Pipeline to relay; the choice that varies per Work Item is which Pipeline, not whether it relays.
- **A Hold on each Work Item to pause the relay**: rejected; Stop already leaves the Work Item in its Bucket until the user acts.

## Consequences

- Work Items already sitting in a Pipeline when this shipped don't advance until the user moves them once, so the first start doesn't trigger a burst of Runs.
- The Ready Tag and Blocked are checked only on entry. A Work Item that is re-Blocked or loses the tag mid-relay keeps going.
