# Tether

[![CI](https://github.com/karantrehan3/tether/actions/workflows/ci.yml/badge.svg)](https://github.com/karantrehan3/tether/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/karantrehan3/tether)](https://github.com/karantrehan3/tether/releases/latest) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) ![Dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen.svg)

**AirDrop for text and files, on every OS.** Run one command on any machine, open the link it prints on every other device on the same Wi-Fi, enter the access code, and start chatting. Paste code, links and notes with Markdown, or drop in files of any type. Nothing to install on the other devices. Zero npm dependencies.

**Landing page:** https://karantrehan3.github.io/tether/

![Tether with Markdown messages, a shared file and a colour per person](docs/screenshot.png)

```bash
npx github:karantrehan3/tether
```

That's the whole install: one command on any machine with Node 18+, nothing on the other devices. It prints a link and an access code; open the link on your phone or other laptop on the same Wi-Fi.

```
  TETHER  (the logo, in orange)

  The group chat that lives on your Wi-Fi.

  ● Running over HTTPS

  ➜  Open    https://192.168.1.3:8787
  ➜  Code     K7QM2XPA
  ➜  Direct  https://192.168.1.3:8787/?k=K7QM2XPA

  (a QR code of the direct link sits to the right, for joining from a phone)
```

No Node? One line in the terminal downloads Tether as a single app with Node built in, and starts it:

```bash
# macOS (Apple silicon; Intel Macs use macos-x64)
curl -fsSL https://github.com/karantrehan3/tether/releases/latest/download/tether-macos-arm64.tar.gz | tar xz && ./tether-macos-arm64/tether

# Linux (x64; ARM uses linux-arm64)
curl -fsSL https://github.com/karantrehan3/tether/releases/latest/download/tether-linux-x64.tar.gz | tar xz && ./tether-linux-x64/tether
```

```powershell
# Windows PowerShell (x64; ARM uses windows-arm64)
curl.exe -fsSLO https://github.com/karantrehan3/tether/releases/latest/download/tether-windows-x64.zip; tar -xf tether-windows-x64.zip; .\tether-windows-x64\tether.exe
```

- Fetched from the terminal, the app skips the warnings browsers attach to unsigned downloads.
- On Windows, allow it on **private networks** when the firewall asks, or other devices can't reach it.
- Each release lists SHA-256 checksums in `SHA256SUMS.txt`.

Or clone it:

```bash
git clone https://github.com/karantrehan3/tether && cd tether
node server.js
```

## Features

- **Feels like WhatsApp**: bubbles with tails, day separators, a colour per person, and a chevron menu to copy, edit or delete.
  - **Delete for me** hides a message in your browser; **delete for everyone** leaves a "This message was deleted" note.
  - **Typing indicator** in the header and the chat.
  - **Link previews** for YouTube, Vimeo, X, Spotify, SoundCloud, TikTok, Reddit and any page with preview tags.
- **Voice notes**: tap the mic, talk, then send straight away or stop and listen back first.
- **Voice and video calls**: WebRTC, device to device on the Wi-Fi, no internet needed. Up to 6 people.
  - A gentle chime, a banner and a background notification tell the chat a call has started; each call is logged in the chat with who joined and how long it ran.
  - Mute, camera on/off, **switch between front and back camera**, **flashlight** where the camera has one, screen sharing.
  - Voice calls use the **earpiece** on phones that let the page pick it (Android Chrome), with a speaker toggle.
  - In a 1:1 call, drag the small video anywhere or tap it to swap; phone video keeps its own shape.
  - Tuned for smooth video: 720p30, higher bitrate on the LAN, hardware H.264 preferred, screen shares sent sharp.
- **Photos and videos**: the sender's tab sends a small thumbnail with each one, so bubbles show at the right shape at once and stay visible after the sender leaves. Tap for full screen, then swipe or use the arrow keys through every photo in the chat.
- **Files of any size**: attach, drag and drop, or paste. Files stay on the sender's device and stream straight through to whoever opens them, so nothing is stored on the host and there is no size limit.
- **Markdown**: bold, italics, lists, quotes, links and code blocks with syntax colouring.
- **Zero dependencies**: Node built-ins only. The page is plain HTML, CSS and JS (about 48 KB gzipped, server included).

## Security

| Threat                                   | Defence                                                                                                                                                                                                                                        |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone else on the Wi-Fi                | Random 8-character access code per run (or `TETHER_CODE`), 256-bit HttpOnly `SameSite=Strict` session cookie                                                                                                                                   |
| Guessing the code                        | 5 login attempts per minute per IP, constant-time comparison                                                                                                                                                                                   |
| XSS through messages                     | Escape-first Markdown renderer, only `http(s)` links, CSP allows only same-origin scripts and styles (no inline code)                                                                                                                          |
| XSS through uploaded files               | Files always download as `application/octet-stream` with `Content-Disposition: attachment` and a `sandbox` CSP. Only raster images render inline, never SVG or HTML                                                                            |
| Files left on disk                       | None: files stream from the sender's browser to the downloader and are never written to the host                                                                                                                                               |
| CSRF / cross-site requests               | `SameSite=Strict` cookie, Origin check on every POST, JSON or custom-header-only endpoints                                                                                                                                                     |
| DNS rebinding                            | Requests are only answered for IP, `localhost`, `.local` and `.ts.net` hosts                                                                                                                                                                   |
| Flooding                                 | Rate limits on messages, file offers and downloads, 64-client cap, message size limit                                                                                                                                                          |
| Link previews used to probe your network | The host only fetches public addresses on ports 80/443 (private, loopback, link-local, CGNAT and metadata ranges are refused, including IP forms like `0x7f000001`), 3 redirects, 4 s timeout, size caps. `TETHER_UNFURL=0` turns previews off |
| Stolen or old sessions                   | Sessions expire after 7 days; the cookie is named per port so two hosts on one machine never share a login                                                                                                                                     |

Tether runs over HTTPS by default with a self-signed certificate, so traffic on the Wi-Fi is encrypted and calls and voice notes work (browsers only allow the mic and camera on secure pages). Call media is end-to-end encrypted between devices (DTLS-SRTP).

## HTTPS

- On first run Tether creates a self-signed certificate for `localhost` and the machine's LAN IPs, stored in `~/.tether/`. It is made with Node's built-in crypto, so nothing else needs to be installed.
- One certificate per network, kept across runs: each browser warns **once per network**, including after you switch Wi-Fi and come back.
- The startup output shows the certificate fingerprint and how to get past the warning in Chrome, Safari and Firefox.
- If `~/.tether/` can't be written, Tether falls back to plain HTTP: chat and files work, calls and voice notes don't.
- Have a certificate the devices already trust (for example from [mkcert](https://github.com/FiloSottile/mkcert))? `TETHER_CERT=cert.pem TETHER_KEY=key.pem npx github:karantrehan3/tether`
- Typed the address without `https://`? The same port answers plain HTTP with a redirect to the HTTPS link, so it still opens.
- `--http` turns HTTPS off.

## Configuration

| Env var                      | Default | Does                                                               |
| ---------------------------- | ------- | ------------------------------------------------------------------ |
| `PORT`                       | `8787`  | Port to listen on                                                  |
| `TETHER_HTTPS`               | on      | `0` is the same as `--http`                                        |
| `TETHER_CERT` / `TETHER_KEY` | none    | Your own certificate and key                                       |
| `TETHER_CODE`                | random  | Fixed access code that survives restarts                           |
| `TETHER_UNFURL`              | on      | `0` turns link previews off (the host then never fetches anything) |

## How it works

```
  Sender tab                 Host (server.js)                 Receiver tab
  ──────────                 ────────────────                 ────────────
  POST /offer  ───────────▶  announces file over SSE  ──────▶ shows file card
                                                     ◀─────── GET /files/:id
  ◀─────── SSE "pull"        asks the sender for it
  POST /push/:id  ═════════▶ pipes bytes straight through ══▶ browser download
```

- Messages live in memory and are gone when the server stops.
- Files never touch the host's disk. When the sender closes their tab, their files show as offline.

```
app/
├── index.html    chat page
├── style.css
├── icons.js      inline SVG icons
├── main.js       chat, name, file sharing
├── media.js      photo and video previews, viewer
├── voice.js      voice notes (record, review, play)
├── call.js       WebRTC calls: ringing, camera switch, flashlight, screen share
├── markdown.js   escape-first Markdown renderer
├── login.html
└── login.css
server.js         HTTP server, auth, SSE, file relay, call signalling
unfurl.js         link previews (safe fetching, oEmbed)
cert.js           self-signed certificate from Node's crypto
banner.js         startup output
qr.js             QR code of the direct link (byte mode, level M)
index.html        GitHub Pages landing page
```

## Notes

- **Two hosts**: each host is its own room with its own access code. If the port is busy (say, a second Tether on the same machine), it moves to the next free one (8788, 8789, … up to 10 tries) with its own login.
- **No Wi-Fi?** Bluetooth isn't possible from a browser. Turn on a phone hotspot and run Tether on a laptop joined to it.
- **Firewall**: on macOS, allow `node` to accept incoming connections when prompted.
- **Tailscale**: if the host is on a tailnet, the `100.x` address it prints works from anywhere on your tailnet.

## Building the apps

```bash
node scripts/build-binaries.js              # all six
node scripts/build-binaries.js linux-x64    # or just some
```

- Runs on macOS (macOS apps need `codesign`). Output goes to `dist/`.
- Uses [Node single executable applications](https://nodejs.org/api/single-executable-applications.html): the app is stamped into the official Node binary for each platform, downloaded from nodejs.org and checked against its SHA-256 list.
- Pushing a `v*` tag runs the same build in GitHub Actions, starts each app on its own OS, and publishes the release.

## Contributing

- Ideas and bug reports are welcome in [issues](https://github.com/karantrehan3/tether/issues). Security problems go through [SECURITY.md](SECURITY.md) instead.
- `npm test` runs the test suite with Node's built-in runner, nothing to install. CI runs it on Linux, macOS and Windows with Node 18 and 22.
- Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. The short version: no npm dependencies, and nothing leaves the room.
- Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

MIT
