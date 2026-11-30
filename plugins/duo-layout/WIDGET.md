# The phone widget: setup

A home-screen widget on your iPhone that shows what bb is doing on your Mac: how
many chats are working, how many need you, and the top chat.

There are two halves. This page is the Mac half. The phone half is the **bb
Widget** app, in `extras/bb-widget` of the NavAIgate Console repository, with its
own README.

```
iPhone widget  --https-->  your public address  -->  127.0.0.1:38990/now  (the widget portal, on your Mac)
```

The widget portal is a small web server that this plugin runs on your Mac. It
answers one request, `GET /now` with your phone token, and refuses everything
else. It is off until you switch it on.

## The short way

One command shows where you are and what to do next:

```
bb duo-layout widget
bb duo-layout widget --address https://widget.example.com/now
```

It checks the portal, the token and, with `--address`, your public address: `/now`
must answer 401 without a token, and six other paths (among them `/`,
`/api/v1/threads`, `/api/v1/plugins` and `/api/v1/projects`, which bb itself answers) must all
answer 404. It never sends your token to that address. It cannot see other
hostnames or other rules in your tunnel, so read those yourself. The repository also carries two scripts
in `extras/bb-widget`: `mac-setup.sh` does steps 1 to 3 below, and
`phone-install.sh` builds the app and puts it on your phone.

## 1. Switch the portal on

```
bb plugin config duo-layout set widgetPortal true
bb plugin reload duo-layout
```

## 2. Make the phone token

```
bb duo-layout token --copy
```

This makes the token if there is none (32 random bytes, in
`~/.navaigate/health-ingest.token`, readable only by you) and puts it on your
Mac's clipboard without showing it. With the same Apple account on both devices,
you can paste it straight on the iPhone. After you paste it, clear it from any
clipboard history tool you use.

Treat the token as a password. If you use the Console's phone upload, it uses
the same token file, and there the token also lets a phone send data to your
Mac. So a leaked token does more than read the widget feed.

## 3. Check it on the Mac

```
bb duo-layout now
```

It prints the counts the widget will show, whether the token is there, and the
portal's local address.

## 4. Give the portal a public address

The phone needs an `https` address that reaches the portal. The rule that keeps
this safe:

> Forward exactly the path `/now` to `http://127.0.0.1:38990`. Never forward
> anything to bb's own port. bb trusts every request that arrives from the Mac
> itself, so a public address pointed at bb's port gives a stranger your bb.

We run it through a Cloudflare Tunnel. Add this one rule to the `ingress:` list
in the tunnel's config file, above the last rule (the catch-all
`- service: http_status:404`, which must stay last):

```yaml
  - hostname: widget.example.com
    path: ^/now$
    service: http://127.0.0.1:38990
```

Keep the `path` line. Do not use a wildcard hostname, and do not write a rule
without a hostname.

Any other way to get an `https` address onto that one path works too. The
Cloudflare Tunnel is the only one we have run.

Check it from any computer:

```
curl -i https://widget.example.com/now          # 401: the token is missing
curl -i https://widget.example.com/anything     # 404
```

A 502 means the address works but the portal is off: go back to step 1. On the
Mac itself you can also check with the token, without showing it:

```
curl -s -H "Authorization: Bearer $(cat ~/.navaigate/health-ingest.token)" https://widget.example.com/now
```

## 5. Optional settings

```
bb plugin config duo-layout set publicUrl https://bb.example.com   # a tap on the widget opens the chat there
bb plugin config duo-layout set hostLabel Studio                    # the Mac's name on the widget
bb plugin reload duo-layout
```

With `publicUrl` set, a tap on the widget opens the top chat in bb, or bb itself
when no chat is working. If the bb phone app is on the phone and knows that
address, the tap opens the app. Without `publicUrl` the widget shows titles with
no links, and a tap opens the bb Widget app. Only set it to an
address that already asks for your bb sign-in. Never make one by pointing a
tunnel at bb's own port, which is the danger step 4 warns about. If you have no
such address, leave it empty.

The Mac's own name is often your name, so set `hostLabel` if you would rather
the widget showed something else.

## 6. The phone

Build and install the bb Widget app (see its README), paste your address
(`https://widget.example.com/now`) and the token, press **Check now**, then add
the widget to your home screen.

## What the widget can see

The feed holds two counts, your Mac's name, your `publicUrl`, the time it was made, and up to five
chats: the top chat with its title, link, agent name and state, and up to four
chats that need you with their titles and links. Chat titles can name people or
clients, so treat the address and the token as private. Each link still needs
your bb sign-in to open.

The widget asks your Mac about every 15 minutes. While the Mac sleeps or bb is
stopped it keeps the last numbers it got.

## Switching it off, and a new token

- Off: `bb plugin config duo-layout set widgetPortal false`, reload the plugin,
  and remove the tunnel rule.
- New token: move `~/.navaigate/health-ingest.token` away, run
  `bb duo-layout token --copy`, and paste the new one into the phone app. The old
  token still works for up to 60 seconds. The Console's phone upload needs the
  new token too.
