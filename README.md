# Claude Code Factory

A local, single-user board that runs [Claude Code](https://docs.claude.com/en/docs/claude-code) over your Azure DevOps
Work Items and GitHub issues. Work Items move through **Pipelines** of **Buckets**: a Prompt Bucket runs Claude Code on
the Work Item in its own git worktree, a Status Bucket sets the Work Item's State in its Tracker. The **Inbox** collects
everything that needs you: tool calls waiting for approval, questions Claude asked, failed Runs and finished Work Items.

It has two main screens:

- **Inbox**: the Runs that need you, with Approve/Deny, answers to Claude's Questions, Retry and Clean Up.
- **Board**: the Backlog of your Work Items, and a swimlane per Pipeline showing each Work Item in its Bucket, with its
  live Transcript in the drawer.

**Repo Bindings** and **Settings** set it up. The glossary is [`CONTEXT.md`](CONTEXT.md); the design notes are in
[`docs/`](docs/).

## Prerequisites

- **macOS or Linux**. On Windows, run it inside WSL2 (see [Windows (WSL2)](#windows-wsl2)); it refuses to start on Windows itself.
- [**Bun**](https://bun.sh) 1.2 or later.
- The [**`claude` CLI**](https://docs.claude.com/en/docs/claude-code/setup) on your `PATH`, signed in (run `claude` once and log in).
- **git**, and a local clone of each repository you want Claude to work in.
- For GitHub issues: the [**`gh` CLI**](https://cli.github.com) signed in (`gh auth login`), or a PAT (below).
- For Azure DevOps Work Items: the [**`az` CLI**](https://learn.microsoft.com/cli/azure/install-azure-cli) signed in (`az login`), or a PAT (below).

## Run it

```bash
bun install
bun start            # builds the PWA and serves it on http://127.0.0.1:4317
```

Open http://127.0.0.1:4317. You can install it as an app from the browser's address bar.

For development, `bun run dev` runs the API (port 4317, restarting on change) and Vite (http://127.0.0.1:5173, proxying `/api`).

Data lives in `data/claude-code-factory.sqlite` (override the folder with `CCF_DATA_DIR`). Delete it to start afresh.

## Windows (WSL2)

On Windows the board runs inside [WSL2](https://learn.microsoft.com/windows/wsl/install), exactly as on Linux, and you open it from a Windows browser at http://127.0.0.1:4317 (WSL forwards localhost). Native Windows isn't supported: there Stop couldn't let Claude wind down before ending it ([ADR 0016](docs/adr/0016-windows-through-wsl2-not-native.md)).

- Install `bun`, `claude`, `git`, `gh` and `az` **inside** WSL. The Windows ones, reachable under `/mnt/c`, won't work.
- Keep your clones and each Repo Binding's worktree root on the WSL filesystem (under `~`), not under `/mnt/c`, which is slow and loses file modes and case.
- For `scripts/service.sh`, turn on systemd: add `[boot]` and `systemd=true` to `/etc/wsl.conf`, then run `wsl --shutdown` from Windows. Instances start when WSL does, not at Windows sign-in.
- WSL usually has no Secret Service, so keep a fallback PAT in the Instance's own environment (below).

## First run

1. **Settings**: list your GitHub repositories as `owner/repo`, and/or set your Azure DevOps organization and projects.
   Save, and the Backlog fills with the open Work Items assigned to you.
2. **Repo Bindings**: bind each repository to its local clone, its base branch (e.g. `main`) and a worktree root, the
   folder where each Work Item gets its own worktree.
3. **Board**: add a **Pipeline** on a Repo Binding, then its Buckets. Give a Prompt Bucket its Prompt (`{workItem}`
   becomes the Work Item's URL) and review the Allowlist of tools its Runs may use without asking.
4. **Line Up** Work Items from the Backlog. Each enters the Pipeline once it has the **Ready Tag** (`ready-for-agent`
   unless changed under Settings), and Claude starts on it.
5. Watch the **Inbox** for anything that needs you.

## Run it as a service

`scripts/service.sh` runs two Instances as services (launchd agents on macOS, systemd user units on Linux), started at login and restarted if they die, from this checkout's built PWA:

| Instance | Address | Claude Code config | Azure CLI folder |
|---|---|---|---|
| `work` | http://127.0.0.1:4317 | `~/.claude-work` | `~/.azure-work` |
| `personal` | http://127.0.0.1:4318 | `~/.claude-personal` | `~/.azure-personal` |

Each Instance keeps its data in `~/Library/Application Support/claude-code-factory/<instance>/` on macOS, and in `~/.local/share/claude-code-factory/<instance>/` on Linux.

Each Instance runs Claude as the account signed in to its config dir (`CLAUDE_CONFIG_DIR=~/.claude-work claude` to sign in), and uses the Azure DevOps sign-in in its Azure CLI folder (`AZURE_CONFIG_DIR=~/.azure-work az login` to sign in); `install` stops until both folders exist. Each shows its name in the window title, the sidebar, the installed app's name and its notifications. All share your `gh` sign-in, the PATs in the OS secret store (unless one has its own) and git setup, so they can see the same GitHub Work Items: keep each Work Item in one Instance's Pipelines, and give each Instance's Repo Bindings their own worktree root (e.g. `…/worktrees-work` and `…/worktrees-personal`).

An Instance installed before it had an Azure CLI folder stays on `~/.azure` until you run `install` for it again. To keep an existing sign-in and its `az` extensions, copy that folder first (`cp -R ~/.azure ~/.azure-work`).

```bash
scripts/service.sh install work        # stop `bun start` first; moves data/claude-code-factory.sqlite into work
scripts/service.sh install personal
scripts/service.sh restart             # after pulling changes: installs dependencies, builds once, restarts every installed Instance
scripts/service.sh status
scripts/service.sh logs personal       # ~/Library/Logs/claude-code-factory/personal.log on macOS, journalctl on Linux
scripts/service.sh uninstall personal  # keeps its data
```

On Linux, a user unit runs only while you're signed in unless you run `loginctl enable-linger` once.

The service keeps the `PATH` of the shell you installed it from, so reinstall if `bun`, `claude`, `az`, `gh` or `git` move. Without the script, `CCF_INSTANCE_NAME` names an Instance.

## Signing in to Azure DevOps

The app uses the `az login` session in the Instance's Azure CLI folder, or in `~/.azure` when it runs without the script. Without one, it falls back to a PAT kept in the OS secret store, which every Instance shares. On macOS that's the Keychain:

```bash
security add-generic-password -U -s claude-code-factory -a ado-pat -w
```

On Linux it's the Secret Service (GNOME Keyring, KWallet), through `secret-tool` from `libsecret-tools`:

```bash
secret-tool store --label=claude-code-factory service claude-code-factory account ado-pat
```

To give one Instance a token of its own, or where there's no secret store, set `CCF_ADO_PAT` in the Instance's environment; it comes before the shared one. An Instance that `scripts/service.sh` runs on Linux reads its environment from `~/.config/claude-code-factory/<instance>.env` (lines like `CCF_ADO_PAT=…`; `chmod 600` it), so restart it after changing that file. **Settings** shows the command for the machine the board runs on.

Then set the organization and projects under **Settings**.

Changing a Work Item's State, from its drawer or by moving it into a Status Bucket, and posting a Run's result as a comment (when its Prompt Bucket is set to) write to Azure DevOps, so a PAT needs the **Work Items (Read & write)** scope.

## Signing in to GitHub

List repositories as `owner/repo` (on github.com) under **Settings** to turn GitHub on. The Backlog then holds your open issues assigned to you from them (never pull requests) next to any Azure DevOps Work Items, each card marked with its Tracker. Azure DevOps is on only while an organization is set, so a GitHub-only board leaves it empty. A GitHub Repo Binding is for one of those repositories, and its clone must have a remote pointing at it on github.com (HTTPS or SSH); its Pipelines take only that repository's issues, and `{workItem}` in their Prompts becomes the issue's URL.

The app uses your `gh` CLI sign-in (`gh auth login`; it runs `gh auth token`). Without one, it falls back to a PAT kept under its own name, in the Keychain on macOS:

```bash
security add-generic-password -U -s claude-code-factory-github -a github-pat -w
```

in the Secret Service on Linux:

```bash
secret-tool store --label=claude-code-factory-github service claude-code-factory-github account github-pat
```

or, as the Instance's own, in `CCF_GITHUB_PAT` in its environment, as for Azure DevOps.

A fine-grained PAT needs access to **Issues** on the listed repositories, read and write once you close or reopen issues or post Runs' results as comments; a classic one, the `repo` scope for private repositories. The app never runs `gh auth login` or `az login` itself.

The Nav shows an indicator for each Tracker that's on, saying whether the board is Connected (and through `gh`/`az` or the PAT), Signed out or Refused. Click it for the last error and the command that fixes it; losing a connection raises one notification until it's back.

Each Tracker is checked on its own: if one can't be reached, Refresh and each Poll Interval check still reload the other's Work Items, and Refresh names the one that failed.

Set a **Creation Cutoff** under **Settings** to keep old Work Items out of the Backlog: **Last 7 days**, **Last 30 days** and **Last 90 days** hide those created, in this machine's time zone, before the day that many days before today, moving on each day; **Custom** hides those created before the date you pick (no later than today), and stays put. It applies to both Trackers and takes effect on Save. It never touches Work Items in a Pipeline or Lined Up, nor Children or Predecessors; **All time**, the default, hides nothing. While another choice is set, the Backlog header says so, with a link to **Settings**.

## Lining Up

Pick Backlog cards with their checkboxes to **Line Up** them for a Pipeline in their project. They stay in the Backlog, showing why they're waiting, until they have the **Ready Tag** (`ready-for-agent` unless changed under **Settings**, matched in any case) and the Pipeline's first Bucket can accept Work Items. They then enter it on their own, oldest Lined Up first: straight away when you Line them Up, after each Backlog refresh, and when the first Bucket becomes ready. Dragging a Lined Up Work Item into a Pipeline enters it there instead.

## Running Claude

Runs call the `claude` CLI on your `PATH` (`claude -p --input-format stream-json --output-format stream-json`, with the Prompt as its first message), signed in as you. Each Work Item gets `ado-<id>/repo/` (a git worktree on `ado/<id>-<slug>`) and `ado-<id>/artifacts/` under the Repo Binding's worktree root; a GitHub issue gets `github-<number>/` the same way, on `github/<number>-<slug>`. From any Bucket, **Clean Up** (in its drawer) deletes that folder, the local branch and the Work Item's Runs, and puts it back in the Backlog (an out-of-scope Work Item leaves the board instead). It first lists any uncommitted files and unpushed commits it would delete, and is refused while a Run is running or waiting. It never touches remote branches, PRs or the Work Item in its Tracker.

Runs pass the Bucket's Allowlist as `--allowedTools`, and its model and effort, when set, as `--model` and `--effort`. Any other tool call goes through `--permission-prompt-tool` to a small MCP server the app starts on a free port on 127.0.0.1. The Run then waits until you Approve (which adds the call's exact pattern to the Bucket's Allowlist) or Deny it in the Inbox or the Work Item's drawer.

**Stop** sends Claude SIGINT, then SIGTERM 10 seconds later if it's still running. If the stopped Run left uncommitted changes, the Work Item stays locked until you **Discard** them (`git reset --hard` and `git clean -fd`) or **Commit as WIP** on its branch (hooks skipped).

While a Run is running, the box under its Transcript sends Claude a **Nudge**, heard Next (the default) or Now. The board holds a Next Nudge until every tool call under way has returned, or the turn ends, then writes it to Claude's input. A Now Nudge is written at once, after an interrupt that cancels the tool calls under way; they read as interrupted in the Transcript, just before the Nudge, and an Approval or Question Claude asks for as the interrupt lands is abandoned. A Run doesn't finish until Claude has replied after every Nudge; its result is that last reply, and its cost and tokens cover every turn. Until Claude hears a Nudge, its Withdraw button takes it back: Claude never hears it, and it stays in the Transcript marked withdrawn. A Nudge still waiting when its Run is Stopped, fails or is interrupted is marked *not heard*; Retry starts from the Prompt alone, and Clean Up deletes Nudges with their Runs.

## Notifications

Turn them on under **Settings**. When a Run finishes, fails or asks to use a tool, the app pushes an OS notification (Web Push, through the browser's push service) that stays on screen until you move, Retry, Stop, answer or Clean Up its Work Item; the open app closes it then (a push can't close one, so if the app isn't open then, you dismiss it yourself). A Run interrupted by the orchestrator stopping gets one too, asking you to Retry it. Clicking it opens the board on that Work Item. The app makes its VAPID keys on first start and keeps them in the database; if they change, the browser subscribes again by itself on its next start.

## Tests

```bash
bun test             # the in-process API against fake ADO and GitHub gateways, a scripted fake Claude Runner, a recording fake Push Sender and throwaway git repos, on a fresh SQLite database per test
bun run typecheck
bun run test:flows   # each screen's flows in headless Chromium against the same fakes (installs Chromium once, builds dist/web); see tests/flows/README.md
```

## License

[MIT](LICENSE)
