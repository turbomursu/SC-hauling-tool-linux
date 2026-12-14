#!/bin/sh
# Uninstalls SC Hauling Planner for the current user (what install.sh put in ~/.local):
#   sh uninstall.sh            removes the program, the command and the menu entries; keeps your settings and fixes
#   sh uninstall.sh --purge    removes ~/.local/share/sc-hauling-planner completely, your data too
# The udev rule for the MFD buttons (if you installed it) needs root: this prints the sudo command to remove it.
set -eu

PREFIX="$HOME/.local/share/sc-hauling-planner"
APP="$PREFIX/app"
BIN="$HOME/.local/bin/sc-hauling-planner"
APPS="$HOME/.local/share/applications"
RULE=/etc/udev/rules.d/70-sc-hauling-mfd.rules
PURGE=0
for a in "$@"; do
  case "$a" in
    --purge) PURGE=1 ;;
    -h|--help) sed -n '2,5p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf 'Unknown option: %s\n' "$a" >&2; exit 2 ;;
  esac
done

# A running planner: stop it first (its lock file has its process id).
LOCK="$PREFIX/hauling/desktop/app.json"
if [ -f "$LOCK" ]; then
  pid=$(sed -n 's/.*"pid" *: *\([0-9][0-9]*\).*/\1/p' "$LOCK" | head -n 1)
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && grep -q 'sc-hauling-planner' "/proc/$pid/cmdline" 2>/dev/null; then
    printf 'Stopping the running planner (process %s).\n' "$pid"
    kill "$pid" 2>/dev/null || true
    sleep 1
  fi
fi

rm -f "$BIN" "$APPS/sc-hauling-planner.desktop" "$APPS/sc-hauling-planner-mfd.desktop"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS" >/dev/null 2>&1 || true
if [ "$PURGE" = 1 ]; then
  rm -rf "$PREFIX"
  printf 'SC Hauling Planner and your data (%s) are removed.\n' "$PREFIX"
else
  rm -rf "$APP" "$APP.new" "$APP.old"
  printf 'SC Hauling Planner is removed. Your settings and fixes are kept in %s\n' "$PREFIX"
  printf '(sh uninstall.sh --purge, or delete that folder, to remove them too).\n'
fi
if [ -f "$RULE" ]; then
  printf '\nThe udev rule for the MFD buttons is still installed. To remove it:\n'
  printf '  sudo sh -c "rm -f %s && udevadm control --reload-rules"\n' "$RULE"
fi
