# Benchmarks

[Back to README](../README.md)

The 1.2.0 release passed TypeScript checking and 117 tests on macOS arm64. The tests include Pi SDK request payloads, image recall, preview rotation, request budgets, diagnostics, text trimming, and sandbox path management.

## Default image preview workflow

On 2026-12-08, each arm ran the same 15 requests through Pi 1.6.0 on Node.js 24.23.0 with a deterministic local OpenAI-compatible HTTP/SSE mock. The workflow used native Bash and read tools, a custom tool that declares preview groups, and the 11 PNGs in `test/fixtures/preview-images/`. The previous release was loaded from the `v1.1.0` tag (`00d7c7b`). Both extension versions used ordinary mode and default settings with summary cards enabled. All six trials retained all 11 originals in session history and passed **71/71 required-image presence checks** in serialized requests.

![1.2.0 benchmark comparing no extension, 1.1.0 and 1.2.0](../assets/benchmark-comparison.svg)

| Cache condition | Metric | No extension | 1.1.0 | 1.2.0 |
|---|---|---:|---:|---:|
| Cold | Cumulative Base64 bytes | 306,544 | 255,944 | 255,944 |
| Cold | Serialized request JSON bytes | 446,910 | 425,227 | 425,227 |
| Cold | Image blocks | 85 | 71 | 71 |
| Simulated warm | Cumulative Base64 bytes | 306,544 | 306,544 | 306,544 |
| Simulated warm | Serialized request JSON bytes | 446,910 | 476,295 | 476,295 |
| Simulated warm | Image blocks | 85 | 85 | 85 |

Both release versions matched in each cache condition. Cold-cache image Base64 was **16.51% lower** than with no extension. In the simulated warm condition the cache policy retained more images, and the extension added 29,385 serialized JSON bytes relative to no extension.

A separate 1.2.0 cold run with `measureRequestBytes: true` measured all 15 payloads and matched the mock server's 425,227 cumulative JSON bytes. In the same workflow with `trimPreviewImages: false` and `cacheAware: false`, the final request carried 11 images with no image target and 10 with `maxRequestImages: 10` and `imageOffloadCountQuantum: 1`. Each run passed all required-image checks.

## Opt-in text-result trimming

The same environment ran five requests per arm with a text-only model. The native read tool returned three successive full-text versions in one replaceable group and an independent reference. Both extension versions used `trimTextResults: true` and `cacheAware: false`. All arms retained all four originals in session history and passed the required text checks. Both extension versions replaced superseded versions with exact recall references.

| Metric | No extension | 1.1.0 | 1.2.0 |
|---|---:|---:|---:|
| Cumulative serialized JSON bytes | 177,651 | 140,392 | 140,392 |
| Final request JSON bytes | 66,177 | 37,112 | 37,112 |

Cumulative JSON was **20.97% lower** than with no extension and matched 1.1.0. Text trimming defaults to off.

## Reproduction and scope

Run `npm ci --ignore-scripts` from the source checkout and extract the preceding release's `src/` and `package.json` into a temporary directory. Give that directory access to the same `node_modules` for a matched SDK version.

- In `test/fixtures/preview-workflow.ts`, use `previewFixtures()` and run `runPreviewWorkflow(extension, { display: "summary" }, images, cache, false, false, Boolean(extension))` for each extension entry and with `undefined` for the no-extension arm. Run both `"cold"` and `"warm"` cache modes.
- Set `TRIMMER_TEXT_BENCHMARK_PREVIOUS` to the extracted release's `src/index.ts` and run `node --test --test-name-pattern='release text benchmark' test/session-lifecycle.test.ts`. Set `TRIMMER_TEXT_BENCHMARK_OUTPUT` to write the text results to JSON.

Serialized JSON sizes include environment-dependent paths. The mock measures request payload content and required evidence retention. Provider caching, network transfer, billing, and real-model task performance are outside its scope. The earlier file-placement and larger-image experiments are available in the [1.1.0 benchmark record](https://github.com/terencedotl/pi-session-trimmer/blob/v1.1.0/docs/benchmarks.md).
