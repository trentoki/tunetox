# TuneTox Connections

This branch is a SoundCloud web application for iPhone Safari and desktop browsers. It is based on TuneTox D1, not a new framework or native iOS project. The original `tunetox-d1` branch is unchanged. The Connections runtime loads no decks, file importer, sampler, matching or DJ audio processing.

## Run

Requires Node 22 or newer; no npm installation or build step is needed.

```sh
cp .env.example .env
# Set your real values in the ignored .env file, or use hosting secret variables.
node --env-file=.env app/integration/soundcloud-server.mjs
```

Open `/connections/` on the server. `/` and the old `/soundcloud-connections/` entry point lead there. Without credentials, saved local connections, migration and backups work; the UI reports that SoundCloud setup is required. GitHub Pages can serve the interface and saved data, but cannot provide account authentication, search or playlist writes. Those features require this server.

For iPhone, host the Node process behind HTTPS and set `APP_ORIGIN` to that exact public origin (no path). Open it in Safari; Add to Home Screen is optional. No native signing, Xcode or new framework is required for this web build. The server binds to `0.0.0.0`; terminate TLS at your hosting provider/reverse proxy. `PORT` defaults to 3000. Run one process: sessions and playlist write locks are in memory. Restarting the process requires reconnecting SoundCloud but does not erase browser connections.

## Configuration requiring the application owner

1. Obtain an approved SoundCloud API application at https://soundcloud.com/you/apps. SoundCloud controls application eligibility and credentials.
2. Set `SOUNDCLOUD_CLIENT_ID` and `SOUNDCLOUD_CLIENT_SECRET` as server secrets. Do not put them in HTML, browser JavaScript, commits, screenshots or a public hosting configuration file.
3. Choose the HTTPS host and set `APP_ORIGIN`, for example `https://connections.example.com`. Register **exactly** `https://connections.example.com/auth/soundcloud/callback` as the SoundCloud redirect URI. Local development uses `http://localhost:3000/auth/soundcloud/callback` if allowed by your application's registration.
4. Run the server and connect your account. Verify real search, your playlists, one playlist addition, and playback in physical iPhone Safari. No real credentials were available during implementation.

## Architecture and reuse

- `connections/index.html`: declarative single-player/library shell. The root and historical SoundCloud entry point redirect here.
- `app/interface/presentation/components.js`: **unchanged original** `songRow`, `playlistRow`, `element` and `button` factories. The Connections host replaces fictional labels and DJ metadata with real track duration. No separate library design or component framework.
- `app/interface/presentation/design-mode.css`: **unchanged original** library colors, typography and row styling. `connections.css` adds the single-player frame and 44px touch targets with normal page scrolling, safe-area padding and zoom.
- `app/interface/presentation/connections-state.js`: validated, versioned library data, undirected song pairs and storage migration. Extends the original `setUserLink` validation and deduplication pattern to persistent bidirectional pairs. The original function depends on fictional `design.data` and only writes one direction, so it is not loaded.
- `app/integration/connections-app.js`: one authoritative library session; original Songs / Playlists / Links navigation, filter, selected-song and Manage patterns. Touch/keyboard checkbox linking provides a simple alternative to dragging. Search results are saved when opened, managed or linked. Managing a song does not change playback.
- `app/audio/soundcloud-player.js`: one visible official SoundCloud iframe with Widget API play, pause, seek and volume. Browsing does not rebuild the player. Track selection loads without autoplay. Required SoundCloud attribution, links, reporting UI and playback reporting remain inside the unmodified official widget. No media extraction, caching or processing. iOS may require its hardware volume buttons. Availability/preview restrictions remain controlled by SoundCloud.
- `app/integration/soundcloud-server.mjs`: same-origin OAuth 2.1/PKCE, HTTP-only opaque session cookies, server-only rotating tokens, search, paginated playlists and playlist additions. No database or dependency layer. All writes require the configured Origin and JSON; OAuth state is bound to a short-lived browser cookie. API and token requests time out. Static routes exclude server code, secret files and tests.

Official references checked during implementation: [API guide](https://developers.soundcloud.com/docs/api/guide), [OpenAPI explorer](https://developers.soundcloud.com/docs/api/explorer/open-api), [Widget API](https://developers.soundcloud.com/docs/api/html5-widget). The OpenAPI playlist update schema requires track `urn` values (the prose guide still shows older numeric `id` examples). The server emits URNs and requests playable, preview and blocked tracks to avoid removing inaccessible playlist members. Writes abort if returned membership is incomplete. Updates from this process are serialized per playlist. SoundCloud does not provide an atomic append here: simultaneous edits from other apps remain a limitation of its read/replace operation.

## Connection data

Pairs are bidirectional, deduplicated and cannot point to the same or missing song. Song IDs remain canonical SoundCloud URLs to preserve the prototype's identity scheme. Search adds API metadata for playlist operations. Legacy short/share URLs remain usable by the official widget; a different canonical search URL is not automatically assumed to be the same song.

On first use in the same origin/browser, guest data migrates from `soundcloud-connections-v1` to `tunetox-connections-v2`; the original key is never modified. Signed-in accounts use `tunetox-connections-v2:<SoundCloud user id>`, with separate storage per account. **Copy device connections to this account** explicitly merges guest data. Connections are personal browser data, not uploaded to SoundCloud or synchronized across devices. Disconnect clears the server session and UI, but keeps each local account's data for reconnection. This does not encrypt browser storage or protect it from other people using the same browser profile.

Export/import supports both prototype v1 and current v2 JSON. Import merges, validates URLs/links and preserves existing API metadata. Malformed stored data is left untouched; new changes remain exportable. To move from the old GitHub Pages origin to a new host or another device, export from the old prototype, then import on the new host. Browser storage cannot be read across origins. Clearing website data/private browsing can remove local connections; keep exports.

## Verification

```sh
node --test tests/connections-state-tests.cjs tests/soundcloud-server-tests.mjs
# With an existing Playwright installation and Chromium:
PLAYWRIGHT_MODULE=/path/to/playwright node --test tests/connections-browser-tests.cjs
```

Browser tests use mocked SoundCloud API and Widget responses; they verify integration, not live account permissions or audible output. They cover prototype migration, reverse navigation, unlink persistence after reload, account separation, explicit guest copying, playlist browsing/addition, search, stale-response navigation, export/import, player commands and layouts at 320×568, 390×844, 844×390 and 1280×800. The screenshot is a test double, not proof of live playback. State/server tests cover URL validation, backup merging, OAuth state/replay, token secrecy/refresh, CSRF, ownership, pagination, preservation of blocked/missing tracks, errors and static-file boundaries.

Verification on this Cloud machine: all 13 Connections tests passed, and the three existing D1 core test groups passed (including 1,888 allocation checks). A separate live, unmocked Chromium check loaded the official widget for the public Forss/Flickermood track, received READY with a 3:33 duration, observed playback progress, and paused successfully. This verifies the live widget integration, not audible quality or physical-device behavior.

Physical iPhone Safari, live SoundCloud consent/playlist writes, review of attribution/reporting as rendered by SoundCloud and listening verification remain required after configuration. No production deployment or native iOS package is claimed.

## Public phone trial

A public static trial is hosted with Sites at https://tunetox-connections.boiledjay8.chatgpt.site. It uses the same interface/player/state code, with a static unconfigured session response. Paste a SoundCloud song link or choose **Try sample song** for real official-widget playback; use Manage to connect saved songs. This trial requires no ChatGPT login. Account search/playlists remain disabled until the backend and existing SoundCloud application credentials are connected. Public page access does not publish personal connection data; it stays in each browser.

## Hosted SoundCloud backend

The public Site now runs `app/integration/soundcloud-worker.mjs`, a Web API counterpart of the Node server, with the same existing library and player assets embedded in the Worker build. `drizzle/0000_soundcloud_sessions.sql` and `0001_soundcloud_locks.sql` provision the persistent hosted session and playlist-lock tables. `SESSION_KEY` is a server-only Site secret set through the native environment configuration tool; `APP_ORIGIN` is the exact public origin. Do not rotate SESSION_KEY without understanding that existing encrypted sessions become unreadable and require reconnecting.

Open `/setup` on the public Site to enter the **existing registered app's** Client ID and Client Secret. This is a per-browser connection setting, not a new app registration or a public global configuration endpoint. The server verifies it with SoundCloud, encrypts the app settings and tokens with AES-GCM in D1, and sends only a random, Secure, HttpOnly session cookie to the browser. The database stores a hash of that opaque cookie. Setup requests require the exact same Origin; secrets never enter URLs, browser storage, source or logs. No ChatGPT login is required. The page sends the values directly to the backend, not to the assistant.

The flow proceeds to SoundCloud's normal OAuth/PKCE consent screen and returns to `/auth/soundcloud/callback`. Pending state is bound to the browser's server session, expires after ten minutes and is atomically consumed. Token refresh and playlist updates use database leases across Worker instances. Sessions expire after 30 days; browser cookie clearing requires setup again. Disconnect removes the user's SoundCloud access from the session while retaining the existing app settings for reconnection. Personal song connections remain in the existing per-account browser storage and exports.

Five additional SQLite-backed Worker tests verify encrypted storage, setting validation and browser isolation, cross-instance OAuth and replay prevention, account search/playlist writes preserving blocked tracks, and refresh-token serialization. All 18 regression tests pass. Live owner consent and account playlist access still require the owner to submit their existing app settings and sign in; test credentials are never used in production.
