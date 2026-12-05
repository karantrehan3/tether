# Tether

**AirDrop for text and files, on every OS.** Run one command on any machine, open the link it prints on every other device on the same Wi-Fi, enter the access code, and start chatting. Paste code, links and notes with Markdown, or drop in files of any type. Nothing to install on the other devices. Zero npm dependencies.

**Landing page:** https://karantrehan3.github.io/tether/

![Tether with Markdown messages, a shared file and a colour per person](docs/screenshot.png)

```bash
npx github:karantrehan3/tether
```

That's the whole install: one command on any machine with Node 18+, nothing on the other devices. It prints a link and an access code; open the link on your phone or other laptop on the same Wi-Fi.

```
Tether running. Open on any device on this network:
  https://192.168.1.3:8787

Access code: K7QM2XPA
Or open directly: https://192.168.1.3:8787/?k=K7QM2XPA
```

Or clone it:

```bash
git clone https://github.com/karantrehan3/tether && cd tether
node server.js
```

## Features

- **Feels like WhatsApp**: bubbles with tails, day separators, ticks of colour per person, a chevron menu to copy, edit or delete your messages.
- **Voice notes**: tap the mic, talk, then send straight away or stop and listen back first.
- **Voice and video calls**: WebRTC, device to device on the Wi-Fi. Up to 6 people. Incoming calls ring (tone, vibration on phones, a notification when the tab is in the background).
  - Mute, camera on/off, **switch between front and back camera**, **flashlight** where the camera has one, screen sharing.
  - Voice calls use the **earpiece** on phones that expose it (Android Chrome), with a speaker toggle.
  - Tuned for smooth video: 720p30, higher bitrate on the LAN, hardware H.264 preferred, screen shares sent sharp.
- **Photos and videos**: previews in the chat, full screen on tap.
- **Files of any size**: attach, drag and drop, or paste. Files stay on the sender's device and stream straight through to whoever opens them, so nothing is stored on the host and there is no size limit.
- **Markdown**: bold, italics, lists, quotes, links and code blocks with syntax colouring.
- **Zero dependencies**: Node built-ins only. The page is plain HTML, CSS and JS (about 100 KB in total).

## Security

| Threat                     | Defence                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone else on the Wi-Fi  | Random 8-character access code per run (or `TETHER_CODE`), 256-bit HttpOnly `SameSite=Strict` session cookie                                                        |
| Guessing the code          | 5 login attempts per minute per IP, constant-time comparison                                                                                                        |
| XSS through messages       | Escape-first Markdown renderer, only `http(s)` links, CSP allows only same-origin scripts and styles (no inline code)                                               |
| XSS through uploaded files | Files always download as `application/octet-stream` with `Content-Disposition: attachment` and a `sandbox` CSP. Only raster images render inline, never SVG or HTML |
| Files left on disk         | None: files stream from the sender's browser to the downloader and are never written to the host                                                                    |
| CSRF / cross-site requests | `SameSite=Strict` cookie, Origin check on every POST, JSON or custom-header-only endpoints                                                                          |
| DNS rebinding              | Requests are only answered for IP, `localhost`, `.local` and `.ts.net` hosts                                                                                        |
| Flooding                   | Rate limits on messages, file offers and downloads, 64-client cap, message size limit                                                                               |

Tether runs over HTTPS by default with a self-signed certificate, so traffic on the Wi-Fi is encrypted and calls and voice notes work (browsers only allow the mic and camera on secure pages). Call media is end-to-end encrypted between devices (DTLS-SRTP).

## HTTPS

- On first run Tether creates a self-signed certificate for `localhost` and the machine's LAN IPs (needs `openssl`, which macOS and Linux ship with), stored in `~/.tether/`.
- One certificate per network, kept across runs: each browser warns **once per network**, including after you switch Wi-Fi and come back.
- The startup output shows the certificate fingerprint and how to get past the warning in Chrome, Safari and Firefox.
- No `openssl`? Tether falls back to plain HTTP: chat and files work, calls and voice notes don't.
- Have a certificate the devices already trust (for example from [mkcert](https://github.com/FiloSottile/mkcert))? `TETHER_CERT=cert.pem TETHER_KEY=key.pem npx github:karantrehan3/tether`
- `--http` turns HTTPS off.

## Configuration

| Env var                      | Default | Does                                          |
| ---------------------------- | ------- | --------------------------------------------- |
| `PORT`                       | `8787`  | Port to listen on                             |
| `TETHER_HTTPS`               | on      | `0` is the same as `--http`                   |
| `TETHER_CERT` / `TETHER_KEY` | none    | Your own certificate and key                  |
| `TETHER_CODE`                | random  | Fixed access code that survives restarts      |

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
index.html        GitHub Pages landing page
```

## Notes

- **Firewall**: on macOS, allow `node` to accept incoming connections when prompted.
- **Tailscale**: if the host is on a tailnet, the `100.x` address it prints works from anywhere on your tailnet.

## License

MIT
