# Changelog

## Unreleased

- Removed the single-file apps and their release workflow: published to npm as `tether-lan`, so `npx tether-lan` (Node 18+ on the host) is the one way to run it
- QR code of the direct link in the startup output, so a phone joins by scanning (`qr.js`, a minimal encoder with no dependencies)
- Automated tests (`npm test`, Node's built-in runner, no installs) and CI on Linux, macOS and Windows
- Tests for file transfer end to end, chat edits, calls, link previews, the startup screen and port fallback; CI on Node 22 fails if line coverage drops below 90% (`npm run coverage` to see it)
- The host exits cleanly on SIGTERM
- Contributing guide, security policy, issue and pull request templates
- LinkedIn deck (`deck.html`, `docs/deck/tether-deck.pdf`) and a landing page focused on sending files, photos and links

## 1.2.0

- Tether logo on startup in the terminal, with the link, access code and direct link
- Plain HTTP on the same port redirects to HTTPS
- Install from the terminal only, so the single-file apps skip browser download warnings

## 1.1.0

- Single-file apps for macOS, Linux and Windows (x64 and ARM), built with Node single executable applications
- Self-signed certificates made with Node's built-in crypto, no openssl needed
- Release workflow that builds every app and starts each one on its own OS before publishing

## Before 1.1.0

- Chat with Markdown, edits and deletes, typing indicator and link previews
- Files of any size streamed from the sender, photos and videos with a full-screen viewer
- Voice notes, and voice or video calls between devices on the Wi-Fi
- Access code login, HTTPS by default, rate limits and DNS-rebinding protection
