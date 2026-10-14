# Fitsaver Workout Import Backend

Railway-ready TypeScript backend that converts a social workout video URL into an editable workout routine.

## Processing flow

1. The iOS app sends `POST /imports` with a social URL and stable device ID.
2. Fastify creates a Postgres import record and enqueues a BullMQ job in Redis.
3. The worker asks Social Download All In One for metadata and a temporary media URL.
4. Caption text is parsed first for exercise names, but every import still downloads its video to a unique temporary directory. Confirmed durations over 90 seconds are rejected; unknown lengths continue, including when file probing fails. A known provider duration is retained if file probing cannot determine the length.
5. If captions are insufficient, FFmpeg extracts audio and Groq transcribes it; text-only Gemini runs only when local text parsing still cannot form a draft.
6. If text analysis cannot form a routine, FFmpeg samples frames every three seconds across the full video for Gemini's visual routine extraction.
7. Every successful new import uses time-labelled frames to suggest the first identifiable video milestone for each exercise; uncertain milestones remain unset.
8. The app polls `GET /imports/:id`, lets the user edit the draft, then calls `POST /imports/:id/accept`.
9. The worker deletes temporary video, audio, and frames after processing. Once a routine is saved, its owner can request a fresh temporary download through `GET /routines/:id/video` for later phone-side offline storage.

## Stack

- Node.js 22, TypeScript, Fastify, Zod, Pino
- PostgreSQL with Prisma 6
- Redis with BullMQ
- FFmpeg, FFprobe, and Sharp
- Social Download All In One RapidAPI
- Groq Whisper Large V3 Turbo
- Gemini 3.6 Flash selected-frame analysis
- Sentry when `SENTRY_DSN` is configured

## Local setup

Requirements: Node.js 22, PostgreSQL, Redis, FFmpeg, and FFprobe.

```powershell
cd D:\Fitsaver\Backend
npm install
Copy-Item .env.example .env
npm run prisma:generate
npm run prisma:migrate
npm run dev
```

Start the worker in a second terminal:

```powershell
cd D:\Fitsaver\Backend
npm run dev:worker
```

Run static checks and focused tests:

```powershell
npm run check
```

This machine may block npm lifecycle child processes with `spawn EPERM`. The project itself was verified by invoking the same tools directly. A normal local terminal and Railway Docker build do not require that workaround.

## API routes

- `GET /health` - liveness check; intentionally does not require Postgres or Redis.
- `POST /imports` - body: `{ "sourceUrl": "https://...", "clientRequestId": "uuid" }`; send the stable installation ID in `X-Device-Id`.
- `GET /imports/:id` - current job stage, draft, and accepted routine.
- `POST /imports/:id/accept` - edited routine draft from the app.
- `GET /routines` - routines belonging to the `X-Device-Id` owner.
- `GET /routines/:id` - routine and ordered exercises.
- `PATCH /routines/:id/exercises/:exerciseId/marker` - set or clear one exercise's video milestone.
- `GET /routines/:id/video` - owner-checked video delivery for a saved routine; no permanent server copy.
- `POST /workout-logs` - record a completed workout.

`POST /imports` returns `importId` and `status`. A stable, random `X-Device-Id` of at least 16 characters is required. V1 device identity is a usage key, not strong user authentication; add Sign in with Apple or App Attest before exposing expensive imports at large scale. That later change does not affect the media worker.

New import responses include nullable `videoDurationSeconds`; review drafts and routine exercises include nullable `markerSeconds`. Routine responses also include `videoDurationSeconds`. Update one marker with `{ "markerSeconds": 12 }` or `{ "markerSeconds": null }`. `GET /routines/:id/video` returns video bytes only for a saved routine owned by the caller with a source URL, including when duration is unknown; it does not spend another import slot. Source lengths are compared only when both are known. Markers use sampled frame timestamps and are clamped only when duration is known.

## Railway deployment

Create four resources in one Railway project:

- Postgres
- Redis
- API service from this backend directory
- Worker service from the same backend directory

For both code services, set the root directory to `/Backend` if the Git repository root is `D:\Fitsaver`. Point Railway's config file setting to `/Backend/railway.json`. The Dockerfile installs FFmpeg and builds the same image for both services.

Configure these service-specific settings in Railway:

- API start command: `npm run start`
- API health check: `/health`
- Worker start command: `npm run worker`
- Worker health check: disabled

The shared `railway.json` runs `npm run prisma:deploy` as a pre-deploy command. It deliberately does not define a shared start command because API and worker use different entrypoints.

Set shared variables for both API and worker:

```text
DATABASE_URL=${{Postgres.DATABASE_URL}}
REDIS_URL=${{Redis.REDIS_URL}}
RAPIDAPI_KEY=...
APIFY_TOKEN=...
APIFY_SLIDESHOW_ACTOR=RcVgGhXSPD44RCkEb
GROQ_API_KEY=...
GEMINI_API_KEY=...
GEMINI_MODEL=gemini-3.7-flash
GEMINI_FALLBACK_MODEL=gemini-3.5-flash-lite
NODE_ENV=production
```

`APIFY_TOKEN` is required for TikTok `/photo/` slideshow imports and short links that RapidAPI cannot identify as videos. `APIFY_SLIDESHOW_ACTOR` is fixed to the selected `coder2077/tiktok-downloader` actor. Keep the token in private Railway variables for API and worker. `MAX_SLIDE_BYTES` defaults to 15 MiB per image and `MAX_SLIDESHOW_BYTES` to 100 MiB total. The actor returns an ordered `items` array without an independent total-photo field; the importer rejects empty, oversized, invalid, or duplicate entries, but cannot detect a missing final slide from metadata alone.

`MAX_MEDIA_TRANSFER_BYTES` can override the 512 MiB video transfer guard. No bucket, volume, or object store is used; Railway's ephemeral filesystem holds media only during processing or delivery. The frontend saves the complete slideshow or video on the phone before claiming offline access. A later re-download requires the public post and provider to remain available.

## Current guardrails

- 10 imports per device/user per UTC day by default
- 100 imports per device/user per UTC calendar month by default
- 512 MiB operational transfer guard by default (`MAX_MEDIA_TRANSFER_BYTES`), separate from the import-count quotas; the older `MAX_VIDEO_BYTES` setting no longer applies
- 90-second maximum confirmed video duration; unknown lengths do not block imports or delivery
- full-video frame sampling every three seconds (up to about 30 frames at the 90-second limit)
- three BullMQ attempts with exponential backoff
- three RapidAPI attempts when the provider returns a transient `Not found data` response
- downloader media selection prefers 720p, then 480p, then 360p
- API rate limit of 120 requests per minute per client
- transactional routine acceptance and usage counting
- temp cleanup in a `finally` block
- no full-video Gemini upload
- time-labelled frames are analyzed for milestones even when captions or transcripts produce the routine draft

## Verification boundary

Prisma generation/validation, TypeScript compilation, the production build, focused local tests, and a compiled-server HTTP health smoke test have passed in prior local verification. Live Postgres/Redis job processing and real RapidAPI, Groq, Gemini, Docker, and Railway deployment require your service credentials and infrastructure, so they are intentionally not claimed as tested yet.
"# Fitsaver-backend" 
