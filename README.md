# pi-session-trimmer

English | [简体中文](README_zh.md)

Trim redundant Pi context while preserving evidence and session artifact retention intents.

## Installation

```sh
pi install npm:pi-session-trimmer
```

Version `1.0.2` · Pi 1.6.0+ · Node.js 22.19.0+. [Compatibility](docs/usage.md#compatibility).

## Features

- Remove redundant image context and recall originals on demand.
- Group temporary previews and intermediate files without redirecting final outputs.
- Balance image trimming against cache costs and optional compaction deferral.
- Bound request image traffic while protecting evidence; optionally trim replaceable text results.
- Opt into sandbox persistence and upload intents without moving, deleting, or uploading files.

## Usage

Works without configuration. Final files follow the user or project location. Set `sandboxMode: true` and an absolute `workspaceBaseDir` in `session-trimmer.json` for an isolated sandbox. Use `/trimmer status` or `/trimmer on` / `/trimmer off`.

[Usage, configuration and upgrades](docs/usage.md) · [Artifact integration](docs/artifact-manifest.md)

## Benchmark

![1.0.2 benchmark: no extension, 1.0.1 and 1.0.2](assets/benchmark-comparison.svg)

Docker Pi 1.6.0 mock workflows (2026-12-04): default image and opt-in text request sizes match 1.0.1. Against no extension, cold image Base64 is **16.81% lower** and opt-in text JSON is **17.67% lower**. All required evidence checks passed. [Benchmark details](docs/benchmarks.md).

## Contributing

[Contribution guide](CONTRIBUTING.md) · [MIT License](LICENSE)
