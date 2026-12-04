# Benchmarks

[Back to README](../README.md)

`npm run check` passes type checking and all 105 unit and Pi 1.6.0 SDK integration tests on macOS and in Docker (Linux arm64, Node.js 24.23.0). Docker uses a mounted writable temporary filesystem for test workspaces. An additional offline Pi RPC startup check on a fresh mounted `/workspace` verifies direct mode creates `previews/` and `artifacts.json` exactly at the configured base while Pi session history remains outside it. The tests cover default nesting, direct workspace placement, session restoration, fork isolation, conflicting manifest ownership, configuration validation, SDK precedence, and preview replacement.

## Default-configuration image previews

2026-12-04 · Docker Linux arm64 · Pi 1.6.0 · Node.js 24.23.0 · deterministic local mock model · stateless OpenAI-compatible HTTP/SSE. Each arm runs the same 15 requests using native Bash/read and custom preview tools with the same 11 distinct frozen Chromium-rendered PNGs used in the preceding release comparison. The preceding release is loaded from the v1.0.1 tag (commit `c7f46f6`). Both plugin versions use defaults apart from disabling statistics display. All six trials retain all 11 original images and pass **71/71 required-image presence checks** in serialized requests.

![1.0.2 comparison](../assets/benchmark-comparison.svg)

| Cache condition | Metric | No extension | 1.0.1 | 1.0.2 |
|---|---|---:|---:|---:|
| Cold | Cumulative Base64 bytes | 6,473,364 | 5,384,916 | 5,384,916 |
| Cold | Serialized request bytes | 6,608,603 | 5,567,222 | 5,567,222 |
| Cold | Image blocks | 85 | 71 | 71 |
| Simulated warm | Cumulative Base64 bytes | 6,473,364 | 6,473,364 | 6,473,364 |
| Simulated warm | Serialized request bytes | 6,608,603 | 6,656,138 | 6,656,138 |
| Simulated warm | Image blocks | 85 | 85 | 85 |

Cold-cache image Base64 is **16.81% lower** than no extension. Image Base64, serialized JSON bytes and block counts match 1.0.1 in both cache conditions. The custom workspace layout is opt-in and is not activated in this default-configuration benchmark.

## Opt-in text-result trimming

2026-12-04 · same Docker environment, Pi SDK and local HTTP/SSE mock, text-only model. A separate five-request workflow reads three successive full versions in one explicitly replaceable group and an independent reference. Cache awareness is disabled; text-result trimming is enabled in both plugin versions. All arms preserve all four originals in session history and all required current/independent evidence in serialized requests. Both plugin versions replace older versions with exact recall references.

| Metric | No extension | 1.0.1 | 1.0.2 |
|---|---:|---:|---:|
| Cumulative serialized JSON bytes | 176,581 | 145,372 | 145,372 |
| Final request JSON bytes | 65,909 | 38,054 | 38,054 |

Cumulative JSON is **17.67% lower** than no extension, identical to 1.0.1 in this opt-in cold-cache workload. The text feature is off by default; warm-cache decisions and real-model task quality may differ.

## Scope and reproduction

The fixed preview workflow is in `test/fixtures/preview-workflow.ts`. The optional text benchmark uses `TRIMMER_TEXT_BENCHMARK_PREVIOUS` (path to the extracted preceding extension entry) and `TRIMMER_TEXT_BENCHMARK_OUTPUT` with `node --test --test-name-pattern='release text benchmark' test/session-lifecycle.test.ts`. Path-management tests use local fixtures and mock HTTP/SSE requests. The direct-layout RPC check performs no model calls. See [workspace configuration](usage.md#session-workspace).

The reported byte counts are measured within the matched Docker runs, not compared across host environments: absolute serialized JSON sizes include environment-dependent path lengths. These results do not measure real-model adherence, actual sandbox snapshot or network savings, provider caching, billing, or Windows-specific short-name behavior. Historical benchmark evidence is retained.
