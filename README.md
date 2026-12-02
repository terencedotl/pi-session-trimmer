# pi-session-trimmer

English | [简体中文](README_zh.md)

Trim redundant Pi context while preserving evidence and session artifact retention intents.

## Installation

```sh
pi install npm:pi-session-trimmer
```

Version `0.8.0` · Pi 1.6.0+ · Node.js 22.19.0+. [Compatibility](docs/usage.md#compatibility).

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

![0.8.0 benchmark: no extension, 0.7.0 and 0.8.0](assets/benchmark-comparison.svg)

Local Pi 1.6.0 mock workflows (2026-12-02): **16.81% less cold-cache image Base64** than no extension, unchanged from 0.7.0; simulated warm-cache Base64 is unchanged. Opt-in text trimming reduces cumulative JSON bytes by **18.66%** versus 0.7.0. All required evidence checks passed. [Benchmark details](docs/benchmarks.md).

## Contributing

[Contribution guide](CONTRIBUTING.md) · [MIT License](LICENSE)
