#!/usr/bin/env bash
# bb Widget, the Mac half: switch the widget portal on, make the phone token and
# show what is left to do.
#
# The widget portal is part of the Duo Layout plugin. It answers one request,
# GET /now with your phone token, on 127.0.0.1:38990, and refuses everything
# else. This script never shows the token and never opens anything to the
# internet: giving the portal a public address is your own step (see
# plugins/duo-layout/WIDGET.md).
#
#   bash extras/bb-widget/mac-setup.sh                                      set up and show the checklist
#   bash extras/bb-widget/mac-setup.sh --address https://your-address/now   also check your public address
#   bash extras/bb-widget/mac-setup.sh --copy-token                         also put the token on the clipboard (macOS)
#   bash extras/bb-widget/mac-setup.sh --dry-run                            show the commands and stop
set -euo pipefail

main() {
  say() { printf '%s\n' "$*"; }
  die() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

  DRY_RUN=0; COPY=0; ADDRESS=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --dry-run) DRY_RUN=1 ;;
      --copy-token) COPY=1 ;;
      --address) [ "$#" -ge 2 ] || die "--address needs an address like https://your-address/now"; ADDRESS="$2"; shift ;;
      --address=*) ADDRESS="${1#*=}" ;;
      -h|--help) sed -n '2,/^set -euo pipefail/p' "$0" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
      *) die "Unknown option: $1 (try --help)" ;;
    esac
    shift
  done

  run() {
    printf '  $ %s\n' "$*"
    if [ "$DRY_RUN" -eq 1 ]; then return 0; fi
    "$@"
  }

  command -v bb >/dev/null 2>&1 || die "bb is not on your PATH. Install bb from https://getbb.app, open it once, then run this again."
  LIST="$(bb plugin list 2>/dev/null)" || die "bb is installed but not answering. Open bb, wait for it to load, then run this again."
  STATE="$(printf '%s\n' "$LIST" | awk '$0 ~ /^[^ ]/ { split($1, p, "@"); if (p[1] == "duo-layout") { print $2; exit } }')"
  [ -n "$STATE" ] || die "The Duo Layout plugin is not installed. Install it with the Console installer, or:  bb plugin install git:https://github.com/skyremote/navaigate-console.git@main --plugin duo-layout"
  [ "$STATE" != disabled ] || die "The Duo Layout plugin is disabled. Enable it:  bb plugin enable duo-layout"

  say "Switching the widget portal on and making the phone token."
  run bb plugin config duo-layout set widgetPortal true
  run bb plugin reload duo-layout
  if [ "$COPY" -eq 1 ]; then run bb duo-layout token --copy; else run bb duo-layout token; fi

  say ""
  if [ -n "$ADDRESS" ]; then run bb duo-layout widget --address "$ADDRESS" || true
  else run bb duo-layout widget || true; fi

  say ""
  say "The public address is your own step: forward exactly /now to 127.0.0.1:38990,"
  say "and never anything to bb's own port. The guide is plugins/duo-layout/WIDGET.md."
  say "Then put the app on your phone:  bash extras/bb-widget/phone-install.sh --help"
}

main "$@"
