# Live Screen security/integrity notes

- Set `LIVE_SCREEN_ADMIN_PIN` and `LIVE_SCREEN_OPERATOR_PIN` as Cloudflare secrets.
- The legacy `LIVE_SCREEN_PIN` secret is no longer accepted.
- PIN verification returns a short-lived signed session token; the PIN is not reused as the API/WebSocket credential.
- Administrator-only operations are enforced server-side: settings, slide-theme changes, blank-screen settings, media upload/cleanup, history access, service replacement/import and OpenLP export.
- Controller WebSocket/API state updates are restricted to presentation state, lyrics/verse-order changes, Bible split settings and image slideshow settings for the existing service.
- Controller requests cannot replace the current service.
- The separate Owner role and Owner PIN authentication endpoint have been removed. The legacy `LIVE_SCREEN_OWNER_PIN` secret is temporarily retained as an input to session signing so existing Admin/Controller sessions are not invalidated by this update; it is no longer an authentication method.
- Media cleanup protects media referenced by the current service and retained history and also protects unreferenced uploads less than 30 minutes old.
- SVG uploads are rejected. Image uploads are limited to 50 MB; video uploads to 500 MB.
- Viewer access remains unauthenticated.
- Use HTTPS/WSS in production.
