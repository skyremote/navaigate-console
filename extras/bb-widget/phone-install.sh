#!/usr/bin/env bash
# bb Widget, the phone half: build the app with your own Apple ID and put it on
# your iPhone. Run it on a Mac with Xcode, with the phone connected, unlocked
# and trusting this Mac.
#
#   bash extras/bb-widget/phone-install.sh --team YOURTEAMID --prefix com.yourname --device "Your iPhone"
#   bash extras/bb-widget/phone-install.sh --device "Your iPhone" --address https://your-address/now
#   bash extras/bb-widget/phone-install.sh --list-devices
#   bash extras/bb-widget/phone-install.sh --dry-run ...
#
#   --team ID         your Apple developer team id (10 characters). Needed once; it is
#                     saved in Config/Signing.xcconfig, which git ignores
#   --prefix ID       a bundle id prefix that is yours, for example com.yourname
#   --device NAME     the phone's name or identifier, as --list-devices shows it
#   --address URL     also save your widget address and your phone token in the app,
#                     so there is nothing to type on the phone. The token goes from
#                     ~/.navaigate/health-ingest.token to the phone and is never shown
#   --list-devices    show the phones this Mac can reach, and stop
#   --dry-run         show the commands and stop before building
set -euo pipefail

main() {
  say() { printf '%s\n' "$*"; }
  die() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

  HERE="$(cd "$(dirname "$0")" && pwd)"
  TEAM=""; PREFIX=""; DEVICE=""; ADDRESS=""; DRY_RUN=0; LIST_ONLY=0
  TOKEN_FILE="${BB_WIDGET_TOKEN_FILE:-$HOME/.navaigate/health-ingest.token}"
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --team) [ "$#" -ge 2 ] || die "--team needs your team id"; TEAM="$2"; shift ;;
      --prefix) [ "$#" -ge 2 ] || die "--prefix needs a bundle id prefix"; PREFIX="$2"; shift ;;
      --device) [ "$#" -ge 2 ] || die "--device needs the phone's name"; DEVICE="$2"; shift ;;
      --address) [ "$#" -ge 2 ] || die "--address needs an address like https://your-address/now"; ADDRESS="$2"; shift ;;
      --list-devices) LIST_ONLY=1 ;;
      --dry-run) DRY_RUN=1 ;;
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

  command -v xcrun >/dev/null 2>&1 || die "Xcode's command line tools are missing. Install Xcode from the App Store and open it once."
  if [ "$LIST_ONLY" -eq 1 ]; then xcrun devicectl list devices; exit 0; fi
  command -v xcodebuild >/dev/null 2>&1 || die "xcodebuild is missing. Install Xcode from the App Store and open it once."
  command -v xcodegen >/dev/null 2>&1 || die "xcodegen is missing. Install it:  brew install xcodegen"
  [ -f "$HERE/project.yml" ] || die "project.yml is not next to this script. Run it from a full copy of extras/bb-widget."

  # The one file that holds your signing: made once from --team and --prefix.
  SIGNING="$HERE/Config/Signing.xcconfig"
  if [ ! -f "$SIGNING" ]; then
    [ -n "$TEAM" ] && [ -n "$PREFIX" ] || die "First run: give --team YOURTEAMID and --prefix com.yourname. Your team id is in Xcode, Settings, Accounts, or at developer.apple.com under Membership."
    # [[ =~ ]] tests the whole value, so a value with a line break in it cannot pass.
    [[ "$TEAM" =~ ^[A-Z0-9]{10}$ ]] || die "A team id is 10 letters and digits, like A1B2C3D4E5."
    [[ "$PREFIX" =~ ^[A-Za-z][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)+$ ]] || die "A bundle id prefix looks like com.yourname."
    say "Writing Config/Signing.xcconfig (git ignores it)."
    if [ "$DRY_RUN" -eq 0 ]; then
      printf 'DEVELOPMENT_TEAM = %s\nBUNDLE_ID_PREFIX = %s\n' "$TEAM" "$PREFIX" > "$SIGNING"
    fi
  else
    if [ -n "$TEAM" ] || [ -n "$PREFIX" ]; then say "Config/Signing.xcconfig is already there and is kept. Edit or delete it to change your team or prefix."; fi
    PREFIX="$(sed -n 's/^[[:space:]]*BUNDLE_ID_PREFIX[[:space:]]*=[[:space:]]*//p' "$SIGNING" | head -n 1 | tr -d '[:space:]')"
    [ -n "$PREFIX" ] || die "Config/Signing.xcconfig has no BUNDLE_ID_PREFIX line."
  fi
  BUNDLE_ID="$PREFIX.bbwidget"

  [ -n "$DEVICE" ] || die "Which phone? Give --device \"Your iPhone\". See the names with:  bash \"$0\" --list-devices"
  if [ -n "$ADDRESS" ]; then
    [[ "$ADDRESS" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?/now$ ]] || die "The address must be an https address that ends in /now, like https://your-address/now."
    [ -s "$TOKEN_FILE" ] || die "The phone token is missing ($TOKEN_FILE). Make it on the Mac that runs bb:  bb duo-layout token"
    # Your token is about to be saved for this address. When bb is on this Mac, check the
    # address first: it must reach the widget portal and nothing else.
    if command -v bb >/dev/null 2>&1; then
      say "Checking the address before your token is saved for it."
      if [ "$DRY_RUN" -eq 1 ]; then printf '  $ bb duo-layout widget --address %s\n' "$ADDRESS"
      elif ! bb duo-layout widget --address "$ADDRESS"; then
        die "The address did not pass the check above, so nothing was built and your token was not sent. Fix it, or leave --address out and paste the values on the phone."
      fi
    else
      say "bb is not on this Mac, so the address is not checked here. Run on the Mac that runs bb:  bb duo-layout widget --address $ADDRESS"
    fi
  fi

  BUILD="${BB_WIDGET_BUILD_DIR:-${TMPDIR:-/tmp}/bb-widget-build}"
  APP="$BUILD/Build/Products/Debug-iphoneos/BBWidget.app"

  say "Making the Xcode project."
  (cd "$HERE" && run xcodegen)
  say "Building bb Widget for your phone. The first build takes a few minutes."
  (cd "$HERE" && run xcodebuild -scheme BBWidgetApp -destination 'generic/platform=iOS' -derivedDataPath "$BUILD" -allowProvisioningUpdates -quiet build)
  if [ "$DRY_RUN" -eq 0 ] && [ ! -d "$APP" ]; then die "The build finished but $APP is missing. Open the project in Xcode and build it there to see why."; fi
  say "Installing on $DEVICE."
  run xcrun devicectl device install app --device "$DEVICE" "$APP"

  if [ -n "$ADDRESS" ]; then
    say "Saving your address and token in the app. The phone must be unlocked. The token is not shown."
    printf '  $ xcrun devicectl device process launch --device %s --terminate-existing --environment-variables <address and token> %s\n' "$DEVICE" "$BUNDLE_ID"
    if [ "$DRY_RUN" -eq 0 ]; then
      # The token goes from its file into the launch environment. It is not echoed, and
      # anything long and hexadecimal in the tool's own output is masked.
      ENV_JSON="$(BB_WIDGET_ADDRESS="$ADDRESS" BB_WIDGET_TOKEN_PATH="$TOKEN_FILE" python3 -c 'import json,os
print(json.dumps({"BB_WIDGET_ADDRESS": os.environ["BB_WIDGET_ADDRESS"], "BB_WIDGET_TOKEN": open(os.environ["BB_WIDGET_TOKEN_PATH"]).read().strip()}))')"
      # The tool's own output is kept from the screen unless it fails, and then the token's
      # exact value is taken out of it before it is shown.
      LAUNCH_OUT="$(xcrun devicectl device process launch --device "$DEVICE" --terminate-existing --environment-variables "$ENV_JSON" "$BUNDLE_ID" 2>&1)" && LAUNCH_CODE=0 || LAUNCH_CODE=$?
      unset ENV_JSON
      if [ "$LAUNCH_CODE" -ne 0 ]; then
        printf '%s\n' "$LAUNCH_OUT" | BB_WIDGET_TOKEN_PATH="$TOKEN_FILE" python3 -c 'import os,sys
token = open(os.environ["BB_WIDGET_TOKEN_PATH"]).read().strip()
sys.stdout.write(sys.stdin.read().replace(token, "[token hidden]") if token else "")' >&2
        die "The app is installed, but it could not be started to save your address and token (is the phone unlocked?). Open bb Widget and paste them, or run this again."
      fi
      unset LAUNCH_OUT
    fi
    say "Open bb Widget on the phone and press Check now."
  else
    say "Open bb Widget on the phone, paste your address and token, press Save, then Check now."
  fi
  say "Then add the widget: hold an empty spot on the home screen, Edit, Add Widget, search \"bb Widget\"."
  say "If iOS says the developer is not trusted: Settings, General, VPN & Device Management, your Apple ID, Trust."
}

main "$@"
