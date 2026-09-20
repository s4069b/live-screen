# Live Screen

Live Screen is a web-based presentation controller and congregation-facing display built for **Cloudflare Workers**, **Durable Objects**, and **Cloudflare R2**. It is intended to serve up lyrics to internet connected mobile devices. Original target was for outdoor carols without a physical screen - for song words, images and even (soundless) video. 

Build a service in OpenLP (or using the OpenLP service planner), import the service - and "project" to mobiles. The operator (or operators) can advance slides, blank screen etc. 

There is also the option to have a landing screen with a link-tree (eg. carols details, Christmas day services, contact details etc) from which the user can select the live screen. 



It provides:

- A live congregation-facing screen (for display on hand-held devices, connected to the internet).
- Administrator and operator control modes.
- Service import/export.
- Theme and landing-page configuration.
- Slide, lyrics and verse-order control.
- Image/video media support.
- Audience blank/show control.
- Image slideshow operation.
- Persistent live-room state using a Durable Object.
- Media storage using Cloudflare R2.

## Requirements

- A current supported **Node.js** release.
- An existing Cloudflare account.
- A Cloudflare Workers project.
- Wrangler CLI (installed locally as a project dependency).
- A Cloudflare R2 bucket for presentation media.

This project currently targets the current Cloudflare Workers runtime. The Wrangler compatibility date is kept current with the project.

## Getting started

Clone the repository and install dependencies:

```bash
git clone <your-repository-url>
cd live-screen
npm install
```

Start the local development server:

```bash
npm run dev
```

Build the production assets:

```bash
npm run build
```

Preview the production build locally:

```bash
npm run preview
```

## Cloudflare setup

The supplied `wrangler.toml` defines:

- Worker name: `live-screen`
- Durable Object: `LIVE_ROOMS`
- Durable Object class: `LiveRoom`
- R2 binding: `MEDIA`
- R2 bucket: `live-screen-media`
- Static assets directory: `dist`

### 1. Create the R2 bucket

If it does not already exist:

```bash
npx wrangler r2 bucket create live-screen-media
```

If you use a different bucket name, update `wrangler.toml` before deploying.

### 2. Set the administrator PIN

Set the administrator PIN as a Cloudflare secret:

```bash
npx wrangler secret put LIVE_SCREEN_ADMIN_PIN
```

### 3. Set the operator PIN

Set the operator PIN separately:

```bash
npx wrangler secret put LIVE_SCREEN_OPERATOR_PIN
```

The PINs are never stored in the repository.

### 4. Deploy

```bash
npm run deploy
```

The first deployment creates the Durable Object storage using the migration in `wrangler.toml`.

## Authentication

Live Screen has three access levels:

### Administrator

Administrators can manage the complete system, including:

- Presentation settings.
- Themes and site configuration.
- Blank-screen configuration.
- Media uploads and cleanup.
- Service import/export.
- Service history.

### Operator

Operators can control an existing service, including:

- Slide navigation.
- Lyrics and verse-order changes.
- Bible split settings.
- Image slideshow operation.
- Presentation state.

Operators cannot replace or import a service or change administrator settings.

### Viewer

The congregation-facing viewer does not require authentication.

Authentication uses short-lived signed session tokens after PIN verification. The PIN itself is not used as the API or WebSocket credential.

## Media storage

Presentation media is stored in Cloudflare R2.

Media cleanup protects:

- Media referenced by the current service.
- Media referenced by retained service history.
- Newly uploaded, otherwise-unreferenced media for a short grace period.

SVG uploads are rejected. Image and video uploads are subject to server-side size limits.

## Development notes

The project deliberately keeps the frontend lightweight and uses plain JavaScript and CSS rather than a frontend framework.

The main application files are:

```text
src/
├── main.js       # browser application
├── styles.css    # application styling
└── worker.js     # Cloudflare Worker and Durable Object
```

`index.html` is the Vite entry point.

## Configuration

Do not put Cloudflare secrets, PINs, account credentials, or generated Wrangler state into Git.

The repository ignores local Wrangler state and build output. Cloudflare secrets should always be supplied through Wrangler or the Cloudflare dashboard.

## Updating dependencies

Dependencies are intentionally kept current. To refresh them:

```bash
npm update
npm install
npm run build
```

For a major dependency upgrade, test locally before deploying.

## Security

For production deployments:

- Use HTTPS/WSS.
- Keep administrator and operator PINs private.
- Do not commit `.dev.vars`, credentials or Cloudflare account information.
- Review Cloudflare Worker and R2 access settings before exposing the service publicly.
- Keep Wrangler and project dependencies updated.

## License

MIT
