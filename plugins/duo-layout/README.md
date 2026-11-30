# Duo Layout

A bb add-on that makes the left side work under a finger on an iPhone, an iPhone
Duo (folded or unfolded) or a tablet. The phone layout switches on by itself on a touch screen, so the Mac stays as it
is. The phone button at the foot of the rail switches it off for that device.
Setting `duo-layout:mode` to `on` in the browser's storage forces it on, for a
look on a Mac.

While the phone layout is on it also hides Helper Desk's right-hand mascot, a
different plugin's, because that mascot's own on or off choice is kept per
browser and kept coming back on phones.

| On a touch screen | What changes |
| --- | --- |
| Right rail | A glass rail down the right edge: Chats, New thread, bb's own pages, the Menu, the lock and a phone button, one tap each. On a screen with a clock strip on the right (the iPhone Duo unfolded sideways) it sits inside that strip, under the clock. bb's own icon column on the left gives its room to the chats. |
| A fresh start on a wide screen | bb opens on the Menu: New thread, your first chats and every page with its title on the left, the rail on the right. A narrow screen opens on the chat. |
| Phone button | Switches the phone layout off for this device. A small phone button at the bottom right brings it back. |
| Top-left button | Steps through three views: Chats, Menu (New thread, the first eight chats, All chats, then icons with titles), Hidden (nothing on the left). Finger-sized target. |
| Lock, at the foot of the rail | Locked (default): rows and icons do not lift or drag. In the wide layout that also switches off the icons' long-press menu. Unlocked: they drag as on the Mac, so a chat drops on the chat box. |
| Edge of the chat list | The resize strip is gone. |

It can also run the widget portal, off by default: a web server of its own that
answers one request for a phone widget. [WIDGET.md](WIDGET.md) has the whole
setup, from the token to the public address.

It needs bb's icon column (the Rail navigation). With another navigation the
top-left button stays bb's own and only the lock applies.

## Use

```
bb duo-layout widget            # the phone widget's setup as a checklist, with the next step
bb duo-layout now               # what the widget feed says
bb duo-layout token --copy      # make the phone token if missing, and copy it without showing it
bb plugin disable duo-layout    # switch the add-on off
bb plugin enable duo-layout     # switch it on again
```

## Develop

```
npm test             # rules of the button loop and the feed
npm run typecheck
bb plugin build
bb plugin reload duo-layout
```

The content script targets bb's own `data-testid` and `data-sidebar`
attributes. After a bb update, check the three views in a touch-emulated
browser at 393, 466, 669 and 951 points wide.
