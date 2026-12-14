#!/bin/sh
# Installs SC Hauling Planner for the current user; no root needed. Run it from the unpacked release folder:
#   sh install.sh
# Puts the program in ~/.local/share/sc-hauling-planner/app (your settings and fixes go next to it, in
# ~/.local/share/sc-hauling-planner, and are kept by updates), the command ~/.local/bin/sc-hauling-planner
# (--mode window|mfd) and two menu entries: the desktop window and the MFD screens.
# Installing again updates the program. Only checks other software and says what is missing; installs nothing else.
# The MFD buttons need a udev rule, which needs root: this prints the one sudo command for it instead of running it.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
PREFIX="$HOME/.local/share/sc-hauling-planner"
APP="$PREFIX/app"
BIN_DIR="$HOME/.local/bin"
BIN="$BIN_DIR/sc-hauling-planner"
APPS="$HOME/.local/share/applications"
RULE=70-sc-hauling-mfd.rules
NODE_MIN=20

say() { printf '%s\n' "$*"; }
# Quotes for sh: 'it'\''s'
shq() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
# Quotes for a .desktop Exec line
dq() { printf '"%s"' "$(printf '%s' "$1" | sed 's/[\\"`$]/\\\\&/g')"; }

if [ ! -f "$HERE/app/src/app.mjs" ]; then
  say "Run this from the unpacked release folder (app/src/app.mjs was not found next to install.sh)." >&2
  exit 1
fi
VERSION=$(sed -n 's/.*"version" *: *"\([^"]*\)".*/\1/p' "$HERE/app/version.json" 2>/dev/null || true)

# ---- Node.js 20 or newer ----
NODE=$(command -v node 2>/dev/null || true)
NODE_MAJOR=0
if [ -n "$NODE" ]; then NODE_MAJOR=$("$NODE" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0); fi
if [ "$NODE_MAJOR" -lt "$NODE_MIN" ]; then
  if [ -n "$NODE" ]; then say "Node.js $NODE_MIN or newer is needed; $NODE is version $("$NODE" --version 2>/dev/null)." >&2
  else say "Node.js $NODE_MIN or newer is needed and was not found." >&2; fi
  cat >&2 <<'EOF'
Get it from your distribution if it is new enough (Fedora, Arch: "nodejs"; Debian/Ubuntu's may be too old),
from NodeSource (https://github.com/nodesource/distributions), or for your user only with nvm
(https://github.com/nvm-sh/nvm: "nvm install 22") or the tarball from https://nodejs.org.
Then run install.sh again.
EOF
  exit 1
fi
NODE=$(readlink -f "$NODE" 2>/dev/null || printf '%s' "$NODE")

# ---- the program ----
say "Installing SC Hauling Planner${VERSION:+ $VERSION} into $PREFIX"
mkdir -p "$PREFIX" "$BIN_DIR" "$APPS"
rm -rf "$APP.new"
cp -R "$HERE/app" "$APP.new"
[ -f "$HERE/$RULE" ] && cp "$HERE/$RULE" "$APP.new/$RULE"
cp "$HERE/uninstall.sh" "$APP.new/uninstall.sh"
chmod 755 "$APP.new/uninstall.sh"
rm -rf "$APP.old"
[ -d "$APP" ] && mv "$APP" "$APP.old"
mv "$APP.new" "$APP"
rm -rf "$APP.old"

# ---- the command ----
cat > "$BIN" <<EOF
#!/bin/sh
# SC Hauling Planner (written by install.sh). Usage: sc-hauling-planner [--mode window|mfd] [other options of app.mjs]
# Runs on the Node.js found when installing, else the one on PATH; SC_HAULING_NODE overrides both.
# Data folder: $PREFIX (SC_HAULING_HOME overrides it).
APP=$(shq "$APP")
DATA=\${SC_HAULING_HOME:-$(shq "$PREFIX")}
NODE=\${SC_HAULING_NODE:-$(shq "$NODE")}
[ -x "\$NODE" ] || NODE=\$(command -v node 2>/dev/null || true)
if [ -z "\$NODE" ]; then
  echo "SC Hauling Planner needs Node.js $NODE_MIN or newer: https://nodejs.org" >&2
  exit 1
fi
exec "\$NODE" "\$APP/src/app.mjs" --home "\$DATA" "\$@"
EOF
chmod 755 "$BIN"

# ---- menu entries ----
ICON="$APP/icon.png"
[ -f "$ICON" ] || ICON="$APP/icon.svg"
entry() { # file, name, comment, mode
  cat > "$APPS/$1" <<EOF
[Desktop Entry]
Type=Application
Name=$2
Comment=$3
Exec=$(dq "$BIN") --mode $4
Icon=$ICON
Terminal=false
Categories=Game;Utility;
Keywords=Star Citizen;hauling;cargo;route;MFD;
StartupNotify=false
EOF
}
entry sc-hauling-planner.desktop 'SC Hauling Planner' 'Plan Star Citizen hauling routes and cargo loading (desktop window)' window
entry sc-hauling-planner-mfd.desktop 'SC Hauling Planner (MFD screens)' 'Plan Star Citizen hauling on two WinWing MFD screens' mfd
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS" >/dev/null 2>&1 || true

say "Installed:"
say "  program       $APP"
say "  command       $BIN [--mode window|mfd]"
say "  menu entries  $APPS/sc-hauling-planner.desktop, sc-hauling-planner-mfd.desktop"
say "  your data     $PREFIX (kept by updates and by uninstall.sh unless --purge)"
say "  Node.js       $NODE ($("$NODE" --version))"
case ":$PATH:" in *":$BIN_DIR:"*) ;; *) say "  note: $BIN_DIR is not on your PATH; the menu entries work anyway." ;; esac

# ---- optional software ----
missing=''
have() { command -v "$1" >/dev/null 2>&1; }
py_has() { have python3 && python3 -c "import gi; gi.require_version('$1', '$2'); from gi.repository import $1" >/dev/null 2>&1; }
need() { missing="$missing
  - $1"; }

browser=''
for b in chromium chromium-browser google-chrome google-chrome-stable brave-browser microsoft-edge microsoft-edge-stable; do
  if have "$b"; then browser=$b; break; fi
done
[ -z "$browser" ] && ls "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"/chromium-*/chrome-linux64/chrome >/dev/null 2>&1 && browser=playwright
[ -n "$browser" ] || need 'A Chromium-based browser (Chromium, Google Chrome, Brave or Edge), for the window and the MFD pages.
    Debian/Ubuntu: chromium (or google-chrome-stable from google.com) · Fedora: chromium · Arch: chromium'
py_has Gtk 3.0 || need 'Python GTK 3, for the MFD screens: Debian/Ubuntu: python3-gi gir1.2-gtk-3.0 · Fedora: python3-gobject gtk3 · Arch: python-gobject gtk3'
py_has AyatanaAppIndicator3 0.1 || py_has AppIndicator3 0.1 || need 'AppIndicator, for the tray icon in MFD mode: Debian/Ubuntu: gir1.2-ayatanaappindicator3-0.1 ·
    Fedora: libayatana-appindicator-gtk3 · Arch: libayatana-appindicator (GNOME also needs the AppIndicator extension)'
have tesseract || need 'Tesseract OCR, for the mobiGlas scan: Debian/Ubuntu: tesseract-ocr · Fedora: tesseract tesseract-langpack-eng ·
    Arch: tesseract tesseract-data-eng'
shot=''
for t in grim spectacle gnome-screenshot maim import scrot; do if have "$t"; then shot=$t; break; fi; done
[ -n "$shot" ] || need 'A screenshot tool, for the mobiGlas scan: grim (Wayland: sway, Hyprland), spectacle (KDE), gnome-screenshot (GNOME)
    or maim and xdotool (X11)'
if [ -n "$missing" ]; then
  say ""
  say "Optional software that was not found (the planner works without it, minus these parts):$missing"
fi

# ---- MFD buttons: the udev rule ----
if [ -f "$APP/$RULE" ] && ! cmp -s "$APP/$RULE" "/etc/udev/rules.d/$RULE"; then
  say ""
  say "For the MFD buttons (MFD mode), let your user read the WinWing MFDs with this command (it asks for your password),"
  say "then unplug and replug the MFDs:"
  say "  sudo sh -c \"install -m 0644 $(shq "$APP/$RULE") /etc/udev/rules.d/$RULE && udevadm control --reload-rules && udevadm trigger\""
fi

say ""
say "Start it from the menu (SC Hauling Planner, or SC Hauling Planner (MFD screens)) or with: sc-hauling-planner --mode window"
say "Uninstall: sh $APP/uninstall.sh  (add --purge to delete your settings too)"
