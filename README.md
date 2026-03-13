# PodMark

Bookmark specific moments in YouTube podcasts and videos. Share a link from YouTube, punch in the timestamp, optionally add a voice note (auto-transcribed), and save. All your marks are grouped by video with deep links back to the exact second.

Built as a mobile-first PWA that integrates with Android/iOS share sheets — you never leave the YouTube flow.

## How it works

1. **Share** a YouTube video from the YouTube app → PodMark opens via Web Share Target API
2. **Timestamp** — if you enable the timestamp toggle in YouTube's share sheet, the time is pre-filled automatically. Otherwise, type it on the numpad (e.g. `14:30`)
3. **Annotate** — type a note or tap the mic button to record a voice memo (transcribed server-side by Whisper)
4. **Save** — the mark is stored in Cloudflare KV
5. **Review** — all marks are listed grouped by video, each timestamp links back to `youtu.be/{id}?t={seconds}`

## Architecture

```
┌─────────────────────────────────────────────────────┐
│  Client (single index.html, zero dependencies)      │
│  PWA: manifest.json + service worker + share target │
│  MediaRecorder API for voice capture (webm/opus)    │
└────────────────────┬────────────────────────────────┘
                     │ fetch /api/*
┌────────────────────▼────────────────────────────────┐
│  Cloudflare Worker (worker.js, ~120 lines)          │
│  ├─ GET  /api/oembed?url=...  → YouTube oEmbed     │
│  ├─ GET  /api/marks           → list all marks     │
│  ├─ POST /api/marks           → create a mark      │
│  ├─ POST /api/transcribe      → Whisper STT        │
│  └─ DELETE /api/marks/:id     → delete a mark      │
│                                                     │
│  Bindings:                                          │
│    KV  → persistent storage (marks + oembed cache)  │
│    AI  → @cf/openai/whisper (speech-to-text)        │
│  Assets → static files served via env.ASSETS        │
└─────────────────────────────────────────────────────┘
```

### File structure

```
podmark/
├── worker.js           # Cloudflare Worker — API routes + asset serving
├── wrangler.toml       # Worker config (KV binding, AI binding, assets dir)
└── site/               # Static assets served by the worker
    ├── index.html      # Entire SPA — HTML + CSS + JS, zero build step
    ├── manifest.json   # PWA manifest with share_target
    ├── sw.js           # Service worker (offline shell cache)
    └── icons/
        ├── icon-192.png
        └── icon-512.png
```

## Tech stack

| Layer | Technology | Notes |
|-------|-----------|-------|
| Frontend | Vanilla HTML/CSS/JS | Single file, no framework, no build step |
| Backend | Cloudflare Worker | Serverless, ~120 LOC |
| Storage | Cloudflare KV | Key-value store, marks prefixed `mark:`, oembed cached with 7-day TTL |
| Transcription | Cloudflare Workers AI | `@cf/openai/whisper` model, receives raw webm audio bytes |
| PWA | Web App Manifest + Service Worker | Installable, share target, offline shell |
| Audio capture | MediaRecorder API | Records `audio/webm;codecs=opus`, sent as raw body to `/api/transcribe` |

## API

### `GET /api/oembed?url={youtubeUrl}`
Proxies YouTube's oEmbed endpoint to get video title and thumbnail. Caches results in KV for 7 days.

### `GET /api/marks`
Returns all marks sorted by creation date (newest first). Each mark:
```json
{
  "id": "1710000000000_dQw4w9WgXcQ_870",
  "videoId": "dQw4w9WgXcQ",
  "title": "Video Title",
  "thumbnail": "https://i.ytimg.com/vi/.../hqdefault.jpg",
  "seconds": 870,
  "note": "Transcribed or typed note",
  "createdAt": 1710000000000
}
```

### `POST /api/marks`
Creates a mark. Body: `{ videoId, title, thumbnail, seconds, note }`.

### `POST /api/transcribe`
Accepts raw audio bytes (webm/opus) as the request body. Returns `{ text: "transcribed text" }`. Uses Cloudflare Workers AI Whisper model.

### `DELETE /api/marks/:id`
Deletes a mark by ID.

## KV schema

| Key pattern | Value | TTL |
|-------------|-------|-----|
| `mark:{id}` | JSON mark object | permanent |
| `oembed:{videoId}` | YouTube oEmbed response | 7 days |

## PWA & Share Target

The `manifest.json` registers a [Web Share Target](https://developer.mozilla.org/en-US/docs/Web/Manifest/share_target) so that when you share a YouTube link from any app, PodMark appears in the share sheet. The share data is passed as query parameters (`?url=...&text=...&title=...`) and parsed client-side to extract the video ID and timestamp.

If the YouTube share includes a `?t=` parameter (enabled via the timestamp toggle in the share sheet), PodMark pre-fills the numpad automatically.

Supported YouTube URL formats:
- `youtube.com/watch?v=ID`
- `youtube.com/watch?v=ID&t=123`
- `youtu.be/ID`
- `youtu.be/ID?t=123`
- `youtube.com/embed/ID`
- `youtube.com/shorts/ID`
- `youtube.com/live/ID`

## Voice notes

Tap the microphone button to start recording. Tap again to stop. The audio is captured via the browser's `MediaRecorder` API as `audio/webm;codecs=opus`, sent to `/api/transcribe`, and the Whisper model returns the transcription which is appended to the note field. You can record multiple times — each transcription is appended. You can also type and record in the same note.

Visual states:
- **Idle** — gray mic button
- **Recording** — red pulsing border
- **Transcribing** — yellow pulsing border with hourglass icon

## Deploy your own

### Prerequisites
- [Cloudflare account](https://dash.cloudflare.com/sign-up) (free tier works)
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/install-and-update/) installed (`npm i -g wrangler`)

### Steps

1. **Create a KV namespace:**
   ```bash
   wrangler kv namespace create KV
   ```
   Copy the `id` from the output and update `wrangler.toml`.

2. **Deploy:**
   ```bash
   wrangler deploy
   ```

3. **Install the PWA:** Open the worker URL on your phone, tap "Add to Home Screen". Once installed, YouTube's share sheet will show PodMark as a share target.

### Custom domain (optional)
Add a [Worker Route](https://developers.cloudflare.com/workers/configuration/routing/routes/) or [Custom Domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) in the Cloudflare dashboard.

## Limitations

- **Single-user** — all marks share the same KV namespace, no auth. Each deployment is one person's instance.
- **KV list pagination** — `GET /api/marks` fetches all keys in one `list()` call. KV returns up to 1,000 keys per call. Fine for personal use; would need cursor pagination for thousands of marks.
- **Whisper model** — Cloudflare Workers AI free tier has usage limits. For heavy transcription use, check [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/).
- **No offline save** — marks require network to save (KV is server-side). The service worker only caches the app shell.

## License

MIT
