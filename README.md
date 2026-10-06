# Fitsaver Workout Import Backend

Railway-ready TypeScript backend that converts a social workout video URL into an editable workout routine.

## Processing flow

1. The iOS app sends `POST /imports` with a social URL and stable device ID.
2. Fastify creates a Postgres import record and enqueues a BullMQ job in Redis.
3. The worker asks Social Download All In One for metadata and a temporary media URL.
4. Caption text is parsed first. If it contains a usable routine, processing stops here and frames/Gemini are skipped.
5. Otherwise the video is streamed to a unique operating-system temp directory with byte and duration limits.
6. FFmpeg extracts audio when an audio stream exists. Groq Whisper transcribes it only when a key is configured.
7. If the local parser cannot form a draft from caption plus transcript, Gemini receives the title, caption, and transcript as text-only context.
8. If text-only Gemini can form a routine, processing stops there and frames are skipped.
9. If text-only Gemini says the text has no workout content, FFmpeg samples a frame every three seconds across the full video and Sharp compresses the frames.
10. Gemini receives those frames plus text context and returns structured workout JSON.
11. The app polls `GET /imports/:id`, lets the user edit the draft, then calls `POST /imports/:id/accept`.
12. The worker deletes video, audio, and frames after both success and failure. Raw media is never stored in Postgres.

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
- `POST /imports` - body: `{ "sourceUrl": "https://...", "deviceId": "stable-ios-install-id" }`.
- `GET /imports/:id` - current job stage, draft, and accepted routine.
- `POST /imports/:id/accept` - edited routine draft from the app.
- `GET /routines?userId=:userId` - routines belonging to a user.
- `GET /routines/:id` - routine and ordered exercises.
- `POST /workout-logs` - record a completed workout.

`POST /imports` returns both `importId` and `userId`. A stable, random `deviceId` of at least 16 characters is required. V1 device identity is a usage key, not strong user authentication; add Sign in with Apple or App Attest before exposing expensive imports at large scale. That later change does not affect the media worker.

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
GROQ_API_KEY=...
GEMINI_API_KEY=...
NODE_ENV=production
```

Optional controls are documented in `.env.example`. No bucket, volume, or object store is needed for V1; Railway's ephemeral filesystem is used only while one job is processing.

## Current guardrails

- 10 imports per device/user per UTC day by default
- 100 imports per device/user per UTC calendar month by default
- 100 MB maximum downloaded video
- 90-second maximum video duration
- full-video frame sampling every three seconds (up to about 30 frames at the 90-second limit)
- three BullMQ attempts with exponential backoff
- three RapidAPI attempts when the provider returns a transient `Not found data` response
- downloader media selection prefers 720p, then 480p, then 360p
- API rate limit of 120 requests per minute per client
- transactional routine acceptance and usage counting
- temp cleanup in a `finally` block
- no full-video Gemini upload
- frame extraction is skipped whenever caption/transcript parsing or text-only Gemini produces a good routine draft

## Verification boundary

Prisma generation/validation, TypeScript compilation, the production build, focused local tests, and a compiled-server HTTP health smoke test have passed in prior local verification. Live Postgres/Redis job processing and real RapidAPI, Groq, Gemini, Docker, and Railway deployment require your service credentials and infrastructure, so they are intentionally not claimed as tested yet.
"# Fitsaver-backend" 
