# lan-chat

**AirDrop for text and files, on every OS.** Run one command on any machine, open the link it prints on every other device on the same Wi-Fi, enter the access code, and start chatting. Paste code, links and notes with Markdown, or drop in files of any type. Nothing to install on the other devices. Zero npm dependencies.

**Landing page:** https://karantrehan3.github.io/lan-chat/

![LAN Chat with Markdown messages, a shared file and a colour per person](docs/screenshot.png)

```bash
npx github:karantrehan3/lan-chat
# LAN chat running. Open on any device on this network:
#   http://192.168.1.3:8787
#
# Access code: K7QM2XPA
# Or open directly: http://192.168.1.3:8787/?k=K7QM2XPA
```

Or clone it:

```bash
git clone https://github.com/karantrehan3/lan-chat && cd lan-chat
node server.js
```

## Features

- **Live**: Server-Sent Events push messages instantly. No polling, no WebSocket library.
- **Markdown**: bold, italics, lists, quotes, links and fenced code blocks with syntax colouring and a copy button.
- **Files**: attach, drag and drop, or paste any file. PNG, JPEG, GIF and WebP images preview inline.
- **A colour per person**: every name gets its own bubble colour.
- **Any device**: laptops, phones, tablets; anything with a browser.
- **Zero dependencies**: only Node built-ins. `app.html` is one file with inline CSS and JS.

## Security

| Threat                     | Defence                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone else on the Wi-Fi  | Random 8-character access code per run (or `LAN_CHAT_CODE`), 256-bit HttpOnly `SameSite=Strict` session cookie                                                      |
| Guessing the code          | 5 login attempts per minute per IP, constant-time comparison                                                                                                        |
| XSS through messages       | Escape-first Markdown renderer, only `http(s)` links, strict CSP with a per-request script nonce                                                                    |
| XSS through uploaded files | Files always download as `application/octet-stream` with `Content-Disposition: attachment` and a `sandbox` CSP. Only raster images render inline, never SVG or HTML |
| Path traversal             | Files are stored under random IDs in a private (`0700`) temp folder; names are only used for download                                                               |
| CSRF / cross-site requests | `SameSite=Strict` cookie, Origin check on every POST, JSON or custom-header-only endpoints                                                                          |
| DNS rebinding              | Requests are only answered for IP, `localhost`, `.local` and `.ts.net` hosts                                                                                        |
| Flooding                   | Message rate limit, 64-client cap, size limits on messages, files and total storage                                                                                 |

Traffic is plain HTTP, so it is only as private as your network. Use a WPA2/WPA3 Wi-Fi you trust, or run it over [Tailscale](https://tailscale.com) for end-to-end encryption.

## Configuration

| Env var          | Default | Does                                     |
| ---------------- | ------- | ---------------------------------------- |
| `PORT`           | `8787`  | Port to listen on                        |
| `LAN_CHAT_CODE`  | random  | Fixed access code that survives restarts |
| `MAX_FILE_MB`    | `1024`  | Largest single file                      |
| `MAX_STORAGE_MB` | `4096`  | Total file storage per run               |

## How it works

```
  Host                                    Other device
  ┌────────────────────────┐              ┌──────────────────────┐
  │ node server.js :8787   │◀─ POST /login ─│ enters access code   │
  │                        │◀─ POST /send ──│ types a message      │
  │ messages in memory     │◀─ POST /upload │ drops a file         │
  │ files in private /tmp  │── SSE /events ▶│ renders live         │
  │                        │── GET /files ─▶│ downloads            │
  └────────────────────────┘              └──────────────────────┘
```

Messages and files are gone when the server stops.

## Notes

- **Firewall**: on macOS, allow `node` to accept incoming connections when prompted.
- **Tailscale**: if the host is on a tailnet, the `100.x` address it prints works from anywhere on your tailnet.

## License

MIT
