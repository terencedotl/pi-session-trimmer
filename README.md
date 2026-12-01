# pi-image-context-trimmer

English | [简体中文](README_zh.md)

Reduce repeated Base64 image uploads in Pi without discarding active visual evidence. Historical images become recoverable references when trimming is worthwhile.

## Installation

Current release: `0.5.0`.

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
  "replaceableImageTools": []
}
```

`cacheAware: false` or a zero byte budget gives bandwidth-first trimming. The assumed horizon is not a forecast. The cumulative budget resets after eligible history is fully trimmed or the cache/session context changes; the statistics remain cumulative. SDK hosts may override `configPath`.

Set `replaceableImageTools` to the exact names of tools whose successive visual outputs are replaceable previews, for example `["preview"]` if your host has a tool with that name. Leave the list empty for the original active-image retention behavior. Do not select tools that read independent documents, pages, or images needed simultaneously for comparison. Neither timestamps nor matching tool names prove semantic redundancy; reviewing an earlier preview may require a recall. Pending, failed, and parallel tool batches are protected, and existing cache and bandwidth decisions still apply.

| Command | Effect |
|---|---|
| `/image-context-trimmer status` | Show cumulative statistics since load. |
| `/image-context-trimmer on` / `off` | Enable/disable trimming. |
| `/image-context-trimmer display summary` / `display off` | Enable/disable automatic task cards. |

Expand the native conversation card with `Ctrl+O` to inspect omitted bytes, image recalls, reported token usage/cache-read ratio, estimated break-even, deferred bytes, and compactions. Cards never enter the model context. Commands apply to the loaded session; they do not edit the config file.

## Validation

`npm run check` passes type checking and 61 unit and Pi SDK integration tests.

### Latest development-workflow comparison (0.5.0)

2026-11-30 · GPT-6.2 Sol over SSE, Pi 1.6.0. Each arm completed the same frontend development task from the same starting files and five visual references: read and edit actual code, capture browser previews, run checks, and verify the final implementation. Each arm ran once in its own session with native compaction and retries disabled. The 0.5.0 arm explicitly enabled `replaceableImageTools: ["capture_preview"]` with the default cache economics; an empty list leaves the new preview policy inactive.

![Latest development-workflow benchmarks: no extension, 0.4.0, and 0.5.0; real-model observations and fixed local SDK comparisons](assets/benchmark-comparison.svg)

| Metric | No extension | 0.4.0 | 0.5.0 |
|---|---:|---:|---:|
| Cumulative Base64 bytes | 2,224,164 | 4,073,604 | 2,056,472 |
| Serialized request bytes | 2,277,996 | 4,216,861 | 2,109,906 |
| Initial attachments: Base64 bytes | 1,443,872 | 2,165,808 | 1,443,872 |
| Tool images: Base64 bytes | 780,292 | 1,907,796 | 612,600 |
| Image blocks | 31 | 57 | 28 |
| Tool screenshots | 7 | 9 | 6 |
| Tool calls | 10 | 14 | 9 |
| Model requests | 4 | 6 | 4 |
| Recalls | 0 | 0 | 0 |
| Reported total tokens | 38,294 | 75,389 | 36,504 |
| Uncached input tokens | 14,786 | 18,992 | 14,161 |
| Cache-read tokens | 20,608 | 51,328 | 19,712 |
| Output tokens | 2,900 | 5,069 | 2,631 |
| Estimated catalog cost | $0.060633 | $0.093807 | $0.056603 |
| Observed elapsed time | 75.7 s | 136.3 s | 71.7 s |
| Acceptance checks passed | 23/23 | 23/23 | 23/23 |

0.5.0 had the lowest observed cumulative Base64 volume (7.54% below no extension and 49.52% below 0.4.0). **These are end-to-end observations, not an isolated trimming effect:** the model chose different development paths, 0.4.0 performed an additional revision, and 0.5.0 retained all eleven images in its final request. All three implementations passed 23/23 functional and visual checks. The catalog estimate uses the model's rates ($2 input, $0.10 cache-read, $10 output per million tokens); it is not a bill.

### Fixed 19-request development workflow (local SDK)

To isolate the policy from the model's tool choices, each arm executed the same staged file edits and checks, and used the same frozen images captured from the actual browser-rendered states. Each trial issued 19 requests and passed 23/23 browser checks. The 0.5.0 arm configured only the replaceable preview tool, not the independent evidence tool. Responses came from a deterministic local mock model; the warm condition uses simulated prefix-cache usage, not observed provider cache behavior.

| Cache condition | Metric | No extension | 0.4.0 | 0.5.0 |
|---|---|---:|---:|---:|
| Cold | Cumulative Base64 bytes | 12,404,496 | 11,632,948 | 9,744,424 |
| Cold | Serialized request bytes | 12,642,091 | 11,880,264 | 9,991,777 |
| Cold | Image blocks | 176 | 167 | 144 |
| Simulated warm | Cumulative Base64 bytes | 12,404,496 | 11,632,948 | 11,632,948 |
| Simulated warm | Serialized request bytes | 12,642,091 | 11,880,264 | 11,880,853 |
| Simulated warm | Image blocks | 176 | 167 | 167 |

In the cold-cache fixture, 0.5.0 reduced total Base64 by **21.44% versus no extension and 16.23% versus 0.4.0**. In the simulated warm-cache fixture, the cache-aware policy retained the additional preview images, so 0.5.0 matched 0.4.0 (6.22% below no extension). All arms had the same task result; the fixed replay does not measure model visual comprehension or billed cost.

JSON and Base64 are serialized request measurements, not network captures. Results depend on workload, model decisions, recall requirements, and cache conditions; they are not universal cost, accuracy, or latency guarantees. Original images remain in the session.

[MIT](LICENSE).
