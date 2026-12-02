# Changes of 2026-12-02: one line of code, and a frontend / backend / desktop layout

Not committed or pushed (the founder reviews the features first).

## 1. The two lines merged
- Base: branch `hardening/2026-12-01` (GitHub).
- Added: the 22 uncommitted changes of version 3.0.13 from `Desktop\Lab_show` (the copy that
  is installed on the founder's computer), applied with a three-way merge; the original folder
  was not touched. Four conflicts were resolved by hand.
- Founder's decision: joining uses a **typed code and the link's random token; no password**
  (the 3.0.13 design). Kept from the hardening branch: the brute-force lock (`guardedJoin`),
  now counting wrong codes and wrong tokens. The 3.0.13 counter was dropped: it wrote into a
  copy returned by `serialize()` and never counted anything.
- A local session now also needs the link token (it did not on the hardening branch).
- Removed: `password-policy.js` and its tests (no password exists any more).

## 2. New layout
```
desktop/    Electron main process: main.js, preload.js, config/, system/
frontend/   pages/home, pages/room, pages/floating, components/, language/, media/, styles/, assets/
backend/    backend.js (process entry), server/, sessions/, reach/, relay/, discovery/, security/, common/
shared/     links.js, protocol.js (used by both the frontend and the backend)
installer/  icon, installer.nsh, bundled/ (cloudflared for the build)
tests/      unit/, integration/, smoke/, e2e/, helpers/
tools/      build/, dev/ (dev/setup holds the old bootstrap scripts)
docs/       vision/, design/, security/, changes/
```
- Every file moved with `git mv` (history kept); every relative `require` and HTML `src`/`href`
  recomputed from its new place by a script, string paths fixed by hand.
- `npm run check` now walks every folder (`tools/dev/check-syntax.js`) instead of a hand list.
- `npm test` runs one file at a time: test servers in different files share the LAN discovery
  port 41234, and in parallel they answered each other's "code taken" probes (5 false failures).

## Tests (founder's computer, 2026-12-02)
- `npm run check`: 39 of 39 files parse.
- `npm test`: 142 of 142 pass, 1 skipped (needs Playwright).
- The app starts from the new layout (four Electron processes, back end up); the window itself
  was not yet checked by eye.

## Still open (next steps of the founder's order)
1. Security fixes from the review of 2026-12-01: Electron 35 -> a supported version with
   `sandbox: true`; socket.io / engine.io / ws updates; close the tunnel when its session ends;
   no plain-http global link; UDP discovery limit; connection and message-size caps.
2. Global link: direct and encrypted first (router port or IPv6, certificate fingerprint in the
   link), then the free Cloudflare tunnel, a domain from `.env` over both.
3. No screen-share pop-up: the "create link" click is the consent; a visible "your screen is
   being broadcast" bar with a stop button.
4. Installer: one direct Setup file, opening straight on the install screen.
5. `frontend/pages/floating/floating.html` is not opened by any page now: keep or remove.
