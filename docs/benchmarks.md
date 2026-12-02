# Benchmarks

[Back to README](../README.md)

`npm run check` passes type checking and 86 unit and Pi 1.6.0 SDK integration tests, including native-only zero-path-configuration grouping, session isolation, prompt override compatibility, image recall, request budgets, and artifact authorization.

### Default-configuration preview comparison (0.7.0)

2026-12-02 · Pi 1.6.0 · stateless OpenAI-compatible HTTP/SSE with a deterministic local mock model. Each arm runs the same 15-request Bash/read and custom preview workflow using 11 distinct frozen Chromium-rendered PNGs. Neither plugin version has user-configured preview paths or tool lists; both use default cache economics and the new request image targets remain off. The new version creates its workspace automatically and recognizes the custom tool's explicit disposable groups. All six trials retain all 11 original session images and pass **71/71 required-image presence checks** in actual serialized requests.

![Default-configuration preview benchmark: no extension, 0.6.0, and 0.7.0](../assets/benchmark-comparison.svg)

| Cache condition | Metric | No extension | 0.6.0 | 0.7.0 |
|---|---|---:|---:|---:|
| Cold | Cumulative Base64 bytes | 6,473,364 | 6,473,364 | 5,384,916 |
| Cold | Serialized request bytes | 6,615,307 | 6,623,617 | 5,544,616 |
| Cold | Image blocks | 85 | 85 | 71 |
| Simulated warm | Cumulative Base64 bytes | 6,473,364 | 6,473,364 | 6,473,364 |
| Simulated warm | Serialized request bytes | 6,615,307 | 6,623,617 | 6,633,532 |
| Simulated warm | Image blocks | 85 | 85 | 85 |

Cold-cache Base64 is **16.81% lower** than the preceding version at default configuration; this does not establish a benefit over manually configured 0.6.0. In the simulated warm-cache workflow the default policy defers the newly eligible replacements, so Base64 is unchanged and workspace guidance adds JSON overhead. The optional request budget is verified separately: in an eight-request SDK workflow with simulated warm cache, enabling the image-count target reduced Base64 from 230,040 to 172,256 bytes while preserving the tested attachments and recall. The target is not a hard limit on protected evidence. Artifact tests verify that no files are physically modified or deleted, and unauthorized tool metadata cannot register file intents. These results are serialized-request and local correctness measurements, not real-model adherence, visual accuracy, actual network traffic, provider cache behavior, billing, or sandbox storage reclamation.
