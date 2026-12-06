<h1 align="center">Lab show</h1>

<p align="center">
  <b>Free, encrypted screen sharing for classrooms, labs and meetings, on the local network or across the internet.</b><br>
  No account. No central server. Every device that shares its screen serves its own broadcast.
</p>

<p align="center">
  <a href="https://github.com/HusseinALEmara/Lab_show/releases/latest/download/Lab-show-Setup.exe"><b>Download for Windows</b></a>
  &nbsp;·&nbsp; <a href="#what-you-can-do">What it does</a>
  &nbsp;·&nbsp; <a href="#how-it-works-step-by-step">How it works</a>
  &nbsp;·&nbsp; <a href="#security">Security</a>
  &nbsp;·&nbsp; <a href="#questions">Questions</a>
</p>

<p align="center">
  <img src="https://github.com/HusseinALEmara/Lab_show/releases/download/v3.2.3/screen-create.png" alt="Creating a broadcast link" width="780">
</p>

---

## What you can do

| You want to... | Lab show does it like this |
| --- | --- |
| **Show your screen to a whole class** | Choose *One broadcast for everyone*. Everyone with the link and your key watches live, with your voice if you turn the microphone on. |
| **Follow every student's screen in a lab** | Choose *Many broadcasts to me*. Each student's screen appears on your live page; you pick which one to watch, full screen or on a projector. |
| **Teach students in other cities or countries** | Make a **global** link. It works across the internet, behind home routers and most firewalls, always encrypted. |
| **Work without internet** | Make a **local** link. Everything stays inside the room's network. |
| **Decide who gets in** | Leave *Join the broadcast by request* as it is: each person waits until you accept or refuse them, by name. Switch it to *without a request* and nobody disturbs you. |
| **Present slides on someone else's screen** | The presenter can let you press the arrow keys on their device (local network only) and take it back at any time. |

Arabic and English interface, light and dark appearance, one installer, nothing else to set up.

---

## How it works, step by step

### 1. Make a key (once)

Open **Settings > API keys** and choose **Create a new key**. Give it a name if you like
("Physics class"). Copy the key and send it privately to the people who may join, for example
in a chat message. They keep it in their **Saved keys**, so they never have to ask again.

A key is made on your device: its private half never leaves it, and only the public half is
what you share. You can make as many keys as you need and remove any of them at any time.

<p align="center">
  <img src="https://github.com/HusseinALEmara/Lab_show/releases/download/v3.2.3/screen-settings.png" alt="Settings: language, appearance, API keys, block notifications" width="640">
</p>

### 2. Create a link

On **Create a broadcast link**, give the broadcast a title, choose how people join (*by request*,
or *without a request*), the layout, the network, and how long the link lives (one, three or
eight hours; eight by default):

* **Local**: for the same room or building. Ready in about a second.
* **Global**: for anyone, anywhere. The link is announced to every Lab show app in the world
  (see [How global links reach everyone](#how-global-links-reach-everyone)), so people can find
  it in their *Available links* list.

Sharing starts at once: no extra button, no system pop-up. The page just says
*Link created*, and the button becomes a red **Delete link** (it asks before deleting).

<p align="center">
  <img src="https://github.com/HusseinALEmara/Lab_show/releases/download/v3.2.3/screen-created.png" alt="After creating: a short note and a red Delete link button" width="780">
</p>

### 3. Join

On **Join with a link**, open **Available links**: one list of every link that is live right
now, each tagged **Local** or **Global**, your own first. A link that was stopped, deleted, or
whose device is off is never shown: before a global link is listed, its own device is asked
whether it still runs. Or paste a link you received, put your key (from **Saved keys** with
one click) and your name, and choose **Join**. Each item has a **Copy** button and an arrow
that puts it straight into its field.

<p align="center">
  <img src="https://github.com/HusseinALEmara/Lab_show/releases/download/v3.2.3/screen-available-links.png" alt="Available links: local and global, newest first" width="780">
</p>

### 4. Broadcast

While your screen is shared, a small transparent toolbar stays on the screen edge you drag it
to (drag it anywhere but its buttons; it snaps to the nearest edge): **microphone** (it glows
while on), **pause** and **stop**. Pause holds the picture and your voice (the microphone stays
open, nothing is sent) and the button pulses until you resume. Join requests appear right
beside it with **Accept**, **Refuse** and a button to hide them. A request nobody answers is
refused after 45 seconds, and the same device then waits longer before it may ask again (10 s,
15 s, 30 s, 1 min...). The toolbar shows only while you broadcast, and it and the requests never
appear in the broadcast itself.

**Stopping** (from the toolbar or the live broadcasts tab) asks first, then stops the picture at
once. The link then takes nobody new and leaves every list; the people watching have five
minutes to leave, after which the link is deleted and anyone still there is disconnected.
**Start broadcast** within those five minutes keeps the link and reaches whoever stayed.

<p align="center">
  <img src="https://github.com/HusseinALEmara/Lab_show/releases/download/v3.2.3/screen-toolbar.png" alt="Floating toolbar with a join request" width="380">
</p>

### 5. Watch

The **Live broadcasts** tab (beside Create and Join) opens once you broadcast or join a link with
its key; until then it stays grey. It lists every broadcast you can watch, your own pinned first, even while stopped, with its red **Stop broadcast** or **Start broadcast**
button. Under the picture: **full screen** (the whole screen, with the app's own buttons) and a
**floating broadcast**: the picture alone in a small window with soft corners above every other
window, with a *Back to the broadcast* button when you hover it, which returns you to the same
broadcast on the live tab. Like the app itself, the floating
window is never seen by screen capture.

<p align="center">
  <img src="https://github.com/HusseinALEmara/Lab_show/releases/download/v3.2.3/screen-live.png" alt="The live broadcasts tab with your own broadcast pinned first" width="780">
</p>

---

## Features

* **Each sender is its own server.** In *Many broadcasts to me*, every screen goes straight from
  the student's device to the teacher. Nothing passes through a third party.
* **Adaptive picture.** A direct WebRTC connection when the network allows it, a WebSocket path
  when it does not; quality follows the available bandwidth.
* **Attendees.** As many as the broadcasting device can carry: for each person who asks to join,
  the device measures its processor and memory over five seconds, and refuses that person if
  either is at 96% or more.
* **By request or without one.** One switch, before or during a broadcast: by request, you accept
  or refuse each person; without a request, they join at once. Nobody already in is removed.
* **Quiet broadcasting.** Windows notifications can be hidden while you share and are restored
  afterwards, even after a crash.
* **Cancel at any time.** Deleting a link disconnects everyone who has it; stopping a broadcast
  gives the people watching five minutes to leave first.

---

## How global links reach everyone

Local links are announced on the local network. Global links are announced to every Lab show
app in the world over the public **Nostr** network: free public relays with no account and no
server of ours. Each global link is sent to several relays at once, signed with its device's own
key, carries a short end time (ten minutes, renewed every five while the link lives, so a device
that is switched off leaves nothing behind), and is removed when the broadcast stops or ends. Every app reads the links
back, newest first, and checks every signature itself, so nobody can fake a link, change it,
remove someone else's, or take it over.

Only the link and its title are announced. **Joining always needs a key** given by the owner.

An institution that prefers its own list can run `backend/directory/directory-server.js` and set
its address in `.env` (`LABSHOW_DIRECTORY_URL`).

### How a global link connects

Without any setup, a global link is made in this order, always encrypted:

1. **Direct, with no provider.** The router opens a port (UPnP) to the device's own TLS port. The
   link carries the fingerprint of the device's certificate, and the joining app accepts that
   certificate only.
2. **Cloudflare quick tunnel.** A free HTTPS address on port 443, with no account. It works behind
   most firewalls and shared provider addresses (CGNAT).

An institution can use its own domain instead (a Cloudflare named tunnel, set in `.env`). Nothing
public stays open after the last global broadcast ends.

---

## Security

* **Every link is encrypted, local ones too.** TLS 1.3 with the device's certificate pinned in the
  link: nobody on the same Wi-Fi or on the way can read the key, the names or the picture, and a
  server that is not the owner's is refused. A link is never downgraded to plain HTTP.
* **Keys, not passwords.** Keys are X25519 key pairs made on the device; the private half is
  protected by Windows (DPAPI) and never leaves the app. A joining app does not send the key: it
  sends the key's SHA-256 and a request sealed to the key (X25519, HKDF-SHA256, AES-256-GCM).
  The owner's device matches the hash with its own keys and opens the request with that key's
  private half. A fake link made to look like a real lecture learns nothing it can use.
* **Each link has its own random token**, so a request made for one link opens no other.
* **Guessing is stopped.** Wrong keys lock an address for a while; many addresses guessing together
  pause joining to that link for a few minutes. No network message ever asks about a key.
* **Bounded connections.** Limits per address and in total; messages from anyone who has not
  joined are size-limited and dropped after 20 seconds.
* **Locked-down app.** Electron with sandboxed pages, context isolation and locked fuses; the
  pages may use the microphone (never the camera), screen capture, the clipboard and full screen
  only; screen capture needs a click inside the app; the server runs in its own process.

Tested in containers with a teacher, a student, an attacker and an eavesdropper on the path: the
eavesdropper read nothing; forging, removing or taking over a listed link, replaying a captured
request, redirecting a link to another server, downgrading it to HTTP, guessing keys and flooding
were all refused.

---

## Settings

**Settings** holds the language, the appearance, **API keys** and **Block notifications**. Every
change applies at once.

An institution's own options go in a `.env` file in the app's data folder: a fixed public address
on its own domain and its tunnel token, its own TURN relay and STUN servers, its own links
directory, the processor load limit, or switching the free tunnel off. The `.env` file in this
repository lists each one with a short comment.

---

## Questions

**Is it free?** Yes, with no account and no subscription.

**Do I need a server?** No. Each device serves its own broadcast; global links use free public
services (a Cloudflare quick tunnel and public Nostr relays) unless your institution sets its own.

**Can people outside my country join?** Yes, with a global link and your key.

**Can a stranger who finds my link watch?** No. The link alone opens nothing; a key is needed.

**What does it run on?** Windows 10 and 11 (64-bit).

**Why does Windows warn when I install it?** The installer is not signed with a paid code-signing
certificate yet; choose *More info > Run anyway*.

### Limitations

* Windows only for now.
* A free quick tunnel can take from ten seconds to over a minute to become reachable; a direct link
  (router with UPnP) or an institution's domain is faster.
* Titles of global links are public; only the key opens them.
* Capacity depends on the broadcasting device, since each sender serves its own viewers.

---

## Built with

Electron, Node.js, Express, Socket.IO, WebRTC, a built-in TURN relay, UPnP (IGD over SSDP),
self-signed TLS with certificate pinning, X25519 / AES-256-GCM sealed requests, Nostr
(BIP-340 signatures with `@noble/curves`), Cloudflare `cloudflared`, and electron-builder (NSIS).

## Project layout

```
frontend/                 everything the person sees
  desktop/                  the desktop app: windows, floating toolbar, settings, keys
  pages/                    home (create, join, live broadcasts), toolbar, room, floating
  components/               broadcasting, watching, the screen, settings, button presses
  language/                 Arabic and English texts
  media/                    picture quality and the WebSocket picture path
  styles/                   foundation/, pages/ and themes/
  installer/                the Windows installer's icon and script
backend/                  the device's own server, in its own process
  server/                   core/, web/, encryption/, messages/, handlers/
  sessions/                 links/ and public-broadcast/
  security/                 keys/, limits/, key-control/
  reach/                    router/ (UPnP) and tunnel/ (Cloudflare)
  directory/                global links over Nostr, or an institution's own directory
  relay/                    turn/ (the built-in relay) and match-making/
  discovery/                local links on the local network
  shared/                   the link format and protocol, used by both sides
  tools/build/              building the installer
```

The repository holds these two folders and nothing else but five files that must sit at the
root: `package.json` and `package-lock.json` (the packages and the build), `.env` (the settings
template), `.gitignore`, and this README. The two halves can be taken apart:

* `backend/` never loads anything from `frontend/`. It runs on its own as a Node process
  (`backend/backend.js`, with one message channel to whatever starts it), so it can move to
  another machine or be started by another program.
* `frontend/pages/` are plain HTML, CSS and JavaScript. They reach the computer only through one
  bridge, `window.electronAPI` (`frontend/desktop/bridges/preload.js`); another host, such as a
  university's own app opening this page from a button, provides the same bridge.

## Building from source

Requires Node.js 22 on Windows.

```
npm install
npm start          # run the app
npm run check      # parse-check every file
npm run build      # build dist/Lab-show-Setup.exe
```
