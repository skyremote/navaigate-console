# bb Widget: quick start

A home-screen widget for your iPhone that shows what bb is doing on your Mac: how
many chats are working, how many need you, and the top chat. A tap opens bb.

There are two halves, and a script for each.

```
iPhone widget  --https-->  your public address  -->  127.0.0.1:38990/now  (the widget portal, on your Mac)
```

## 1. The Mac half

On the Mac that runs bb, with the Duo Layout plugin installed (the Console
installer adds it):

```
bash extras/bb-widget/mac-setup.sh
```

It switches the widget portal on, makes your phone token without showing it, and
prints a checklist with the next step. The Console installer does the same with
`--widget`. You can see the checklist again at any time:

```
bb duo-layout widget
```

## 2. A public address (your own step)

The phone needs an `https` address that reaches the portal. No script does this
for you, on purpose: it is the one step that opens something to the internet.

> Forward exactly the path `/now` to `http://127.0.0.1:38990`. Never forward
> anything to bb's own port. bb trusts every request that arrives from the Mac
> itself, so a public address pointed at bb's port gives a stranger your bb.

`plugins/duo-layout/WIDGET.md` has the Cloudflare Tunnel rule we use. Then check it:

```
bb duo-layout widget --address https://your-address/now
```

All boxes ticked means that, among the paths it tried, only `/now` reached the
portal. It asks six other paths, among them ones bb itself answers, and stops
you when any of them responds. It never sends your token to the address. It
cannot see other hostnames or other rules in your tunnel, so read those yourself.

## 3. The phone half

On a Mac with Xcode, with your iPhone connected, unlocked and trusting the Mac:

```
bash extras/bb-widget/phone-install.sh --list-devices
bash extras/bb-widget/phone-install.sh --team YOURTEAMID --prefix com.yourname \
  --device "Your iPhone" --address https://your-address/now
```

It checks your address first when bb is on that Mac, writes your signing file,
builds the app with your own Apple ID, installs it, and saves your address and
token in the app, so there is nothing to type on the
phone. A free Apple ID works; the app then needs a rebuild every seven days. You
need `xcodegen` (`brew install xcodegen`).

If the Mac with Xcode is not the Mac that runs bb, leave `--address` out and
paste the address and the token in the app. `bb duo-layout token --copy` puts the
token on the bb Mac's clipboard.

## 4. Add the widget

Open bb Widget and press **Check now**. It reads "bb answered", with the two
counts. Then hold an empty spot on the home screen, tap Edit, Add Widget, search
"bb Widget", pick a size.

## What a tap does

With `publicUrl` set in the Duo Layout plugin, a tap opens the top chat, or bb
itself when no chat is working. `README.md` in this folder has the details and
the steps by hand.

## Switching it off

`bb plugin config duo-layout set widgetPortal false`, reload the plugin, remove
your public address, and delete the app from the phone.
