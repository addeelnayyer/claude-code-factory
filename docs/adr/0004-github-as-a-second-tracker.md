# GitHub is a second Tracker, with open/closed as its only States

The board was built for Azure DevOps alone. We added GitHub issues as a second Tracker, so one board can hold Work Items from both. Each Pipeline still takes its Work Items only from the Tracker that hosts its repository: a GitHub Repo Binding's project is the repository itself, and its Work Items are that repository's open issues assigned to the user (never pull requests). A GitHub Work Item's State is open, closed as completed or closed as not planned, so a GitHub Status Bucket can only reopen or close an issue. In-progress steps are a Pipeline's Prompt Buckets, not GitHub States.

## Considered Options

- **The Status field of a GitHub Projects board as the State**: rejected for now. It is closest to ADO's states, but every repository would need a linked Project named in Settings, and the board's scope would gain a second dimension beside the repository.
- **Labels used as states (such as `status:in-progress`)**: rejected because GitHub doesn't enforce them, so a Status Bucket could set one without clearing the others.
- **Work Items from one Tracker with code in another (Azure Boards with a GitHub repository)**: rejected for now. It is a common setup, but it would separate a Pipeline's Tracker from its Repo Binding, which "Lined Up in its own project" and the Status Buckets' State list both depend on.
- **One Tracker per Instance**: rejected because Pipelines are already tied to one Repo Binding, so a mixed board needs no extra rule.

## Consequences

- A Status Bucket that closes an issue puts the Work Item out of scope at once, as ADO's closed states already do, so in practice it can only be a Pipeline's last Bucket.
- Each Tracker succeeds or fails on its own: a check that reaches GitHub but not Azure DevOps still refreshes the GitHub Work Items. A Tracker is turned on by configuring its scope in Settings (an ADO organization, or at least one GitHub repository).
- GitHub issue numbers are unique only within a repository, so a Work Item is identified by its Tracker and repository as well as its number.
