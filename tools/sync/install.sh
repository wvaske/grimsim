#!/usr/bin/env bash
# Sets up the grimsim sync program on a Steam Machine, Steam Deck or other Linux machine.
#   curl -fsSL https://your.server/download/install.sh | bash -s -- https://your.server [gs_key]
# Run it again to update the program; it keeps the settings it has.
set -euo pipefail

SERVER="${1:-}"
KEY="${2:-}"
if [ -z "$SERVER" ]; then
  echo "Give the server's address: install.sh https://your.server" >&2
  exit 1
fi
SERVER="${SERVER%/}"
command -v python3 >/dev/null || { echo "python3 is needed and was not found." >&2; exit 1; }

BIN="$HOME/.local/share/grimsim-sync/bin"
CONFIG="$HOME/.config/grimsim-sync.json"
mkdir -p "$BIN" "$HOME/.config/systemd/user"
curl -fsSL "$SERVER/download/grimsim_sync.py" -o "$BIN/grimsim_sync.py.new"
python3 -c "import ast,sys; ast.parse(open(sys.argv[1]).read())" "$BIN/grimsim_sync.py.new"
mv "$BIN/grimsim_sync.py.new" "$BIN/grimsim_sync.py"
echo "The program is at $BIN/grimsim_sync.py"

# one that already runs is stopped first: two would write the same saves
HAVE_SYSTEMD=0
if command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; then
  HAVE_SYSTEMD=1
  if systemctl --user is-active --quiet grimsim-sync; then
    systemctl --user stop grimsim-sync 2>/dev/null || true
    # if this does not get to the end, the one that ran is started again
    trap 'systemctl --user start grimsim-sync 2>/dev/null || true' EXIT
  fi
fi
# questions are asked at the keyboard, also when this script itself comes down a pipe
if (exec </dev/tty) 2>/dev/null; then TTY=/dev/tty; else TTY=/dev/null; fi

if [ -z "$KEY" ] && [ ! -f "$CONFIG" ]; then
  read -r -p "Sync key (gs_..., from the Sync program page): " KEY <"$TTY"
fi
if [ -n "$KEY" ] || [ ! -f "$CONFIG" ]; then
  # the key goes by the environment, not the command line, where other programs could read it
  # (with several save folders on this machine, it asks which one)
  GRIMSIM_SERVER="$SERVER" GRIMSIM_KEY="$KEY" python3 "$BIN/grimsim_sync.py" --init <"$TTY"
fi

echo "Sending your saves once..."
# a save that could not be sent now does not stop the installation: the program tries again by itself
python3 "$BIN/grimsim_sync.py" --once || echo "Not every save was sent (see above). The program keeps trying."
trap - EXIT

if [ "$HAVE_SYSTEMD" = 1 ]; then
  curl -fsSL "$SERVER/download/grimsim-sync.service" -o "$HOME/.config/systemd/user/grimsim-sync.service"
  systemctl --user daemon-reload
  systemctl --user enable grimsim-sync >/dev/null 2>&1
  systemctl --user restart grimsim-sync
  echo "Done. It now runs by itself whenever this machine is on."
  echo "  What it does:  journalctl --user -u grimsim-sync -f"
  echo "  Take it off:   systemctl --user disable --now grimsim-sync; rm -r ~/.local/share/grimsim-sync/bin ~/.config/grimsim-sync.json ~/.config/systemd/user/grimsim-sync.service"
else
  echo "Done, but this machine has no systemd user services, so it does not start by itself."
  echo "Run it with:  python3 $BIN/grimsim_sync.py"
fi
