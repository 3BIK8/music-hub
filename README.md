# Music Hub

A personal music library with a React client and a Node/Express API backed by MongoDB. Audio imports are queued in MongoDB and processed by a separate worker, which uploads audio to Cloudinary. The local storage adapter is not connected to import or playback yet.

## Requirements

- Node.js 20 and npm.
- Python 3 available as `python` on `PATH`. The existing `youtube-dl-exec` dependency checks for Python during `npm ci`.
- A MongoDB instance for API data.
- For YouTube audio extraction, the `yt-dlp` executable must be available to the worker on `PATH`, or configured with `YTDLP_PATH`.
- API credentials for YouTube, Cloudinary, and Spotify features, as needed.

## Setup

From the repository root, install both package trees:

```text
npm ci
npm --prefix client ci
```

Create local environment files from the examples. In PowerShell:

```powershell
Copy-Item server/.env.example server/.env
Copy-Item client/.env.example client/.env
```

In Git Bash or Linux:

```sh
cp server/.env.example server/.env
cp client/.env.example client/.env
```

Replace placeholder values with local credentials. `.env` files are ignored by Git. The server loads `server/.env` relative to `server/server.js`, so its configuration works regardless of the current directory.

## Reset the songs collection

After pulling this change, drop the test database's `songs` collection with `db.songs.drop()` and restart the server. MongoDB cannot change the options of existing unique indexes in place. Dropping the collection deletes all its songs.

## Environment variables

| Variable | File | Purpose |
| --- | --- | --- |
| `MONGO_URI` | `server/.env` | MongoDB connection string. |
| `PORT` | `server/.env` | Express listening port. |
| `YOUTUBE_API_KEY` | `server/.env` | YouTube Data API metadata lookup. |
| `CLOUDINARY_CLOUD_NAME` | `server/.env` | Cloudinary account name for current audio uploads. |
| `CLOUDINARY_API_KEY` | `server/.env` | Cloudinary API key. |
| `CLOUDINARY_API_SECRET` | `server/.env` | Cloudinary API secret. |
| `SPOTIFY_CLIENT_ID` | `server/.env` | Spotify API client ID. |
| `SPOTIFY_CLIENT_SECRET` | `server/.env` | Spotify API client secret. |
| `YTDLP_PATH` | `server/.env` | Worker executable path; defaults to `yt-dlp`. |
| `WORKER_LEASE_MS` | `server/.env` | Job lease duration; defaults to 300000 ms (5 minutes). |
| `WORKER_CONCURRENCY` | `server/.env` | Worker concurrency, clamped to 1–2; defaults to 1. |
| `DOWNLOAD_TIMEOUT_MS` | `server/.env` | Maximum yt-dlp runtime per job; defaults to 600000 ms (10 minutes). |
| `WORKER_TMP_DIR` | `server/.env` | Worker temporary directory; defaults to `music-hub-worker` under the OS temp directory. |
| `AUDIO_DIR` | `server/.env` | Local storage adapter directory; relative paths are resolved from the server directory. The adapter is not wired into routes yet. |
| `CLIENT_ORIGIN` | `server/.env` | Reserved for a future CORS origin setting; currently unused. |
| `API_TOKEN` | `server/.env` | Reserved for future API authentication; currently unused. |
| `REACT_APP_API_URL` | `client/.env` | API base URL. Defaults to `http://localhost:5000/api` in development; set this for other environments. |
| `NODE_ENV` | managed by Create React App | Create React App sets this to `development`, `production`, or `test`; do not set it manually. |

## Run the apps

Start MongoDB and configure `server/.env`. In the first terminal, start the API from the repository root:

```text
npm start
```

For automatic server restarts during development:

```text
npm run dev
```

The server can also be started from `server/` with `node server.js`.

In a second terminal, start the worker:

```text
npm run worker
```

Use `npm run worker:dev` only while editing worker code. The worker connects directly to MongoDB, claims queued jobs, and logs its yt-dlp version at startup.

In a third terminal, start the client:

```text
npm --prefix client start
```

The client development server runs on port 3000 by default. The API runs on the port configured by `PORT`.

## Audio job statuses and failures

The song's `audio.status` reports worker progress:

| Status | Meaning |
| --- | --- |
| `queued` | Waiting for the worker or scheduled for retry. |
| `downloading` | yt-dlp is running; `audio.progress` is the download percentage (0–99). |
| `uploading` | Download finished and Cloudinary upload is in progress; progress is 100. |
| `ready` | Audio is playable and `audio.url` is set. |
| `error` | No more automatic attempts will be made; inspect `audio.error` and `audio.errorCode`. |
| `processing` | Legacy status retained for older song documents. |

Jobs retry retryable failures with exponential backoff from 30 seconds up to 15 minutes. Rate limits wait at least 5 minutes. The worker records these failure codes:

| Code | Meaning and action |
| --- | --- |
| `YTDLP_NOT_FOUND` | yt-dlp could not start. Install it and put it on `PATH`, or set `YTDLP_PATH`. |
| `TIMEOUT` | The download exceeded `DOWNLOAD_TIMEOUT_MS`; the job can retry. |
| `UNAVAILABLE` | The video is unavailable or removed; not retried automatically. |
| `AGE_RESTRICTED` | The video requires age confirmation; not retried automatically. |
| `RATE_LIMITED` | The source rate-limited the request; retried after at least 5 minutes. |
| `BOT_CHECK` | yt-dlp encountered a bot check; update yt-dlp and retry. |
| `EXTRACTION_FAILED` | Extraction failed, including HTTP 403 or signature/runtime issues. Run `yt-dlp -U`; if needed, install a JavaScript runtime such as Deno (`winget install DenoLand.Deno`). |
| `NETWORK` | A transient network failure occurred; the job can retry. |
| `UNKNOWN` | An unclassified failure occurred; the job can retry up to its attempt limit. |
| `LEASE_EXPIRED` | A worker lease expired too many times; the job was marked failed. |
| `INVALID_VIDEO_ID` | The stored YouTube video ID is invalid; correct the source before retrying. |

To update a standalone yt-dlp installation, run `yt-dlp -U` in a terminal, then restart the worker. Package-managed installations should be updated with their package manager. On startup, the worker logs the detected version and warns when its dated version is more than 90 days old; it does not update yt-dlp automatically.

## Checks and builds

Run from the repository root:

```text
npm run check
npm test
npm run build
```

`npm run check` runs `node --check` on every JavaScript file under `server/`. `npm test` runs the server tests with Node's built-in test runner. The production build delegates to Create React App in `client/`.

To run the client test runner non-interactively (the repository currently has no client test files):

```text
npm --prefix client test -- --watchAll=false --passWithNoTests
```

## Folder layout

```text
client/                 React application, public assets, and client tests
server/                 Express entry point, routes, models, services, and server tests
scripts/                Root project checks
.github/workflows/      Continuous integration
shared/                 Shared code
temp-audio/             Local audio workspace
```
