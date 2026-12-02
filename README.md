# pi-image-context-trimmer

English | [简体中文](README_zh.md)

Trim redundant Pi context while preserving evidence and session artifact retention intents.

## Installation

```sh
pi install npm:pi-image-context-trimmer
```

Released npm: `0.7.0` · Pi 1.6.0+ · Node.js 22.19.0+. Session path and text-result features below are development features. [Compatibility](docs/usage.md#compatibility).

## Features

- Remove redundant image context and recall originals on demand.
- Automatically group replaceable previews in a session workspace.
- Balance image trimming against cache costs and optional compaction deferral.
- Bound request image traffic while protecting evidence; optionally trim replaceable text results.
- Maintain persistence and upload path lists without moving, deleting, or uploading files.

## Usage

Works without additional configuration. Run `/trimmer status` to view statistics or `/trimmer on` / `/trimmer off` to toggle trimming.

[Usage, configuration and upgrades](docs/usage.md) · [Artifact integration](docs/artifact-manifest.md)

## Benchmark

![Default-configuration preview benchmark: no extension, 0.6.0, and 0.7.0](assets/benchmark-comparison.svg)

Released v0.7.0: local Pi 1.6.0 mock workflow (2026-12-02): **16.81% less cold-cache Base64** than default v0.6.0, with **71/71** required-image checks passed per trial. Simulated warm-cache Base64 was unchanged. These are serialized-request measurements, not billing or real-model results. [Benchmark details](docs/benchmarks.md).

## Contributing

[Contribution guide](CONTRIBUTING.md) · [MIT License](LICENSE)
