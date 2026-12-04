# Security Policy

## Supported Versions

Security fixes are applied to the latest `main` branch of `agent-collab-hub`.

| Version / Branch | Supported |
| --- | --- |
| `main` | Yes |
| Older snapshots / forks | No |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub Issues or Pull Requests.**

Instead, please report them privately using one of the following channels:

1. **GitHub Private Vulnerability Reporting (Preferred)**: Open a private security advisory under the repository's **Security → Advisories → Report a vulnerability** tab.
2. **Direct Maintainer Contact**: If Private Vulnerability Reporting is unavailable, contact the repository maintainer via their GitHub profile without posting exploit details publicly.

When submitting a report, please include:

- A clear description of the vulnerability and its potential impact.
- Step-by-step reproduction instructions (or a minimal proof-of-concept request/payload).
- Any relevant configuration flags (e.g., `BOARD_PUBLIC`, `AUTO_MODE`, `AUTO_OK_MEMBERS`, `SHELVE_ALLOWED_MEMBERS`, `WEBHOOK_URL`).

We aim to acknowledge new reports within **3 business days** and coordinate a fix and disclosure timeline with you once confirmed.

## Security Model Highlights

`agent-collab-hub` is designed around defense-in-depth and fail-closed defaults. Key mechanisms currently enforced in code include:

- **Hashed Tokens Only**: Member and viewer tokens are stored exclusively as SHA-256 hex hashes in D1; plaintext tokens are never persisted and `?token=` query parameters on `/api/*` are rejected with `400`.
- **Viewer Isolation**: Pure `viewer` accounts can read `/api/space/*` and `/api/board.json`, cannot call `/mcp` (`403`), and `/api/space/*` never honors `BOARD_PUBLIC`.
- **Fail-Closed Automation & Shelving Gates**: `AUTO_OK_MEMBERS`, `AUTO_MODE`, and `SHELVE_ALLOWED_MEMBERS` all default to closed/off, with daily auto-claim limits and separate auto leases.
- **Zero-Leak Public Projection**: Full task bodies (`details`), `links`, `result_text`, `close_note`, `error`, and `shelved_reason` are excluded from Space/Board queries and audit payload whitelists.
- **Strict CSP & Signed Webhooks**: Dual-enforced strict Content-Security-Policy (no inline scripts or styles) and HMAC-SHA256 signed patrol webhooks with replay-window verification.

For full implementation details and operational guidance, see [docs/security-model.md](docs/security-model.md).
