# Tether

**AirDrop for text and files, on every OS.** Run one command on any machine, open the link it prints on every other device on the same Wi-Fi, enter the access code, and start chatting. Paste code, links and notes with Markdown, or drop in files of any type. Nothing to install on the other devices. Zero npm dependencies.

**Landing page:** https://karantrehan3.github.io/tether/

![Tether with Markdown messages, a shared file and a colour per person](docs/screenshot.png)

```bash
npx github:karantrehan3/tether
# Tether running. Open on any device on this network:
#   http://192.168.1.3:8787
#
# Access code: K7QM2XPA
# Or open directly: http://192.168.1.3:8787/?k=K7QM2XPA
```

Or clone it:

```bash
git clone https://github.com/karantrehan3/tether && cd tether
node server.js
```

## Features

- **Live**: Server-Sent Events push messages instantly. No polling, no WebSocket library.
- **Markdown**: bold, italics, lists, quotes, links and fenced code blocks with syntax colouring and a copy button.
- **Files of any size**: attach, drag and drop, or paste any file. It stays on the sender's device and streams straight through to whoever downloads it, so nothing is stored on the host and there is no size limit. The sender keeps their tab open while others download. Small PNG, JPEG, GIF and WebP images preview inline.
- **Voice notes**: tap 🎤 to record, tap again to send. They stream like any other file and play inline.
- **Audio and video calls, screen sharing**: WebRTC, peer to peer. The server only relays the call setup, so audio and video go straight between devices on the Wi-Fi. Up to 6 people in a call.
- **A colour per person**: every name gets its own bubble colour. You pick a name on your first visit and the browser remembers it.
- **Any device**: laptops, phones, tablets; anything with a browser.
- **Zero dependencies**: only Node built-ins. The page is plain HTML, CSS and JS in `app/`.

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

By default traffic is plain HTTP, so it is only as private as your network. Run with `--https` (below) to encrypt it on the Wi-Fi. Calls and voice notes need HTTPS, because browsers only allow the microphone and camera on secure pages. Call media is always encrypted (DTLS-SRTP).

## HTTPS

```bash
node server.js --https
```

- Creates a self-signed certificate for `localhost` and every LAN IP (needs `openssl`), stored in `~/.tether/` and reused across runs.
- Each device shows a certificate warning the first time. Compare the SHA-256 fingerprint the server prints with the one in the browser's certificate viewer, then continue.
- Session cookies get the `Secure` flag, and traffic on the Wi-Fi is encrypted.
- To avoid the warning, use a certificate the devices already trust: `TETHER_CERT=cert.pem TETHER_KEY=key.pem node server.js` (for example from [mkcert](https://github.com/FiloSottile/mkcert) with its root CA installed on each device).

## Configuration

| Env var                      | Default | Does                                          |
| ---------------------------- | ------- | --------------------------------------------- |
| `PORT`                       | `8787`  | Port to listen on                             |
| `TETHER_HTTPS`               | off     | `1` is the same as `--https`                  |
| `TETHER_CERT` / `TETHER_KEY` | none    | Your own certificate and key (turns on HTTPS) |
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
├── main.js       chat, presence, file sharing
├── voice.js      voice notes
├── call.js       WebRTC calls (mesh), camera, screen share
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
