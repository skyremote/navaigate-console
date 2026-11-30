# bb Widget

A home screen and lock screen widget for iPhone that shows what bb is doing on your Mac: how many chats are cooking, how many need you, and the chat at the top. bb is an agent console that runs on your Mac.

The app itself has one screen. You paste in your feed address and token, check that bb answers, and then add the widget.

## What the widget shows

- **Small:** the number of chats cooking and how many need you.
- **Medium:** the same, plus the top chat and when it was last updated.
- **Large and extra large:** the same, plus up to four chats that need you. A tap on one opens it in bb.
- **Lock screen:** a line of text, a short block, or a small circle with the numbers.

The widget asks bb about every 15 minutes (iOS may wait longer to save battery). If bb cannot be reached, the widget keeps the last numbers it had and adds one short line saying what went wrong.

A tap on a chat opens it in bb only if your bb has a public web address. Without one, the widget shows the titles with no link, and a tap opens the bb Widget app.

## What you need

**On your Mac:** bb with the **Duo Layout** plugin installed. The plugin serves the feed this widget reads and gives you its address and token. How to set that up is explained in the Duo Layout plugin's README; follow it first.

The feed address must start with `https://` and your phone must be able to reach it, for example over your bb's public address.

**To build the app:**

- A Mac with Xcode 27.2 or later.
- [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`).
- An Apple ID added to Xcode (Xcode > Settings > Accounts). A free Apple ID works, but apps signed with it stop opening after 7 days until you run them from Xcode again.
- An iPhone on iOS 17 or later, with Developer Mode on (Settings > Privacy & Security > Developer Mode).

## Build it and put it on your phone

1. **Copy the signing file.** In the project folder, copy `Config/Signing.example.xcconfig` to `Config/Signing.xcconfig`:

   ```sh
   cp Config/Signing.example.xcconfig Config/Signing.xcconfig
   ```

   `Config/Signing.xcconfig` is ignored by git, so your values stay on your Mac.

2. **Set your team and prefix.** Open `Config/Signing.xcconfig` and change the two lines:

   ```
   DEVELOPMENT_TEAM = YOURTEAMID
   BUNDLE_ID_PREFIX = com.example
   ```

   - `DEVELOPMENT_TEAM` is your 10-character team id. Find it in Xcode under Settings > Accounts > your Apple ID > the team, or at developer.apple.com under Membership.
   - `BUNDLE_ID_PREFIX` is a reverse domain that is yours, for example `com.yourname`. It must be unique to you: Apple refuses a prefix someone else already uses.

   This is the only file you edit. The app's id, the widget's id and the Keychain group they share are all made from these two values.

3. **Make the Xcode project.** In the project folder, run:

   ```sh
   xcodegen
   ```

   The Xcode project is made from `project.yml` and is not kept in git. Run `xcodegen` again whenever `project.yml` changes. If you skipped step 1, `xcodegen` stops and tells you which file to copy.

4. **Open it in Xcode.** Open `BBWidget.xcodeproj`. Choose the `BBWidgetApp` scheme and your iPhone as the destination.

5. **Run it on the phone.** Connect the phone, unlock it, and press Run. The first time, Xcode may ask to register the phone with your team; let it.

6. **Trust the developer.** If the phone says the developer is not trusted, open Settings > General > VPN & Device Management, tap your Apple ID under Developer App, and tap Trust. Then open bb Widget again.

7. **Paste the address and token.** In bb Widget, paste the feed address into **Address** and the token into **Token**, press **Save**, then **Check now**. You should see a line such as "bb answered: 4 cooking, 12 need you".

   If it says something else:
   - "The token is wrong": copy the token again from your Mac.
   - "That address did not answer as bb. Check the address": a sign-in page or a different site answered. Check the address.
   - "Could not reach the address": the phone cannot reach your Mac's feed. Check the address and that the phone is online.

8. **Add the widget.** Hold an empty spot on the home screen until the apps jiggle, tap **Edit**, then **Add Widget**, search for **bb Widget**, pick a size and tap **Add Widget**. For the lock screen, hold the lock screen, tap **Customise**, choose the lock screen, and add bb from the widget list.

## What a tap does

With a public bb address set on the Mac (`publicUrl` in the Duo Layout plugin), a
tap opens the top chat, or bb itself when no chat is working. If the bb phone app
is installed and knows that address, the chat opens in the app; otherwise it opens
in the browser.

- **Home screen, iOS 18 or later:** the whole widget is one button, so a tap
  anywhere on it opens the link itself, and bb opens without this app showing
  first. In the large size, a tap on a "need you" row opens that chat.
- **Lock screen, and iOS 17:** iOS lets such a widget start only its own app, so bb
  Widget shows "Opening bb…" for a moment and passes the tap straight on. If you
  come back to bb Widget later, it shows the set-up screen again.

Whenever the widget is asked for new numbers (after every tap, and after Save or
Check now in the app), it shows numbers under two minutes old again at once,
without asking bb. Older numbers are fetched again.

With no public address, a tap opens bb Widget.

Only `https` links are ever opened. On the lock screen and iOS 17 route, bb Widget
first offers the link to the bb app, then tries bb's own `bb://` link, then the
browser. iOS gives a `bb://` link to whichever installed app claims that name, so
an app other than bb that claims it would receive the project and chat ids from
the link. It never receives your token.

## Set it up from your Mac instead of typing

If pasting on the phone is awkward, start the app from the Mac that built it, with
the address and the token as two environment values. The app saves them as if you
had typed them and pressed Save.

```
xcrun devicectl device process launch --device <your phone's name> --terminate-existing \
  --environment-variables "{\"BB_WIDGET_ADDRESS\":\"https://your-address/now\",\"BB_WIDGET_TOKEN\":\"$(cat <your token file>)\"}" \
  <your bundle id prefix>.bbwidget
```

The phone must be unlocked and trust the Mac. The token goes straight from its
file to the phone and is not printed. Then press **Check now** in the app.

## Run the tests

The unit tests:

```sh
xcodegen
xcodebuild test -project BBWidget.xcodeproj -scheme BBWidgetApp \
  -destination 'platform=iOS Simulator,name=iPhone 17'
```

Use any iPhone simulator you have (`xcrun simctl list devices available`). The tests cover reading the feed (including missing fields, unknown fields, a null top chat and empty links), the words the widget and app show, the address check, and when the widget may show its kept numbers again without asking bb.

**The tap test.** The `BBWidgetUITests` scheme taps the real widget on a simulator's home screen. It saves your address and token in the app, adds the medium widget through Edit > Add Widget, then taps five places on it (the big number, empty space on the right, a corner, the left edge and the top chat's title), five times each. For every tap it records whether Safari came to the front within five seconds (the simulator has no bb app, so a link opens in Safari) and whether bb Widget came to the front first. It also taps again 1, 3 and 8 seconds after a tap, and checks the "Opening bb…" screen. Give it the address and the token through the environment. Build first and test second: `xcodebuild test` writes its environment, token included, into the build data under DerivedData, while `test-without-building` does not.

```sh
xcodegen
xcodebuild build-for-testing -project BBWidget.xcodeproj -scheme BBWidgetUITests \
  -destination 'platform=iOS Simulator,name=iPhone 17'
TEST_RUNNER_BB_WIDGET_ADDRESS="https://your-address/now" \
TEST_RUNNER_BB_WIDGET_TOKEN="$(cat <your token file>)" \
xcodebuild test-without-building -project BBWidget.xcodeproj -scheme BBWidgetUITests \
  -destination 'platform=iOS Simulator,name=iPhone 17' -resultBundlePath "$TMPDIR/bb-widget-taps.xcresult"
```

Two things hold your token afterwards, so clear both when you have read the results: the result bundle (`rm -rf "$TMPDIR/bb-widget-taps.xcresult"`) and the simulator's Keychain (`xcrun simctl erase "iPhone 17"`, which wipes that simulator).

Without the two values the widget tests are skipped. Your bb needs a public address, so that the feed carries links. Use a simulator you do not mind changing: the test adds a widget to its home screen and leaves it there. The results print as a table in the test log (lines starting `TAP`). `TEST_RUNNER_BB_WIDGET_TAP_REPEATS=1` makes a quicker run.

## How it is put together

| Folder | What is in it |
| --- | --- |
| `App/` | The one-screen app: address, token, Save, Check now. |
| `Widget/` | The widget, its sizes and its timeline. |
| `Intents/` | What a tap on the widget runs: it opens the link. Built into the app and the widget. |
| `Shared/` | Used by both: reading the feed, the address check, and the Keychain store. |
| `Tests/` | Swift Testing tests for `Shared/`. |
| `UITests/` | The tap test on a simulator's home screen. |
| `Config/` | `Project.xcconfig` (shared settings) and the signing file you copy. |
| `project.yml` | The XcodeGen description of the project. |

**Where the address and token live.** Both go in one Keychain group that the app and the widget share (`<team id>.<prefix>.bbwidget.shared`). An App Group would also work for the address, but it is a second capability every builder would have to set up. Keeping both values in the Keychain means the Keychain group is the only thing the app and widget share, and it comes from your signing file with no extra steps. Both values are readable after the phone's first unlock, so the widget can refresh while the phone is locked. The widget keeps its last good answer in its own storage so it can show numbers when bb cannot be reached.

## Privacy

- The app and the widget talk only to the address you enter. There is no other server, no analytics and no tracking.
- The token is stored in the phone's Keychain, in a group only this app and its widget can read. It is never stored anywhere else, never logged and never shown again after you save it.
- The token is sent only in the `Authorization` header of requests to your address, and only over https.

## Licence

MIT. See [LICENSE](LICENSE).
