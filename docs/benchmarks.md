# Benchmarks

[Back to README](../README.md)

`npm run check` passes type checking and 99 unit and Pi 1.6.0 SDK integration tests. Ten additional opt-in co-loading checks with five published context-management extensions passed; see [compatibility guidance](usage.md#other-context-management-extensions).

## Default-configuration image previews

2026-12-02 · Pi 1.6.0 · deterministic local mock model · stateless OpenAI-compatible HTTP/SSE. Each arm runs the same 15 requests using native Bash/read and custom preview tools with the same 11 distinct frozen Chromium-rendered PNGs. The preceding release is loaded from the v0.8.0 tag. Both plugin versions use defaults apart from disabling statistics display. All six trials retain all 11 original images and pass **71/71 required-image presence checks** in the serialized requests.

![0.8.1 comparison](../assets/benchmark-comparison.svg)

| Cache condition | Metric | No extension | 0.8.0 | 0.8.1 |
|---|---|---:|---:|---:|
| Cold | Cumulative Base64 bytes | 6,473,364 | 5,384,916 | 5,384,916 |
| Cold | Serialized request bytes | 6,616,369 | 5,569,783 | 5,569,783 |
| Cold | Image blocks | 85 | 71 | 71 |
| Simulated warm | Cumulative Base64 bytes | 6,473,364 | 6,473,364 | 6,473,364 |
| Simulated warm | Serialized request bytes | 6,616,369 | 6,658,699 | 6,658,699 |
| Simulated warm | Image blocks | 85 | 85 | 85 |

Cold-cache image Base64 is **16.81% lower** than no extension. Image Base64, block counts and serialized request bytes are identical to the preceding version for both cache conditions. The custom workspace location is not activated in this default-configuration benchmark.

## Opt-in text-result trimming

2026-12-02 · the same Pi SDK and local HTTP/SSE mock, text-only model. A separate five-request workflow reads three successive full versions in one explicitly replaceable group and an independent reference. Cache awareness is disabled; text-result trimming is enabled in both plugin versions. All arms preserve all four original text results in session history and all required current/independent evidence in serialized requests. Both plugin versions replace older versions with exact recall references.

| Metric | No extension | 0.8.0 | 0.8.1 |
|---|---:|---:|---:|
| Cumulative serialized JSON bytes | 178,081 | 147,332 | 147,332 |
| Final request JSON bytes | 66,301 | 38,538 | 38,538 |

Cumulative JSON is **17.27% lower** than no extension, identical to 0.8.0 in this opt-in cold-cache workload. The text feature is off by default; warm-cache decisions and real-model task quality may differ.

## Scope and reproduction

The fixed preview workflow is in `test/fixtures/preview-workflow.ts`. The optional text benchmark uses `TRIMMER_TEXT_BENCHMARK_PREVIOUS` (path to the extracted preceding extension entry) and `TRIMMER_TEXT_BENCHMARK_OUTPUT` with `node --test --test-name-pattern='release text benchmark' test/session-lifecycle.test.ts`. Path-management tests cover native file creation, incremental path updates, explicit confirmation, selective restoration, the configured workspace root, validation of invalid paths, and SDK override precedence. Pi 1.6.0 and 1.7.0 RPC loading checks verify independent workspace and session-history locations.

These results measure serialized bytes and local correctness, not real-model adherence, actual disk or sandbox snapshot savings, network traffic, provider caching or billing. Historical benchmark evidence is kept in its original experiment records.
