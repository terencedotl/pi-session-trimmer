# pi-image-context-trimmer

English | [简体中文](README_zh.md)

Reduce repeated Base64 image uploads in Pi without discarding active visual evidence. Historical images become recoverable references when trimming is worthwhile.

## Installation

Package version: `0.6.0`.

```sh
pi install npm:pi-image-context-trimmer
```

Try the latest source without changing global settings:

```sh
git clone https://github.com/yoonshilee/pi-image-context-trimmer.git
cd pi-image-context-trimmer
npm ci --ignore-scripts
pi -e ./src/index.ts
```

Requires Pi with `context_with_system` (tested with 1.6.0). Supports vision-capable stateless `openai-completions`, `openai-responses`, and `anthropic-messages` APIs. SDK hosts explicitly using `openai-codex-responses` over SSE can load `pi => imageContext(pi, { codexTransport: "sse" })` through `extensionFactories`. Native incremental/WebSocket transports and sessions without the recall tool are bypassed. Core-only hosts must integrate the context transformation and image lookup from `src/image-context.ts` themselves.

## What it does

- **Preserve evidence:** keep distinct active-task images by default; deduplicate exact copies and replace eligible completed-task images with SHA-256 references. `recall_context_image` can restore the original from the current session branch.
- **Optional preview retention:** group disposable previews by exact native `read` file slots or configured tool outputs. Only a newer batch in the same group can make an earlier processed preview eligible for trimming; separate groups, user attachments, independent images, and explicit recalls remain visible.
- **Protect cache:** compare ordered content-block prefixes and estimated cache-rebuild costs with future read savings. Trim economical historical suffixes rather than rewriting every image at once, including when projected pricing tiers differ. Inspired by [SoL-Pi](https://github.com/NVlabs/SoL-Pi/blob/097fad0105181dd93003eb4948a0d649a550bfe2/src/sol-pi/extensions/online-context-compact/economics.ts).
- **Bound traffic:** enforce per-request and cumulative deferred-Base64 budgets; context-window pressure overrides deferral.
- **Optional artifact manifest:** register managed image and non-image files, then publish a per-session JSON manifest with `archive`, `delete`, or `upload` intents after each settled run. Any integrating program can read it; the extension never performs file disposition. See the [artifact manifest integration reference](docs/artifact-manifest.md).
- **Coordinate compaction:** defer automatic threshold compaction when the trimmed context safely fits, without intercepting manual compaction or overflow recovery.

No external image storage, persistent history edits, or extra summarization requests are introduced. Single-image resizing remains Pi's responsibility (`inputLimits.images.resize`).

## Configuration & statistics

Defaults in `~/.pi/agent/image-context-trimmer.json` (or the configured Pi agent directory):

```json
{
  "enabled": true,
  "display": "summary",
  "cacheAware": true,
  "cacheHorizonRequests": 4,
  "maxDeferredBase64Bytes": 1048576,
  "maxCumulativeDeferredBase64Bytes": 4194304,
  "compactionGuard": true,
  "replaceableImageTools": [],
  "replaceableReadPaths": [],
  "artifactManifest": false
}
```

`cacheAware: false` or a zero byte budget gives bandwidth-first trimming. The assumed horizon is not a forecast. The cumulative budget resets after eligible history is fully trimmed or the cache/session context changes; the statistics remain cumulative. SDK hosts may override `configPath`.

For native tools, set `replaceableReadPaths` to exact disposable preview file slots, for example `["previews/desktop.png", "previews/mobile.png"]`. Paths are absolute or relative to the session working directory; each path is a separate group. Use Bash to generate the preview and Pi’s native `read` to view it. Trimmer adds guidance for enabled, configured slots, but never creates, moves, overwrites, or deletes preview files. Use these slots only for replaceable iterations of the same view; keep references, before/after comparisons, independent pages and deliverables elsewhere. The original session image remains recallable even if the physical preview file changes. Unknown paths, failed reads, nested reads, and unsupported path aliases (such as `~`, `@` and file URLs) are not grouped. This integration is verified with Pi's local read implementation.

For direct-image tools, set `replaceableImageTools` to exact names, such as `["capture_preview"]`. Each selected tool has one default preview group. A tool may also return `details: { imageContextTrimmerPreviewGroup: "desktop" }` with its image result; use a stable, nonempty group string to keep independent views separate. Groups are scoped to the tool, not shared with native-read path groups. Generic `read` is never eligible through the tool-name list; migrate broad `read` entries to explicit file slots. Leave both lists empty to preserve distinct active images. Pending, failed, and parallel batches are protected, and existing cache and bandwidth decisions still apply.

Enable `artifactManifest` with dedicated absolute root and manifest directory paths, and explicitly register the managed files through a shared Pi event bus or allowlisted tool result metadata. See the [integration reference](docs/artifact-manifest.md) for the versioned JSON contract, registration examples, session isolation, readiness checks and consumer responsibilities. Context trimming is not permission to remove a file.

| Command | Effect |
|---|---|
| `/trimmer status` | Show cumulative statistics since load. |
| `/trimmer on` / `off` | Enable/disable trimming. |
| `/trimmer display summary` / `display off` | Enable/disable automatic task cards. |

Expand the native conversation card with `Ctrl+O` to inspect omitted bytes, image recalls, reported token usage/cache-read ratio, estimated break-even, deferred bytes, and compactions. Cards never enter the model context. Commands apply to the loaded session; they do not edit the config file.

## Validation

`npm run check` passes type checking and 68 unit and Pi SDK integration tests, including a native-only run without a third-party screenshot tool.

### Latest grouped-preview comparison (0.6.0)

2026-12-01 · Pi 1.6.0 · stateless OpenAI-compatible HTTP/SSE, deterministic local mock model. Each arm runs the same 15-request native Bash copy/read and custom grouped-image workflow using 11 distinct frozen Chromium-rendered PNGs. The preceding release leaves the multipurpose image tool unconfigured to preserve independent evidence; 0.6.0 uses two native-read slots and explicit tool groups. Both use default cache economics. All six trials retain all 11 original session images and pass **71/71 required-image presence checks** in actual serialized requests; cold and simulated warm cache are separate conditions.

![Grouped preview benchmark: no extension, 0.5.0, and 0.6.0](assets/benchmark-comparison.svg)

| Cache condition | Metric | No extension | 0.5.0 | 0.6.0 |
|---|---|---:|---:|---:|
| Cold | Cumulative Base64 bytes | 6,473,364 | 6,473,364 | 5,384,916 |
| Cold | Serialized request bytes | 6,598,084 | 6,606,394 | 5,525,143 |
| Cold | Image blocks | 85 | 85 | 71 |
| Simulated warm | Cumulative Base64 bytes | 6,473,364 | 6,473,364 | 6,473,364 |
| Simulated warm | Serialized request bytes | 6,598,084 | 6,606,394 | 6,614,059 |
| Simulated warm | Image blocks | 85 | 85 | 85 |

Cold-cache Base64 traffic is **16.81% lower** than the preceding release, with required images preserved. In the simulated warm-cache run, the default cache policy defers all newly eligible replacements; Base64 is unchanged and the prompt guidance adds a small JSON overhead. These are serialized request measurements, not network captures, real-model visual accuracy, provider cache behavior, or billing. Physical files are not removed by the extension.

### Artifact manifest and dedicated preview compatibility

A second fixed workflow uses the same staged frontend edits, five reference images, and nine browser-rendered tool images in all three arms. Each trial completes 19 requests, passes 23/23 browser checks and retains 14 physical files totaling 764,180 bytes. Both plugin versions enable the dedicated preview tool; 0.6.0 also enables explicit artifact registration. Request volume is unchanged from 0.5.0.

| Cache condition | Metric | No extension | 0.5.0 | 0.6.0 |
|---|---:|---:|---:|---:|
| Cold | Cumulative Base64 bytes | 12,404,496 | 9,744,424 | 9,744,424 |
| Cold | Serialized request bytes | 12,642,091 | 9,991,777 | 9,991,777 |
| Cold | Image blocks | 176 | 144 | 144 |
| Simulated warm | Cumulative Base64 bytes | 12,404,496 | 11,632,948 | 11,632,948 |
| Simulated warm | Serialized request bytes | 12,642,091 | 11,880,853 | 11,880,853 |
| Simulated warm | Image blocks | 176 | 167 | 167 |

The manifest reports the following intents for 0.6.0; the other two arms do not produce a manifest.

| File intent / storage | Cold | Simulated warm |
|---|---:|---:|
| `archive` | 6 files / 332,384 B | 9 files / 513,806 B |
| `delete` | 3 files / 181,422 B | 0 files / 0 B |
| `upload` | 5 files / 250,374 B | 5 files / 250,374 B |
| Manifest file | 5,048 B | 5,039 B |
| Registration metadata | 8,571 B | 8,571 B |

All files remain byte-identical. Actual local bytes reclaimed: **zero**. The manifest identifies candidates and requests; an integrating program must validate and perform any file actions. These are local deterministic checks, not actual provider billing, visual-model accuracy, sandbox snapshot savings, or upload performance.

## Contributing

See the [contribution guide](CONTRIBUTING.md) for local development, testing, and submitting pull requests.

[MIT](LICENSE).
