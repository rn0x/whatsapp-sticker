# Contributing

Thanks for improving WhatsApp Sticker Bot. This project is an ES-module Node.js
application with a durable SQLite queue and a WhatsApp Web client.

## Before you start

- Read `README.md`, `docs/ARCHITECTURE.md` and `docs/COMMANDS.md`.
- Keep changes small and focused; one logical change per pull request.
- Do not commit `.env`, `data/`, `.wwebjs_auth/`, generated media or logs.
- Do not add unofficial WhatsApp APIs without a clear failure path and a test.

## Development setup

```bash
npm ci
cp .env.example .env
npm test
npm start
```

Windows uses `copy .env.example .env` instead of `cp`.

## Code style

- JavaScript only, ES modules (`.mjs`), no TypeScript and no `require`.
- Use structured `pino` logging; do not add `console.log`.
- Keep SQLite as the source of truth; in-memory state is cache only.
- Preserve exact dependency versions unless a deliberate upgrade is part of the
  change.
- Add or update tests for behavior changes.

## Checks

```bash
npm test
Get-ChildItem -Recurse -Filter *.mjs src,test | ForEach-Object { node --check $_.FullName }
```

On Linux/macOS:

```bash
find src test -name '*.mjs' -print0 | xargs -0 -n1 node --check
```

## Pull requests

Include:

- What changed and why.
- How it was tested.
- Any deployment or configuration impact.
- Screenshots for landing-page changes.

## Security and privacy

Do not open a public issue for a vulnerability. Follow `SECURITY.md`.
