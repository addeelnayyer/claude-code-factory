#!/usr/bin/env bash
# Runs each Instance of the orchestrator as a launchd agent: started at login, restarted if it dies, serving the built PWA
# from this checkout. Each Instance has its own port, Claude Code config dir and Azure CLI folder (so its own credentials)
# and data folder.
#
#   scripts/service.sh install <instance>    install dependencies and build, write the agent and start it
#   scripts/service.sh uninstall <instance>  stop it and remove the agent (its data stays)
#   scripts/service.sh restart [instance]    install dependencies and rebuild once, then restart that Instance or every installed one
#   scripts/service.sh status                what launchd says about each installed Instance
#   scripts/service.sh logs <instance>       follow its log
set -euo pipefail

INSTANCES="work personal"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LEGACY_DB="$REPO_ROOT/data/claude-code-factory.sqlite"
AGENTS_DIR="$HOME/Library/LaunchAgents"
LOG_DIR="$HOME/Library/Logs/claude-code-factory"
DOMAIN="gui/$(id -u)"

die() { echo "service.sh: $*" >&2; exit 1; }

# Sets PORT, CLAUDE_DIR and AZURE_DIR for the Instance, or dies if there's no such Instance.
instance_settings() {
  case "$1" in
    work) PORT=4317 CLAUDE_DIR="$HOME/.claude-work" AZURE_DIR="$HOME/.azure-work" ;;
    personal) PORT=4318 CLAUDE_DIR="$HOME/.claude-personal" AZURE_DIR="$HOME/.azure-personal" ;;
    *) die "unknown Instance '${1:-}' (expected one of: $INSTANCES)" ;;
  esac
}

label() { echo "com.claude-code-factory.$1"; }
plist() { echo "$AGENTS_DIR/$(label "$1").plist"; }
data_dir() { echo "$HOME/Library/Application Support/claude-code-factory/$1"; }
log_file() { echo "$LOG_DIR/$1.log"; }
installed() { [[ -f "$(plist "$1")" ]]; }
installed_instances() { for i in $INSTANCES; do installed "$i" && echo "$i"; done; return 0; }
loaded() { launchctl print "$DOMAIN/$(label "$1")" >/dev/null 2>&1; }
port_busy() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

# Installs the locked dependencies too: a pull may add one, and the agent would die on start without it.
build() { (cd "$REPO_ROOT" && bun install --frozen-lockfile && bun run build); }

# Moves the database `bun start` used into the work Instance, unless that Instance already has any of one.
adopt_legacy_db() {
  local target; target="$(data_dir work)/claude-code-factory.sqlite"
  [[ -f "$LEGACY_DB" ]] || return 0
  compgen -G "$target*" >/dev/null && return 0
  echo "Moving $LEGACY_DB into the work Instance"
  for suffix in "" -wal -shm; do
    [[ -e "$LEGACY_DB$suffix" ]] && mv "$LEGACY_DB$suffix" "$target$suffix"
  done
  return 0
}

install() {
  local name="${1:-}"; instance_settings "$name"
  local bun; bun="$(command -v bun)" || die "bun isn't on PATH"
  command -v claude >/dev/null || die "claude isn't on PATH"
  [[ -d "$CLAUDE_DIR" ]] || die "$CLAUDE_DIR doesn't exist; sign in with: CLAUDE_CONFIG_DIR=$CLAUDE_DIR claude"
  [[ -d "$AZURE_DIR" ]] || die "$AZURE_DIR doesn't exist; sign in with: AZURE_CONFIG_DIR=$AZURE_DIR az login"
  if loaded "$name"; then
    launchctl bootout "$DOMAIN/$(label "$name")" 2>/dev/null || true
    # bootout returns before the process has exited; wait for it to let go of the port.
    for _ in 1 2 3 4 5 6 7 8 9 10; do port_busy "$PORT" || break; sleep 1; done
  fi
  if port_busy "$PORT"; then
    die "port $PORT is in use (is \`bun start\` still running?); stop it and try again"
  fi

  build
  mkdir -p "$(data_dir "$name")" "$LOG_DIR" "$AGENTS_DIR"
  if [[ "$name" == work ]]; then adopt_legacy_db; fi

  # launchd starts agents with a bare PATH; this one finds bun, claude, az and git as this shell does.
  cat >"$(plist "$name")" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$(label "$name")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$bun")</string>
    <string>src/server/main.ts</string>
  </array>
  <key>WorkingDirectory</key><string>$(xml "$REPO_ROOT")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(xml "$PATH")</string>
    <key>PORT</key><string>$PORT</string>
    <key>CCF_INSTANCE_NAME</key><string>$name</string>
    <key>CCF_DATA_DIR</key><string>$(xml "$(data_dir "$name")")</string>
    <key>CLAUDE_CONFIG_DIR</key><string>$(xml "$CLAUDE_DIR")</string>
    <key>AZURE_CONFIG_DIR</key><string>$(xml "$AZURE_DIR")</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$(xml "$(log_file "$name")")</string>
  <key>StandardErrorPath</key><string>$(xml "$(log_file "$name")")</string>
</dict>
</plist>
EOF
  launchctl bootstrap "$DOMAIN" "$(plist "$name")"
  echo "Installed $name: http://127.0.0.1:$PORT (log: $(log_file "$name"))"
}

uninstall() {
  local name="${1:-}"; instance_settings "$name"
  installed "$name" || die "$name isn't installed"
  launchctl bootout "$DOMAIN/$(label "$name")" 2>/dev/null || true
  rm "$(plist "$name")"
  echo "Uninstalled $name; its data is still in $(data_dir "$name")"
}

restart() {
  local names
  if [[ -n "${1:-}" ]]; then
    instance_settings "$1"
    installed "$1" || die "$1 isn't installed"
    names="$1"
  else
    names="$(installed_instances)"
    [[ -n "$names" ]] || die "no Instance is installed"
  fi
  build
  for name in $names; do
    if loaded "$name"; then launchctl kickstart -k "$DOMAIN/$(label "$name")"; else launchctl bootstrap "$DOMAIN" "$(plist "$name")"; fi
    echo "Restarted $name"
  done
}

status() {
  local names; names="$(installed_instances)"
  [[ -n "$names" ]] || { echo "No Instance is installed."; return; }
  for name in $names; do
    instance_settings "$name"
    local info state pid
    info="$(launchctl print "$DOMAIN/$(label "$name")" 2>/dev/null || true)"
    state="$(awk -F' = ' '/^\tstate = /{print $2}' <<<"$info" | head -1)"
    pid="$(awk -F' = ' '/^\tpid = /{print $2}' <<<"$info" | head -1)"
    echo "$name: ${state:-not loaded}${pid:+ (pid $pid)}, http://127.0.0.1:$PORT"
  done
}

logs() {
  local name="${1:-}"; instance_settings "$name"
  [[ -f "$(log_file "$name")" ]] || die "$name hasn't logged anything yet"
  tail -n 100 -f "$(log_file "$name")"
}

case "${1:-}" in
  install | uninstall | restart | logs) cmd="$1"; shift; "$cmd" "$@" ;;
  status) status ;;
  *) awk 'NR > 1 && !/^#/ { exit } NR > 1 { sub(/^# ?/, ""); print }' "$0" >&2; exit 1 ;;
esac
