#!/usr/bin/env bash
# Runs each Instance of the orchestrator as a service, a launchd agent on macOS or a systemd user unit on Linux: started at
# login, restarted if it dies, serving the built PWA from this checkout. Each Instance has its own port, Claude Code config
# dir and Azure CLI folder (so its own credentials) and data folder.
#
#   scripts/service.sh install <instance>    install dependencies and build, write the service and start it
#   scripts/service.sh uninstall <instance>  stop it and remove the service (its data stays)
#   scripts/service.sh restart [instance]    install dependencies and rebuild once, then restart that Instance or every installed one
#   scripts/service.sh status                what launchd or systemd says about each installed Instance
#   scripts/service.sh logs <instance>       follow its log
set -euo pipefail

INSTANCES="work personal"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LEGACY_DB="$REPO_ROOT/data/claude-code-factory.sqlite"

die() { echo "service.sh: $*" >&2; exit 1; }

# Sets PORT, CLAUDE_DIR and AZURE_DIR for the Instance, or dies if there's no such Instance.
instance_settings() {
  case "$1" in
    work) PORT=4317 CLAUDE_DIR="$HOME/.claude-work" AZURE_DIR="$HOME/.azure-work" ;;
    personal) PORT=4318 CLAUDE_DIR="$HOME/.claude-personal" AZURE_DIR="$HOME/.azure-personal" ;;
    *) die "unknown Instance '${1:-}' (expected one of: $INSTANCES)" ;;
  esac
}

# Each service manager defines: data_dir, installed, running, write_service <name> <bun>, start_service, stop_service,
# remove_service, restart_service, status_of, log_hint and follow_log. Both start services with a bare PATH, so each
# service gets this shell's, and finds bun, claude, az and git as this shell does.
case "$(uname -s)" in
Darwin)
  AGENTS_DIR="$HOME/Library/LaunchAgents"
  LOG_DIR="$HOME/Library/Logs/claude-code-factory"
  DOMAIN="gui/$(id -u)"
  label() { echo "com.claude-code-factory.$1"; }
  plist() { echo "$AGENTS_DIR/$(label "$1").plist"; }
  log_file() { echo "$LOG_DIR/$1.log"; }
  xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

  data_dir() { echo "$HOME/Library/Application Support/claude-code-factory/$1"; }
  installed() { [[ -f "$(plist "$1")" ]]; }
  running() { launchctl print "$DOMAIN/$(label "$1")" >/dev/null 2>&1; }
  write_service() {
    local name="$1" bun="$2"
    mkdir -p "$LOG_DIR" "$AGENTS_DIR"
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
  }
  start_service() { launchctl bootstrap "$DOMAIN" "$(plist "$1")"; }
  stop_service() { launchctl bootout "$DOMAIN/$(label "$1")" 2>/dev/null || true; }
  remove_service() { stop_service "$1"; rm "$(plist "$1")"; }
  restart_service() { if running "$1"; then launchctl kickstart -k "$DOMAIN/$(label "$1")"; else start_service "$1"; fi; }
  status_of() {
    local info state pid
    info="$(launchctl print "$DOMAIN/$(label "$1")" 2>/dev/null || true)"
    state="$(awk -F' = ' '/^\tstate = /{print $2}' <<<"$info" | head -1)"
    pid="$(awk -F' = ' '/^\tpid = /{print $2}' <<<"$info" | head -1)"
    echo "${state:-not loaded}${pid:+ (pid $pid)}"
  }
  log_hint() { log_file "$1"; }
  follow_log() {
    [[ -f "$(log_file "$1")" ]] || die "$1 hasn't logged anything yet"
    tail -n 100 -f "$(log_file "$1")"
  }
  ;;
Linux)
  command -v systemctl >/dev/null || die "systemctl isn't on PATH (under WSL2, set systemd=true in /etc/wsl.conf and restart WSL)"
  CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}"
  UNITS_DIR="$CONFIG_DIR/systemd/user"
  unit() { echo "claude-code-factory-$1.service"; }
  unit_file() { echo "$UNITS_DIR/$(unit "$1")"; }
  # The Instance's own environment, read at start if it exists: where it keeps its own PATs (CCF_ADO_PAT, CCF_GITHUB_PAT).
  env_file() { echo "$CONFIG_DIR/claude-code-factory/$1.env"; }
  # Unit values keep specifiers (%) literal. Environment= is double-quoted, with backslashes and quotes escaped; ExecStart
  # also keeps variables ($) literal; a path setting takes the path as it is.
  literal() { printf '%s' "$1" | sed -e 's/%/%%/g'; }
  quoted() { printf '"%s"' "$(literal "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"; }
  command_quoted() { quoted "$(printf '%s' "$1" | sed -e 's/\$/$$/g')"; }

  data_dir() { echo "${XDG_DATA_HOME:-$HOME/.local/share}/claude-code-factory/$1"; }
  installed() { [[ -f "$(unit_file "$1")" ]]; }
  running() { systemctl --user is-active --quiet "$(unit "$1")"; }
  write_service() {
    local name="$1" bun="$2"
    mkdir -p "$UNITS_DIR"
    cat >"$(unit_file "$name")" <<EOF
[Unit]
Description=claude-code-factory ($name)

[Service]
ExecStart=$(command_quoted "$bun") src/server/main.ts
WorkingDirectory=$(literal "$REPO_ROOT")
Environment=$(quoted "PATH=$PATH")
Environment=$(quoted "PORT=$PORT")
Environment=$(quoted "CCF_INSTANCE_NAME=$name")
Environment=$(quoted "CCF_DATA_DIR=$(data_dir "$name")")
Environment=$(quoted "CLAUDE_CONFIG_DIR=$CLAUDE_DIR")
Environment=$(quoted "AZURE_CONFIG_DIR=$AZURE_DIR")
Environment=$(quoted "CCF_ENV_FILE=$(env_file "$name")")
Environment=$(quoted "CCF_RESTART_COMMAND=systemctl --user restart $(unit "$name")")
EnvironmentFile=-$(literal "$(env_file "$name")")
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
EOF
  }
  start_service() { systemctl --user daemon-reload && systemctl --user enable --now "$(unit "$1")"; }
  stop_service() { systemctl --user stop "$(unit "$1")" 2>/dev/null || true; }
  remove_service() {
    systemctl --user disable --now "$(unit "$1")" 2>/dev/null || true
    rm "$(unit_file "$1")"
    systemctl --user daemon-reload
  }
  restart_service() { systemctl --user restart "$(unit "$1")"; }
  status_of() {
    local state pid
    { read -r state; read -r pid; } < <(systemctl --user show -p ActiveState -p MainPID --value "$(unit "$1")") || true
    echo "${state:-unknown}$([[ "${pid:-0}" != 0 ]] && echo " (pid $pid)")"
  }
  log_hint() { echo "journalctl --user -u $(unit "$1")"; }
  follow_log() { journalctl --user -u "$(unit "$1")" -n 100 -f; }
  ;;
*) die "runs on macOS (launchd) or Linux (systemd), not $(uname -s)" ;;
esac

installed_instances() { for i in $INSTANCES; do installed "$i" && echo "$i"; done; return 0; }
port_busy() {
  if command -v lsof >/dev/null; then lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
  else ss -Hltn "sport = :$1" 2>/dev/null | grep -q .; fi
}

# Installs the locked dependencies too: a pull may add one, and the service would die on start without it.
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
  if running "$name"; then
    stop_service "$name"
    # Stopping may return before the process has exited; wait for it to let go of the port.
    for _ in 1 2 3 4 5 6 7 8 9 10; do port_busy "$PORT" || break; sleep 1; done
  fi
  if port_busy "$PORT"; then
    die "port $PORT is in use (is \`bun start\` still running?); stop it and try again"
  fi

  build
  mkdir -p "$(data_dir "$name")"
  if [[ "$name" == work ]]; then adopt_legacy_db; fi
  write_service "$name" "$bun"
  start_service "$name"
  echo "Installed $name: http://127.0.0.1:$PORT (log: $(log_hint "$name"))"
}

uninstall() {
  local name="${1:-}"; instance_settings "$name"
  installed "$name" || die "$name isn't installed"
  remove_service "$name"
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
    restart_service "$name"
    echo "Restarted $name"
  done
}

status() {
  local names; names="$(installed_instances)"
  [[ -n "$names" ]] || { echo "No Instance is installed."; return; }
  for name in $names; do
    instance_settings "$name"
    echo "$name: $(status_of "$name"), http://127.0.0.1:$PORT"
  done
}

logs() {
  local name="${1:-}"; instance_settings "$name"
  follow_log "$name"
}

case "${1:-}" in
  install | uninstall | restart | logs) cmd="$1"; shift; "$cmd" "$@" ;;
  status) status ;;
  *) awk 'NR > 1 && !/^#/ { exit } NR > 1 { sub(/^# ?/, ""); print }' "$0" >&2; exit 1 ;;
esac
