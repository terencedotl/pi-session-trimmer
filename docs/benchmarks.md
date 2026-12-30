# Benchmarks

[Back to README](../README.md)

Version 1.2.3 passed TypeScript checking and all 118 tests on Pi 1.5.2, 1.6.0, and 1.12.0. The suite covers image recall, preview rotation, request budgets, HTTP diagnostics, text trimming, and sandbox path management.

## Image recall in Codemode

The Pi SDK regression test enables Codemode with `mode: "only"` and uses a local OpenAI-compatible HTTP/SSE mock. An initial task supplies a PNG. A second task requests the original by its image reference. The test checks the actual request body for the direct `recall_context_image` declaration while Codemode hides the native `read` declaration. The image appears once in the initial request, zero times in the follow-up before recall, and once in the request after recall. The mock selects the tool. The test verifies image delivery through Pi.

## Default image preview workflow

On 2026-12-30, each configuration ran 15 requests on macOS arm64 with Pi 1.10.0, Node.js 24.23.0, and a deterministic local OpenAI-compatible HTTP/SSE mock. The workflow used native Bash and read tools, a custom tool that declares preview groups, and the 11 PNGs in `test/fixtures/preview-images/`. The previous release came from `v1.2.2` (`f907537`). Both extension versions used ordinary mode and default settings with summary cards enabled. Each of the six trials retained all 11 originals in session history and passed **71/71 required-image checks** in serialized requests.

![1.2.3 benchmark comparing no extension, 1.2.2 and 1.2.3](../assets/benchmark-comparison.svg)

| Cache condition | Metric | No extension | 1.2.2 | 1.2.3 |
|---|---|---:|---:|---:|
| Cold | Cumulative Base64 bytes | 306,544 | 255,944 | 255,944 |
| Cold | Serialized request JSON bytes | 448,305 | 426,622 | 426,622 |
| Cold | Image blocks | 85 | 71 | 71 |
| Simulated warm | Cumulative Base64 bytes | 306,544 | 306,544 | 306,544 |
| Simulated warm | Serialized request JSON bytes | 448,305 | 477,690 | 477,690 |
| Simulated warm | Image blocks | 85 | 85 | 85 |

The two versions produced identical totals. Cold-cache image Base64 was **16.51% lower** than with no extension. With a simulated warm cache, the policy kept all 85 image blocks and the extension added 29,385 serialized JSON bytes relative to no extension.

In a separate cold run with `measureRequestBytes: true`, 1.2.3 measured all 15 payloads and matched the server's 426,622 cumulative JSON bytes. With `trimPreviewImages: false` and `cacheAware: false`, the final request contained 11 images without a target and 10 with `maxRequestImages: 10` and `imageOffloadCountQuantum: 1`. Each run passed all required-image checks.

## Opt-in text-result trimming

The same environment ran five requests per configuration with a text-only model. The native read tool returned three successive full-text versions in one replaceable group and an independent reference. Both extension versions used `trimTextResults: true` and `cacheAware: false`. Each trial retained all four originals in session history and passed the required text checks. Both versions replaced superseded text with recall references.

| Metric | No extension | 1.2.2 | 1.2.3 |
|---|---:|---:|---:|
| Cumulative serialized JSON bytes | 178,121 | 140,862 | 140,862 |
| Final request JSON bytes | 66,271 | 37,206 | 37,206 |

Cumulative JSON was **20.92% lower** than with no extension and matched 1.2.2. Text trimming defaults to off.

## Reproduction and scope

Use a disposable checkout of `v1.2.3` and run `npm ci --ignore-scripts` for the pinned Pi 1.6.0 SDK. To reproduce the chart, install the measured Pi 1.10.0 packages in that checkout before running the tests.

```sh
npm install --no-save --ignore-scripts @earendil-works/pi-coding-agent@1.10.0 @earendil-works/pi-agent-core@1.10.0 @earendil-works/pi-ai@1.10.0 @earendil-works/pi-tui@1.10.0
node --test --test-name-pattern='image recall stays directly' test/session-lifecycle.test.ts
```

Extract `src/` and `package.json` from `v1.2.2` into a temporary directory with access to the same `node_modules`.

- Import `previewFixtures` and `runPreviewWorkflow` from `test/fixtures/preview-workflow.ts`. For each of the two releases, use the default export of `src/index.ts` as `extension`. Use `undefined` for the no-extension baseline. Run `runPreviewWorkflow(extension, { display: "summary" }, await previewFixtures(), cache, false, false, Boolean(extension))` with `cache` set to `"cold"` and `"warm"`.
- Set `TRIMMER_TEXT_BENCHMARK_PREVIOUS` to the extracted release's `src/index.ts` and run `node --test --test-name-pattern='release text benchmark' test/session-lifecycle.test.ts`. Set `TRIMMER_TEXT_BENCHMARK_OUTPUT` to write results to JSON.

Serialized JSON sizes include environment-dependent paths. These measurements cover request content and evidence retention. Provider caching, network traffic, billing, and live model performance are outside the scope of this mock. See the [1.2.2 benchmark record](https://github.com/terencedotl/pi-session-trimmer/blob/v1.2.2/docs/benchmarks.md) for the preceding release and the [1.1.0 benchmark record](https://github.com/terencedotl/pi-session-trimmer/blob/v1.1.0/docs/benchmarks.md) for the earlier file-placement and larger-image experiments.
