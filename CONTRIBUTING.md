# Contributing

Thanks for taking a look. Tether is small on purpose, so the bar for adding things is "does it help get something from one device to another".

## Ground rules

- **No npm dependencies.** The server uses Node built-ins only, and the page is plain HTML, CSS and JS. A pull request that adds a dependency will be asked to remove it.
- **Nothing leaves the room.** Messages stay in memory, files stream from the sender and are never written to the host's disk, and the host never calls out to the internet except for link previews (which can be turned off).
- **Node 18+.** Don't use APIs newer than Node 18 in `server.js`, `unfurl.js`, `cert.js` or `banner.js`.

## Running it

```bash
git clone https://github.com/karantrehan3/tether && cd tether
node server.js          # HTTPS with a self-signed certificate
node server.js --http   # plain HTTP, handy while working on the UI
```

Open the printed link on a phone on the same Wi-Fi to try it for real.

## Before you open a pull request

```bash
npm test                                   # node:test, no installs needed
npx prettier@3 --check . --ignore-path .gitignore
```

- Add a test in `test/` for server or security changes. The tests start `server.js` on a free port with its own temporary `HOME`.
- Keep commits in the `type: description` form (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
- For UI changes, include a screenshot from a phone and a laptop.

## Where things live

See the file map in the [README](README.md#how-it-works).

## Security issues

Please don't open a public issue. See [SECURITY.md](SECURITY.md).
