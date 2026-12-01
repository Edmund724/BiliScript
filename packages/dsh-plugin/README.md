# @edmund724/dsh-biliscript

DeepSeek Harness (DSH) native Host plugin for the [BiliScript](https://github.com/Edmund724/BiliScript) browser extension. Read Bilibili and YouTube video metadata, chapters, subtitles, top comments, and keyframes directly inside DSH without installing an external CLI or MCP bridge.

## Capabilities

- **7 native tools (6 read-only + 1 on-demand ASR transcription)**:
  - `biliscript_status`: Inspect local bridge and browser extension status.
  - `biliscript_tabs`: List open Bilibili and YouTube video tabs across connected browsers.
  - `biliscript_fetch`: Fetch video metadata (including Bilibili real upload tags), pages, chapters, subtitles (auto-windowed above 24 KiB), ranked top comments (UP-pinned + high-signal prioritized and isolated in `<untrusted_community_context>`), and top-level `provenance` in one round-trip.
  - `biliscript_subtitles`: Read subtitles for a video or specific `[from, to]` time range (up to 48 KiB per call with `nextFrom` cursor) along with `provenance`.
  - `biliscript_transcribe`: Run the extension's configured ASR model on demand (bypasses the auto-ASR toggle; supports Bilibili background fetch and open YouTube tabs; reuses local ASR cache unless `force: true`) and returns subtitles with `provenance.subtitleSource: "offscreen_asr"`.
  - `biliscript_comments`: Fetch UP-pinned and ranked top comments with tri-state `commentsStatus`, `<untrusted_community_context>` isolation, and `provenance`.
  - `biliscript_frame`: Capture current playback frame or specific timestamps (`times` / `time`, optional `spanSeconds` 1–8, optional `detail`: `"low"` / `"high"`) and return native DSH image attachments with frame `provenance` (`detail`, `sourceResolution`, `outputResolution`, and `qualityWarning: "source_below_720p"` when `"high"` is requested on a sub-720p source).
- **`/biliscript` slash skill**: Registered at `runtime` priority (`userInvocable: true`, `modelInvocable: true`), overriding any legacy `~/.agents/skills/biliscript` CLI skill to prevent duplicate entries.
- **Adaptive loopback bridge**: Listens in-process on `127.0.0.1:18492` while active (compatible with external BiliScript CLI/MCP clients), and automatically falls back to client mode when an external BiliScript Daemon already holds the port.

## Setup

1. Install the BiliScript browser extension (Chrome/Edge 120+ or Firefox 153+) on the same host machine.
2. In DSH (**Plugins → Add plugin**), install from GitHub using `github:Edmund724/BiliScript#path:/packages/dsh-plugin` (or download the `packages/dsh-plugin` directory and install it locally).
3. In the browser extension, open **Settings → Local Agent**, enable the connection, and pair the 64-character hex handshake token using either direction:
   - Copy the auto-generated token from `~/.biliscript/agent-token` into the extension's **Handshake Token** field, **or**
   - Copy the token from the extension and store it in DSH credentials as `BILISCRIPT_AGENT_TOKEN` (or credential record `biliscript:agent-token`).
4. Click **Connect** in the extension, then run `/biliscript` or paste a Bilibili/YouTube video URL in DSH.

## ASR Transcription Setup (Videos Without Subtitles)

- **Where to configure**: Enter your ASR API key inside the **browser extension under Settings → Speech Recognition (ASR)** — not in DSH credentials and not under the extension's AI Chat/Model Providers tab.
- **Activate & authorize**: Select the ASR provider as active (e.g., SiliconFlow), fill in the API key, then click **Test** and **Save** so the browser grants host permission for the ASR endpoint.
- **On-demand & diagnostics**: Even with auto-ASR disabled in the extension, DSH can invoke `biliscript_transcribe` on demand. If transcription still fails, call `biliscript_status` to inspect the sanitized `asr` diagnostics (`configured`, `hasApiKey`, `hostPermissionGranted`, `autoFallback`, `issue`).

## Configuration

Optional settings in `cordis.patch.yml`:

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

- All extension-to-bridge traffic stays on loopback `127.0.0.1`; video content analyzed by the agent follows your DSH model route and privacy settings.
- Plaintext handshake tokens are never returned to model tool outputs.
- Bilibili supports background fetching and ASR transcription (when enabled in the extension); YouTube videos must be open in a browser tab.
- Disabling the plugin removes all `biliscript_*` tools and the `/biliscript` skill, and releases the in-process loopback listener.
