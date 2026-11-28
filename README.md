# Live Screen

Cloudflare Workers + Durable Objects + R2 live presentation controller.

## Access levels
- **Controller** — shared Controller PIN. Runs services, navigates slides, edits lyrics and verse order, and uses the existing presentation controls.
- **Admin** — Microsoft sign-in through Cloudflare Access. Includes Controller abilities, OpenLP service import/export, slide-theme management, recent-service history, media cleanup, the optional audience-screen Home button and its destination URL, and the church CCLI licence number.
- **Viewer** — unauthenticated audience-facing Live Screen.

Authentication uses short-lived signed session tokens after PIN verification; the PIN itself is not reused as the API/WebSocket credential.

## Audience screen settings
The audience screen always opens directly on Live Screen. There is no landing-page mode or landing-page design configuration. Administrators can optionally show a Home button in the top-left corner and configure its destination URL in Settings. The church CCLI licence number is also editable by Admin and appears with song information; each song's own CCLI number remains separate.

## Deployment
Set `LIVE_SCREEN_ADMIN_PIN` and `LIVE_SCREEN_OPERATOR_PIN` as Cloudflare secrets. The old `LIVE_SCREEN_PIN` secret is no longer supported. Cloudflare Access should protect `/control/admin` with Microsoft Entra ID, while `/control` remains available for the shared Controller PIN. The Worker accepts `Cf-Access-Authenticated-User-Email` only when its domain matches the configured Microsoft domain; set `LIVE_SCREEN_MICROSOFT_DOMAIN` accordingly.

The legacy `LIVE_SCREEN_OWNER_PIN` secret is no longer used for a separate Owner permission level and can be removed after this version is deployed and verified. It remains part of the session-signing secret for compatibility with already-issued Admin and Controller sessions. Leave it configured until existing sessions have expired (up to eight hours after their issue time); remove it afterward if desired.

## GitHub
This repository contains source code only. Do not commit `node_modules`, `dist`, `.wrangler`, `.dev.vars`, `.env` files, or Cloudflare secrets. The included `.gitignore` excludes these local/generated files.

## Media cleanup
Media cleanup retains media referenced by the current service and retained service history, plus unreferenced uploads newer than 30 minutes.

## Help
Authenticated controllers and administrators have a **Help** button beside Settings. It provides operating instructions and guidance appropriate to the signed-in role.
