# pi-image-context-trimmer

English | [简体中文](README_zh.md)

Reduce repeated image uploads in Pi while keeping visual evidence recoverable.

## Installation

```sh
pi install npm:pi-image-context-trimmer
```

Version `0.7.0` · Pi 1.6.0+ · Node.js 22.19.0+. Supports vision-capable stateless model APIs. [Compatibility](docs/usage.md#compatibility).

## Features

- Remove redundant image context and recall originals on demand.
- Automatically group replaceable previews in session-specific workspaces.
- Balance image trimming against prompt-cache costs and avoid unnecessary automatic compaction.
- Set optional request image-count and Base64-size targets while preserving protected evidence.
- Export an optional artifact manifest without deleting or uploading files.

## Usage

Works without additional configuration. Run `/trimmer status` to view statistics or `/trimmer on` / `/trimmer off` to toggle trimming.

[Usage, configuration and upgrades](docs/usage.md) · [Artifact integration](docs/artifact-manifest.md)

## Benchmark

![Default-configuration preview benchmark: no extension, 0.6.0, and 0.7.0](assets/benchmark-comparison.svg)

Local Pi 1.6.0 mock workflow (2026-12-02): **16.81% less cold-cache Base64** than default v0.6.0, with **71/71** required-image checks passed per trial. Simulated warm-cache Base64 was unchanged. These are serialized-request measurements, not billing or real-model results. [Benchmark details](docs/benchmarks.md).

## Contributing

[Contribution guide](CONTRIBUTING.md) · [MIT License](LICENSE)
