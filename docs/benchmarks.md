# Benchmarks

[Back to README](../README.md)

`npm run check` passes type checking and 97 unit and Pi 1.6.0 SDK integration tests. Ten additional opt-in co-loading checks with five published context-management extensions passed; see [compatibility guidance](usage.md#other-context-management-extensions).

## Default-configuration image previews

2026-12-02 · Pi 1.6.0 · deterministic local mock model · stateless OpenAI-compatible HTTP/SSE. Each arm runs the same 15 requests using native Bash/read and custom preview tools with the same 11 distinct frozen Chromium-rendered PNGs. The previous release is loaded from the v0.7.0 tag; each version uses its corresponding workspace layout. Both use defaults apart from disabling statistics display. All six trials retain all 11 original images and pass **71/71 required-image presence checks** in the serialized requests.

![0.8.0 comparison](../assets/benchmark-comparison.svg)

| Cache condition | Metric | No extension | 0.7.0 | 0.8.0 |
|---|---|---:|---:|---:|
| Cold | Cumulative Base64 bytes | 6,473,364 | 5,384,916 | 5,384,916 |
| Cold | Serialized request bytes | 6,616,639 | 5,545,664 | 5,570,053 |
| Cold | Image blocks | 85 | 71 | 71 |
| Simulated warm | Cumulative Base64 bytes | 6,473,364 | 6,473,364 | 6,473,364 |
| Simulated warm | Serialized request bytes | 6,616,639 | 6,634,580 | 6,658,969 |
| Simulated warm | Image blocks | 85 | 85 | 85 |

Cold-cache image Base64 is **16.81% lower** than no extension and identical to 0.7.0. Default warm-cache Base64 is unchanged. Total serialized JSON increases by 24,389 bytes relative to 0.7.0 under each cache condition, reflecting new workspace guidance and tool declarations. The new path-management features are not exercised by the fixed image replay; the added bytes are part of the measured overhead.

## Opt-in text-result trimming

2026-12-02 · the same Pi SDK and local HTTP/SSE mock, text-only model. A separate five-request workflow reads three successive full versions in one explicitly replaceable group and an independent reference. Cache awareness is disabled; text-result trimming is enabled only where supported (0.8.0). All arms preserve all four original text results in session history and all required current/independent evidence in serialized requests. The candidate replaces older versions with exact recall references.

| Metric | No extension | 0.7.0 | 0.8.0 |
|---|---:|---:|---:|
| Cumulative serialized JSON bytes | 178,171 | 181,251 | 147,422 |
| Final request JSON bytes | 66,319 | 66,935 | 38,556 |

Cumulative JSON is **18.66% lower** than 0.7.0 in this opt-in cold-cache workload. The text feature is off by default; warm-cache decisions and real-model task quality may differ.

## Scope and reproduction

The fixed preview workflow is in `test/fixtures/preview-workflow.ts`. The optional text benchmark uses `TRIMMER_TEXT_BENCHMARK_PREVIOUS` (path to the extracted 0.7.0 extension entry) and `TRIMMER_TEXT_BENCHMARK_OUTPUT` with `node --test --test-name-pattern='release text benchmark' test/session-lifecycle.test.ts`. Path-management integration tests also exercise native file creation, incremental directory-path updates, explicit confirmation, failure handling and simulated selective restoration; no original files are deleted or uploaded.

These results measure serialized bytes and local correctness, not real-model adherence, actual disk or sandbox snapshot savings, network traffic, provider caching or billing. Historical benchmark evidence is kept in its original experiment records.
