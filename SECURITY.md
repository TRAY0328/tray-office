# Security

## Reporting a vulnerability

Please report security issues privately through GitHub:
[Report a vulnerability](https://github.com/TRAY0328/tray-office/security/advisories/new).

Include the version, your platform, and the steps to reproduce. You will get an
answer within a few days. Please do not open a public issue for a vulnerability.

## What the app does with your machine

TRAY Office is a local application:

- The server binds to `127.0.0.1` only and rejects any other `Host` header.
- Writes are JSON-only and restricted to the workspace folder; paths that escape the
  workspace are rejected.
- There is no telemetry, no CDN and no outbound network call in the app itself.
  The only network traffic is what the AI CLI or MCP client you connect sends.
- The embedded TRAY Cut editor is run as a child process on the same loopback
  interface and is reached through a reverse proxy that only accepts same-origin
  requests.

## Supported versions

| Version | Supported |
|---|---|
| 0.2.x | yes |
| 0.3.x (development) | security fixes only |

## Scope

Reports about the app, the local server, the exporters and the reverse proxy are in
scope. Issues that require an attacker to already have local code execution are out of
scope, as are vulnerabilities in third-party AI CLIs.
