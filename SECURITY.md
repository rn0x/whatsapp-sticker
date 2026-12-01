# Security policy

## Supported versions

Security fixes are applied to the current `main` branch. There are no long-term
support branches.

## Reporting a vulnerability

Please do not open a public issue for a vulnerability. Instead, contact the
maintainer privately through GitHub (`@rn0x`) with:

- A short description and impact.
- Steps to reproduce.
- Affected version/commit.
- Any suggested mitigation.

You will receive an acknowledgement when possible. Please allow time for a fix
before public disclosure.

## Operational security

- `whatsapp-web.js` is **not** an official WhatsApp client. Use a dedicated
  account and accept the risk of account restrictions.
- Keep `.env`, `data/`, `.wwebjs_auth/`, database files and logs out of Git.
- Treat the WhatsApp session directory like a password.
- Restrict the HTTP port (`/healthz`, `/readyz`, `/metrics`) to trusted networks
  or put it behind a reverse proxy with authentication.
- Review `docs/PRIVACY.md` before promising retention behavior to users.
- Do not run multiple bot processes against the same WhatsApp account or
  session directory.
