# Security

## Reporting a problem

Please report vulnerabilities privately through GitHub: **Security → Report a vulnerability** on this repository, or [open an advisory directly](https://github.com/karantrehan3/tether/security/advisories/new).

Include what you found, how to reproduce it, and which version or commit you tested. You'll get a reply as soon as I can look at it; this is a one-person project, so please allow a few days.

## Supported versions

Only the latest release and `main` get fixes.

## Scope

Tether is built for a trusted local network. In scope:

- Getting into a room without the access code
- Reading or changing messages or files from another device on the Wi-Fi
- Script injection through messages, names, file names or link previews
- Making the host fetch private or local addresses through link previews
- Anything that writes shared files to the host's disk

The threat model and the defence for each threat are listed in the [README's Security section](README.md#security).
