# Security notes

- `LIVE_SCREEN_ADMIN_PIN` and `LIVE_SCREEN_OPERATOR_PIN` must be stored as Cloudflare secrets.
- Do not commit PINs, credentials, `.dev.vars`, Wrangler state or Cloudflare account data.
- PIN verification produces a short-lived signed session token. The PIN is not reused as the API/WebSocket credential.
- Administrator-only operations are enforced server-side.
- Operator requests are restricted to presentation operations for the existing service.
- Operators cannot replace the current service.
- Viewer access is intentionally unauthenticated.
- SVG uploads are rejected.
- Upload size limits are enforced server-side.
- Use HTTPS/WSS in production.
