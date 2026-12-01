# pi-image-context-trimmer

English | [简体中文](README_zh.md)

Reduce repeated Base64 image uploads in Pi without discarding active visual evidence. Historical images become recoverable references when trimming is worthwhile.

## Installation

Package version: `0.5.1`.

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
- **Optional preview retention:** explicitly select tools that produce replaceable intermediate previews. After a successful model response and a newer image batch from the same tool, earlier previews become eligible references. User attachments, the latest batch, independent tools, and explicit recalls remain visible during the task.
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
  "artifactManifest": false
}
```

`cacheAware: false` or a zero byte budget gives bandwidth-first trimming. The assumed horizon is not a forecast. The cumulative budget resets after eligible history is fully trimmed or the cache/session context changes; the statistics remain cumulative. SDK hosts may override `configPath`.

Set `replaceableImageTools` to the exact names of tools whose successive visual outputs are replaceable previews, for example `["preview"]` if your host has a tool with that name. Leave the list empty for the original active-image retention behavior. Do not select tools that read independent documents, pages, or images needed simultaneously for comparison. Neither timestamps nor matching tool names prove semantic redundancy; reviewing an earlier preview may require a recall. Pending, failed, and parallel tool batches are protected, and existing cache and bandwidth decisions still apply.

Enable `artifactManifest` with dedicated absolute root and manifest directory paths, and explicitly register the managed files through a shared Pi event bus or allowlisted tool result metadata. See the [integration reference](docs/artifact-manifest.md) for the versioned JSON contract, registration examples, session isolation, readiness checks and consumer responsibilities. Context trimming is not permission to remove a file.

| Command | Effect |
|---|---|
| `/trimmer status` | Show cumulative statistics since load. |
| `/trimmer on` / `off` | Enable/disable trimming. |
| `/trimmer display summary` / `display off` | Enable/disable automatic task cards. |

Expand the native conversation card with `Ctrl+O` to inspect omitted bytes, image recalls, reported token usage/cache-read ratio, estimated break-even, deferred bytes, and compactions. Cards never enter the model context. Commands apply to the loaded session; they do not edit the config file.

## Validation

`npm run check` passes type checking and 64 unit and Pi SDK integration tests.

### Latest development-workflow comparison (0.5.1)

2026-12-01 · Pi 1.6.0, stateless OpenAI-compatible HTTP/SSE, deterministic local mock model. Each arm executes the same staged frontend edits and checks with the same five reference images and nine browser-rendered tool images. All six trials (three arms, cold and simulated warm cache) complete 19 model requests and 23/23 browser checks. Both plugin versions enable only the replaceable preview tool; 0.5.1 also registers every managed image file with the manifest enabled. The warm condition models prefix-cache usage, not actual provider billing or a model's visual understanding.

![Latest development-workflow benchmark: no extension, 0.5.0, and 0.5.1; identical request behavior and measured artifact intents](assets/benchmark-comparison.svg)

| Cache condition | Metric | No extension | 0.5.0 | 0.5.1 |
|---|---|---:|---:|---:|
| Cold | Cumulative Base64 bytes | 12,404,496 | 9,744,424 | 9,744,424 |
| Cold | Serialized request bytes | 12,642,091 | 9,991,777 | 9,991,777 |
| Cold | Image blocks | 176 | 144 | 144 |
| Cold | Pi session JSONL bytes | 1,050,617 | 1,051,308 | 1,059,879 |
| Simulated warm | Cumulative Base64 bytes | 12,404,496 | 11,632,948 | 11,632,948 |
| Simulated warm | Serialized request bytes | 12,642,091 | 11,880,853 | 11,880,853 |
| Simulated warm | Image blocks | 176 | 167 | 167 |
| Simulated warm | Pi session JSONL bytes | 1,050,920 | 1,051,535 | 1,060,106 |

0.5.1 matches 0.5.0 on every measured request-volume metric: cumulative Base64 is **21.44%** lower than no extension in the cold condition and **6.22%** lower in the simulated warm condition. The new version adds file disposition metadata, not a new image trimming policy.

### Managed local files

All arms retain the same 14 physical files totaling 764,180 bytes. Only 0.5.1 produces the following measured manifest intents:

| File intent / storage | Cold | Simulated warm |
|---|---:|---:|
| `archive` (retain) | 6 files / 332,384 B | 9 files / 513,806 B |
| `delete` (candidate for reclamation) | 3 files / 181,422 B | 0 files / 0 B |
| `upload` (requested export) | 5 files / 250,374 B | 5 files / 250,374 B |
| Manifest file | 5,048 B | 5,039 B |
| Append-only registration and confirmation metadata | 8,571 B | 8,571 B |

All registered files remained byte-identical. The cold-cache run identifies 181,422 bytes of explicitly disposable previews; simulated cache deferral retains those previews. Upload intent is separate from deletion permission. **Actual local bytes reclaimed: zero.** No extension or 0.5.0 manifest exists in the baseline arms. A separate consumer must verify and act; sandbox snapshot size and external upload performance have not been measured.

Base64 and JSON are serialized request measurements, not network captures. The fixed workflow does not measure real-model accuracy, actual provider cache behavior, cost or latency. Image recall still uses the original session image blocks.

## Contributing

See the [contribution guide](CONTRIBUTING.md) for local development, testing, and submitting pull requests.

[MIT](LICENSE).
