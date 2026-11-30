# Windows through WSL2, not native

The board ran only on macOS. We made Linux a first-class platform and support Windows only through WSL2, where it behaves exactly as Linux. On native Windows the app refuses to start and points to the WSL2 setup in the README.

## Considered Options

- **Native Windows (Bun on win32)**: rejected for now. Windows has no SIGINT for a child process, so Stop could only kill Claude outright instead of letting it wind down. It would also bring `.cmd` shims for `claude`, `gh` and `az`, backslash paths, git's long-path limits and the Credential Manager. That roughly doubles what must be built and tested, for little over what WSL2 already gives.
- **Native Windows as well as WSL2**: rejected for the same reasons. It can be revisited as its own decision.

## Consequences

- The fallback personal access token comes from `CCF_ADO_PAT` / `CCF_GITHUB_PAT` in the Instance's environment, which is that Instance's own, then from the OS secret store (Keychain on macOS, Secret Service through `secret-tool` on Linux), which all Instances share. Headless Linux and WSL2 often have no Secret Service, so the env var is what makes the fallback work there; a Linux service Instance reads it from its own environment file, since it never sees the installing shell's exports.
- Under WSL2, `claude`, `gh`, `az` and `git` must be the Linux installs, and clones and worktree roots should be on the WSL filesystem, not `/mnt/c`. `scripts/service.sh` uses systemd user units, which need `systemd=true` in `/etc/wsl.conf`; Instances start with WSL, not at Windows login.
