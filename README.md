# Lab show

Lab show is a Windows desktop app for sharing screens in classrooms, labs and meetings.
A teacher can show their screen to the whole class, or collect the screens of several
students on one device, on the same local network or across the internet. There is no
central server and no account: **every device that shares its screen serves its own
broadcast**, and every connection that leaves the local network is encrypted.

The interface is in Arabic and English, with a light and a dark appearance.

**Download:** [Lab-show-Setup.exe](https://github.com/HusseinALEmara/Lab_show/releases/latest/download/Lab-show-Setup.exe).
Open the file and the installation screen appears at once. Installing over an older version
closes and replaces it.

## How it is used

1. **Create a link.** The host chooses a layout:
   - **One broadcast for everyone:** the host's screen goes to every participant, for
     example a teacher presenting to a class.
   - **Many broadcasts to me:** participants send their screens to the host, who sees them
     all on one page, for example a teacher following students' work in a lab.

   The host then chooses the network (local or global), how long the link stays valid, the
   number of attendees (30, or as many as the device can carry), and whether to be asked
   before anyone joins.
2. **Share the link and give a key.** The host makes keys in **Settings > API keys** and
   gives one privately to the people who may join. The link never contains a key.
3. **Join.** Participants paste the link, type the key and their name, and choose Join.
   **Available links** lists the links of the local network and every global link that is
   live anywhere, newest first; **Saved keys** keeps the keys they were given. Each item has a copy button and an
   arrow that puts it straight into its field.
4. **Broadcast.** Sharing starts as soon as the link is created or joined: there is no extra
   start button and no system pop-up. A floating toolbar (microphone, pause, stop) stays on
   the screen edge it is dragged to; join requests appear beside it with accept and refuse.
   Neither appears in the broadcast.

## Features

- **Local and global links.** A local link works inside one network with no internet. A
  global link reaches any network in the world.
- **Each sender is its own server.** In "many broadcasts to me", each participant's screen
  goes from their device to the host. The link creator's server only learns where each
  broadcast is.
- **Live viewing.** Viewers watch inside the app, with pause and full screen. Voice from
  each participant's microphone can be switched on during the session.
- **Adaptive quality.** The picture uses a direct WebRTC connection when the network allows
  it, and switches to WebSocket when it does not. Quality adjusts to the bandwidth.
- **Attendee limit.** 30 attendees, or, with the switch on, as many as the device can carry:
  new people are refused while its processor stays above its limit (85% by default) or less
  than 400 MB of memory is left.
- **Ask me first.** With the switch on (also while broadcasting), whoever joins with a right
  key waits for the owner to accept. A request nobody answers is refused after 45 seconds;
  after each refusal the same device waits longer before asking again (10 s, 15 s, 30 s,
  1 min, then doubling).
- **Key control (local only).** A presenter can allow viewers to press a small set of keys on
  their device, such as the arrow keys for slides, and can withdraw it at any time.
- **Quiet broadcasting.** Windows notifications can be hidden while the screen is shared, and
  they are restored afterwards, even after a crash.
- **Cancel at any time.** Cancelling a link disconnects everyone who has it.

## How a global link works

Without any setup, a global link is made in this order, always encrypted:

1. **Direct, with no provider.** The router opens a port (UPnP) to the device's own TLS
   port. The link carries the fingerprint of the device's certificate, and the joining app
   accepts that certificate only. This needs UPnP to be switched on in the router.
2. **Cloudflare quick tunnel.** A free HTTPS address on port 443 (`*.trycloudflare.com`),
   with no account. It works behind most firewalls and shared provider addresses (CGNAT).

An institution can use its own domain instead (see the settings below). Nothing public stays
open after the last global broadcast ends: the router port is closed and the tunnel stops.
A plain-HTTP address is never placed in a global link.

## How global links reach everyone

Local links are told on the local network. Global links are told to every Lab show app in
the world over the public **Nostr** network: a set of free public relays, with no account
and no server of ours. Each global link is sent, signed with its device's own key, to
several relays at once, carries its end time, and is removed when it ends; every app reads
them back, newest first, and checks every signature itself. Only the link and its title are
told: joining still needs a key, which the owner gives privately. An institution can use
its own directory instead (`LABSHOW_DIRECTORY_URL` in `.env`, served by
`backend/directory/directory-server.js`).

## Security

- A broadcast key opens a link. The joining app sends the key with a request sealed to it
  (X25519, HKDF-SHA256, AES-256-GCM); the owner's device matches the key with the keys made
  on it and opens the request with that key's private half, which never leaves the app and
  is protected by Windows (DPAPI). Wrong keys lock that address out for a while, and many
  addresses guessing together pause joining to that link for a few minutes. No network
  message ever asks about a key.
- Each link also carries a random token, so a key alone is not enough for another link.
- Every link is encrypted, on the local network too: it points at the device's own TLS port
  (TLS 1.3) and carries its certificate's fingerprint, and the joining app accepts that
  certificate only. Nobody on the same Wi-Fi can read the key, the request or the picture.
- Connections are limited per address and in total. Messages from anyone who has not joined
  are size-limited, and unjoined connections are closed after 20 seconds.
- The app runs on Electron with sandboxed pages, context isolation and locked Electron fuses.
  The server runs in its own isolated process.
- Screen capture needs a click inside the app; no page can start a capture by itself. The
  pages may use the microphone (never the camera), screen capture, the clipboard and full
  screen only.

## Settings

In the app, **Settings** holds the language, the appearance, **API keys** and **Block
notifications**. Every change applies and is saved at once.

**API keys** are what people type to join. Each copy of the app makes its own keys (a key can
be named, copied and removed); the owner gives a key privately to the people who may join.
When someone joins, their app sends the key with a request sealed to it; the owner's device
compares the key with the keys made on it and opens the request with that key's private
half. A key that does not match, or a request that does not open, is refused with the reason.
People keep the keys they were given in **Saved keys** on the join page.

An institution's own settings go in a `.env` file in the app's data folder: a fixed public
address on its own domain (a Cloudflare named tunnel pointed to `http://localhost:47800`) and
its tunnel token, its own TURN relay and STUN servers, the processor load limit, or switching
the free tunnel off. The `.env` file in this repository lists each one with a short comment.

## Limitations

- **Windows only.** The installer and key control are for Windows.
- **Unsigned installer.** Windows SmartScreen may warn on first run until the app is signed
  with a code-signing certificate.
- **Global link time.** A direct link is ready in seconds when the router supports UPnP. A
  free quick tunnel can take from about ten seconds to over a minute, depending on how fast
  its new address appears in DNS.
- **Global links are public.** Their titles are told to everyone; only the key opens them.
- **The free tunnel is a third-party service.** It needs no account but comes with no
  guarantee. Institutions that need reliability should use their own domain.
- **Capacity depends on the broadcasting device.** Each sender serves its own viewers, so a
  busy or weak device carries fewer viewers.

## Built with

Electron, Node.js, Express, Socket.IO, WebRTC, a built-in TURN relay, UPnP (IGD over SSDP),
self-signed TLS with certificate pinning, Cloudflare `cloudflared`, and electron-builder (NSIS).

## Project layout

Two folders, each nested by what its files do:

```
frontend/                 everything the person sees
  desktop/                  the desktop app around the pages
    start/                    where the app starts, and its shared state
    bridges/                  what each page may ask of the app
    windows/screens/          the main window, the broadcast bar, the room window
    windows/tray/             the tray icon and its menu
    ipc/                      the app's answers to the pages, one file per subject
    config/                   where data is kept, settings, network options
    system/                   capture consent, certificate pins, notifications
  pages/                    home (create, join, live broadcasts), room, bar, floating
  components/               broadcasting, watching, the screen, settings
  language/                 the translator, and texts/ in Arabic and English
  media/                    picture quality and the WebSocket picture path
  styles/                   foundation/, pages/ and themes/
  installer/                the Windows installer's icon and script
backend/                  the device's own server, in its own process
  server/                   core/, web/ (join page), encryption/ (TLS), messages/
    handlers/                 host/, members/, public-broadcast/
  sessions/                 links/ and public-broadcast/ in memory
  reach/                    router/ (UPnP) and tunnel/ (Cloudflare)
  relay/                    turn/ (the built-in relay) and match-making/
  discovery/                asking/ and answering/ on the local network
  security/                 limits/ and key-control/
  shared/                   the link format and protocol, used by both sides
  tools/build/              building the installer
```

Every file starts with a short comment that says what it does.

## Building from source

Requires Node.js 22 on Windows.

```
npm install
npm start          # run the app
npm run check      # parse-check every file
npm run build      # build dist/Lab-show-Setup.exe
```
