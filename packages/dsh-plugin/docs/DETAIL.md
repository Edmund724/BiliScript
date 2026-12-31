# BiliScript Video Bridge

DeepSeek Harness (DSH) native plugin for the local [BiliScript](https://github.com/Edmund724/BiliScript) browser extension. Reads Bilibili and YouTube metadata, subtitles, top comments, and keyframes without an external CLI or MCP bridge.

## Capabilities

- **11 native tools** (9 read-only + 1 on-demand ASR + 1 controlled opener):
  - `biliscript_status`: Inspect bridge, extension link, and sanitized `asr` diagnostics.
  - `biliscript_tabs`: List open Bilibili and YouTube video tabs across connected browsers.
  - `biliscript_parts`: List video parts, collections, and series.
  - `biliscript_search_parts`: Search subtitles by `keyword`; returns quotes, playback links, and coverage without starting transcription.
  - `biliscript_collections`: Read-only access to Watch Later, created/subscribed folders, and UGC seasons (`favlist`/watchlater URLs, `source: "all"`, sorting, pagination up to 50, invalid-item filter; no credentials stored).
  - `biliscript_fetch`: Fetch metadata, tags, pages, chapters, subtitles (auto-windowed above 24 KiB), ranked top comments (`<untrusted_community_context>`), and `provenance` in one call.
  - `biliscript_subtitles`: Read full or `[from, to]` subtitles (up to 48 KiB, `nextFrom` cursor) with `provenance`.
  - `biliscript_transcribe`: Run the extension's ASR model on demand (ignores auto-ASR toggle; Bilibili background fetch and open YouTube tabs; reuses cache unless `force: true`), returning `provenance.subtitleSource: "offscreen_asr"`.
  - `biliscript_comments`: Fetch UP-pinned and ranked top comments with tri-state `commentsStatus`, untrusted-context isolation, and `provenance`.
  - `biliscript_frame`: Capture frames by `times`/`time`, `spanSeconds` (1–8s), and `detail` (`"low"`/`"high"`), returning image attachments and resolution/`< 720p` warning `provenance`.
  - `biliscript_open`: Open or focus allowlisted Bilibili (BV/av, `bangumi:ep|ss<id>`, `cheese:ep|ss<id>`, `/medialist/play/*`) or YouTube pages (rejects bare `ep`/`ss`; supports `page`, `time`, `active`; reuses matching tabs with in-page seek).
- **`/biliscript` slash skill**: Registered at `runtime` priority (user- and model-invocable), overriding legacy `~/.agents/skills/biliscript`.
- **Adaptive loopback bridge**: Listens on `127.0.0.1:18492`; switches to client mode automatically if an external daemon holds the port.

## Setup

1. Install BiliScript (Chrome/Edge 120+ or desktop Firefox 153+) on the same host.
2. In DSH **Plugins → Add plugin**, enter `github:Edmund724/BiliScript#path:/packages/dsh-plugin` (or install that directory locally if `#path:` is unsupported).
3. Run `/biliscript` or call `biliscript_status` to get a 4-digit pairing code (valid 2 minutes, invalidated after 3 wrong tries).
4. In the extension, open **Settings → External Connections**, click **Connect**, and enter the code. Subsequent connections auto-authenticate.

## ASR Transcription

- Add and enable an ASR provider inside the extension under **Settings → Subtitle Recognition** (not DSH credentials or AI Model Providers), then click **Test** (grants host permission) and **Save**.
- `biliscript_fetch` and `biliscript_subtitles` only read existing subtitles or cached transcriptions. Call `biliscript_transcribe` only after the user agrees to possible charges. Check `asr` in `biliscript_status` for diagnostics.

## Configuration

Override in `cordis.patch.yml`:

```yaml
- id: biliscript
  name: '@edmund724/dsh-biliscript'
  config:
    port: 18492
    graceMs: 35000
    maxFrames: 6
    frameTimeoutMs: 95000
    agentTokenPath: ""
```

## Privacy & Limitations

- All extension-to-bridge traffic stays on `127.0.0.1`; video content sent to models follows your DSH model route and privacy settings.
- Pairing uses ECDH P-256 with a one-time 4-digit code, followed by mutual HMAC-SHA256. Plaintext tokens are never returned to models.
- Bilibili BV/av, bangumi, cheese, and item-bearing `/medialist/play/*` URLs support background fetch and ASR (bare `/medialist/play/watchlater` is only for `biliscript_open`); YouTube requires an open tab.
- Disabling the plugin removes all `biliscript_*` tools and `/biliscript`, and releases the listener.
