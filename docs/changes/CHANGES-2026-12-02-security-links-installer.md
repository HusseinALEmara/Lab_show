# Changes of 2026-12-02 (night): security, real global links, no capture pop-up, installer

Version 3.1.0. Committed locally on `hardening/2026-12-01`; not pushed (the founder reviews the
features first). Every number below was measured on the founder's computer on 2026-12-02.

## 1. Security (the review of 2026-12-01)
| Finding | Fix | Proof |
|---|---|---|
| Electron 35.7.5 out of support (45 advisories, 12 high) | Electron 45.5.0 (current supported line); `sandbox: true` in every window; Electron fuses (no run-as-node, no NODE_OPTIONS, no --inspect, asar integrity) | `npm audit --omit=dev`: 0; the pages run without `require`/`process` (live DevTools check) |
| socket.io / engine.io / ws advisories | engine.io 6.6.13, ws 8.23.1 (override for the client's copy) | `npm audit --omit=dev`: 0 vulnerabilities |
| Tunnel stayed open after the session | `releaseWebUrl`: the tunnel stops when no global session or broadcast is left; no warm-up at start | live: 1 `cloudflared` during the link, 0 three seconds after ending it |
| Plain-http global link | the router opens only the TLS port; a global link never carries a plain address, and the joiner never tries one | tests: links, server, fakes |
| UDP code enumeration (10,000 guesses in 1.1 s) | 20 questions per 10 s per address (`backend/security/udp-limiter.js`) | probe: 10,000 guesses, no answer |
| Unlimited connections, 4 MB pre-join messages | at most 100 connections per address and 2,500 in all; 16 KB before sign-in, else closed; sign in within 20 s (`connection-guard.js`) | probe and `tests/integration/tls-direct.test.js` |
| Join without the link on a local session | every session requires the link token (merge of 3.0.13) | probe: `bad-token` |

Still open, by design or for later: the brute-force lock is per address (an attacker with many
addresses is still stopped by the 12-character token, 32^12); a device on the LAN can still answer
"code taken" to every probe; the installer is unsigned (Windows SmartScreen "unknown publisher"
until a code-signing certificate is bought); TURN may relay to any UDP port of this device's own
LAN address for a session member.

## 2. Global link: direct and encrypted first, then the free tunnel
- Each device makes its own TLS certificate once (`backend/server/tls-identity.js`, kept in
  `data/.../work/tls`), serves the same server on a separate TLS port, and only that port is
  mapped on the router (UPnP). The link carries `f` = SHA-256 of the certificate; the joining
  app pins it (`desktop/system/certificate-pins.js`, Electron `setCertificateVerifyProc`): only
  that certificate on that address is accepted; everything else keeps normal verification.
- The quick tunnel is tried at the same time and placed in the same link; the joiner tries the
  direct address first, then the tunnel. An institution's domain in `.env` is the only address.
- Proven under the real Electron (`npm run test:electron`): pinned certificate accepted in the
  main process and in a sandboxed page; another fingerprint refused; no pin refused (5/5).
- Real internet test (2026-12-02): a global link through the tunnel, joined by an outside client
  with the token and the typed code in 1.2 s. The founder's router (192.168.0.1) answers SSDP
  only as a media server and WPS device, not as an Internet Gateway Device: UPnP port mapping is
  switched off there, so the direct path could not be tried through it. Switching UPnP on in the
  router enables it with no change in the app.
- Tunnel creation took 115 s because the first attempt was killed at 45 s and restarted; the first
  attempt now has 100 s.

## 3. Problems found and fixed on the way
- **3.0.13 never started its server when the tunnel was on**: `backend.js` returned early
  ("tunnel enabled, skipping UPnP port mapper"), so the main window was never created. Fixed;
  a test keeps it from coming back.
- **Wrong address in local links**: the first listed adapter was used (VirtualBox,
  192.168.56.1). The address with the default route now comes first (`refreshPrimaryIPv4`, a
  UDP socket "connected" outward, no packet sent); the live local link showed 192.168.0.101.
- **The router search went out of the virtual adapter and stopped on the first send error**
  (43 ms). It is now bound to the primary address and ignores single send errors.
- **A single broadcast did not start with its link** (it waited for a second click). It now
  starts at once after creation.

## 4. Screen capture without a pop-up
- The click on "create link", "join", or opening the public broadcast arms one capture for that
  window (`desktop/system/capture-consent.js`, 5 minutes, used once); the request is granted with
  no dialog; any other request is refused.
- While any window captures, a red always-on-top bar "شاشتك تُبث الآن" with "إيقاف البث" shows
  at the top of the screen (excluded from the capture). Its button stops every captured track and
  ends the broadcast. Live check: bar shown after the click, gone after stop, no page errors.

## 5. Installer
- One file, `Lab-show-Setup.exe` (no version in the name), so the permanent link
  `releases/latest/download/Lab-show-Setup.exe` always gives the newest; README and release
  notes link it directly.
- No language-choice window first: the installer opens on its install screen (Arabic).

- The installer is Arabic only (`nsis.language` 1025, no language window); its first screen is
  "Choose Installation Options" (read through Windows UI Automation on 2026-12-02), and it sees
  an existing per-user installation and upgrades it.
- electron-builder 26 needs `IS_POWERSHELL_AVAILABLE` before `_CHECK_APP_RUNNING` in a custom
  `customCheckAppRunning` (`installer/installer.nsh`); without it NSIS stops ("warning 6000").
- The executable now says "Lab show" (product, publisher, version 3.1.0) instead of Electron /
  GitHub, Inc. (`signAndEditExecutable: true`, `author`). Windows Defender Firewall asks once,
  the first time the app listens for connections; a per-user install cannot add a firewall rule
  without administrator rights, so the user answers that one Windows prompt.

## Build and install (founder's computer, 2026-12-02)
- `dist/Lab-show-Setup.exe`, 136,958,943 bytes, SHA-256
  `B4119982BF86B256CCE9CFEAD475D2F854FE628FB7E37D16E329A974B059F309`.
- Installed silently over 3.0.13 (`/S`, exit 0): Windows lists "Lab show 3.1.0", publisher
  "Lab show"; `cloudflared.exe` and the desktop shortcut are present.
- The installed app, driven live: local link on 192.168.0.101, capture with no pop-up, bar shown
  and stopped, no page errors; a global link in 9 s through the tunnel, joined from outside over
  the internet in 0.75 s; the tunnel process gone after the link ended.

## Tests
- `npm run check`: 47 of 47 files parse. `npm test`: 154 of 154 pass, 1 skipped (Playwright).
- `npm run test:electron`: 5 of 5. Probe: every finding above closed (see table).
