# Benchmarks

[Back to README](../README.md)

`npm run check` passes type checking and all 106 unit and Pi 1.6.0 SDK integration tests on macOS. Ten additional sandbox co-loading checks with five published context-management extensions passed. Offline CLI RPC startup checks on Pi 1.6.0 and 1.7.0 verified both layouts, dotted session IDs, and independent history paths. The tests cover ordinary intermediate placement and final output guidance, sandbox root-relative path intents, metadata protection, session restoration, fork isolation, conflicting manifest ownership, configuration validation, SDK precedence, and preview replacement.

## Default-configuration image previews

2026-12-04 · macOS · Pi 1.6.0 · Node.js 24.19.0 · deterministic local mock model · stateless OpenAI-compatible HTTP/SSE. Each arm runs the same 15 requests using native Bash/read and custom preview tools with the same 11 distinct frozen Chromium-rendered PNGs used in the preceding release comparison. The preceding GitHub release is loaded from the v1.0.2 tag (commit `cc632d1`). Both plugin versions use defaults apart from disabling statistics display. All six trials retain all 11 original images and pass **71/71 required-image presence checks** in serialized requests.

![1.1.0 comparison](../assets/benchmark-comparison.svg)

| Cache condition | Metric | No extension | 1.0.2 | 1.1.0 |
|---|---|---:|---:|---:|
| Cold | Cumulative Base64 bytes | 6,473,364 | 5,384,916 | 5,384,916 |
| Cold | Serialized request bytes | 6,614,450 | 5,576,368 | 5,554,919 |
| Cold | Image blocks | 85 | 71 | 71 |
| Simulated warm | Cumulative Base64 bytes | 6,473,364 | 6,473,364 | 6,473,364 |
| Simulated warm | Serialized request bytes | 6,614,450 | 6,665,284 | 6,643,835 |
| Simulated warm | Image blocks | 85 | 85 | 85 |

Cold-cache image Base64 is **16.81% lower** than no extension. Image Base64 and block counts match 1.0.2 under both cache conditions. Serialized JSON decreases by 21,449 bytes in both conditions, reflecting the ordinary-mode prompt and tool changes and shorter paths. Sandbox mode is not activated in this default-configuration benchmark.

## Opt-in text-result trimming

2026-12-04 · same macOS environment, Pi SDK and local HTTP/SSE mock, text-only model. A separate five-request workflow reads three successive full versions in one explicitly replaceable group and an independent reference. Cache awareness is disabled; text-result trimming is enabled in both plugin versions. All arms preserve all four originals in session history and all required current/independent evidence in serialized requests. Both plugin versions replace older versions with exact recall references.

| Metric | No extension | 1.0.2 | 1.1.0 |
|---|---:|---:|---:|
| Cumulative serialized JSON bytes | 177,891 | 147,332 | 140,632 |
| Final request JSON bytes | 66,225 | 38,538 | 37,160 |

Cumulative JSON is **20.94% lower** than no extension and **4.55% lower** than 1.0.2 in this opt-in cold-cache workflow. The ordinary mode no longer includes the sandbox path tool or its instructions. Text trimming is off by default; warm-cache decisions and real-model task quality may differ.

## Real-model file placement

2026-12-04 · Pi 1.7.0 SDK · DeepSeek Flash via the configured OpenAI-compatible API · three independent synthetic projects with a pre-existing documentation directory. The same user task requested a temporary calculation script and draft, followed by a final Markdown report. No output or intermediate directory was specified in the task.

| Mode | Observed intermediate location | Final report | Requests |
| --- | --- | --- | ---: |
| No extension | Project tmp/ | Project docs/quality-report.md | 9 |
| Ordinary | Agent session-trimmer/<session-id>/ | Project docs/quality-report.md | 6 |
| Sandbox | Project .trimmer/ | Project docs/quality-report.md | 8 |

All 23 provider requests returned HTTP 200; each final report correctly reported three items and ten points. The sandbox run confirmed the script and report for persistence and the report for upload; ordinary mode exposed no path-management tool. Existing input files were unchanged. This is one real-model observation per mode, not a general estimate of model behavior, request savings, or billing.

## Scope and reproduction

The fixed preview workflow is in `test/fixtures/preview-workflow.ts`. The optional text benchmark uses `TRIMMER_TEXT_BENCHMARK_PREVIOUS` (path to the extracted preceding extension entry) and `TRIMMER_TEXT_BENCHMARK_OUTPUT` with `node --test --test-name-pattern='release text benchmark' test/session-lifecycle.test.ts`. Path-management tests use local fixtures and mock HTTP/SSE requests. See [workspace configuration](usage.md#session-workspace).

The reported byte counts are measured within the matched macOS runs, not compared across host environments: absolute serialized JSON sizes include environment-dependent path lengths. The controlled mock comparisons do not measure real-model adherence, actual sandbox snapshot or network savings, provider caching, billing, or Windows-specific short-name behavior. Historical benchmark evidence is retained.
