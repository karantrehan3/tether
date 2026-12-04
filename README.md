# lan-chat

**AirDrop for text, for every OS.** Run one command on any machine, open the URL it prints on every other device on the same Wi-Fi, and start chatting — paste code, links, tokens, notes across laptops and phones. Nothing to install on the other side. Zero npm dependencies. ~150 lines total.

```bash
npx github:karantrehan3/lan-chat
# LAN chat running. Open on any device on this Wi-Fi:
#   http://192.168.1.3:8787
```

Or clone it:

```bash
git clone https://github.com/karantrehan3/lan-chat && cd lan-chat
node server.js            # PORT=9000 node server.js to change the port
```

## Why

Moving a snippet between a Mac and a Windows laptop sitting next to each other usually means emailing yourself, a Slack DM to yourself, or a cloud notes app. This keeps it on your network: one host, one URL, a browser on everything else.

## Features

- **Live** — Server-Sent Events push messages instantly, no polling, no WebSocket library
- **Built for pasting** — multi-line, monospace, whitespace preserved, one-click **copy** on every message (works over plain HTTP too)
- **Any device** — laptops, phones, tablets; anything with a browser
- **History on join** — late joiners get the last 500 messages
- **Zero dependencies** — only Node's built-in `http`; `index.html` is a single file with inline CSS/JS

## How it works

```
  Laptop A (host)                         Laptop B / phone
  ┌──────────────────────┐                ┌────────────────────┐
  │ node server.js :8787 │◀── GET / ──────│ browser            │
  │                      │◀── POST /send ─│  (types a message) │
  │  in-memory messages  │── SSE /events ▶│  (renders live)    │
  └──────────────────────┘                └────────────────────┘
```

| Route | Does |
|---|---|
| `GET /` | Serves `index.html` |
| `GET /events` | SSE stream: replays history, then every new message |
| `POST /send` | `{ name, text }` → broadcast to all connected clients |

## Notes

- **No auth** — anyone on your network with the URL can read and post. Use it on networks you trust.
- **Ephemeral** — messages live in memory; restart the server and they're gone.
- **Firewall** — on macOS, allow `node` to accept incoming connections when prompted.
- **Tailscale** — if the host is on a tailnet, the `100.x` address it prints works from anywhere on your tailnet.

## License

MIT
