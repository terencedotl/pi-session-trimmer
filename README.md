# pi-session-trimmer

English | [简体中文](README_zh.md)

Trim redundant Pi context while preserving evidence and session artifact retention intents.

## Installation

```sh
pi install npm:pi-session-trimmer
```

Version `1.2.0` · Pi 1.6.0+ · Node.js 22.19.0+. [Compatibility](docs/usage.md#compatibility).

## Features

- Remove redundant image context and recall originals on demand.
- Group temporary previews and intermediate files without redirecting final outputs.
- Control preview rotation and image budgets while keeping cache-aware trimming and optional text trimming.
- Inspect request and runtime diagnostics with optional JSON payload measurement.
- Opt into sandbox persistence and upload intents without moving, deleting, or uploading files.

## Usage

Works without configuration. Final files follow the user or project location. Set `sandboxMode: true` and an absolute `workspaceBaseDir` in `session-trimmer.json` for an isolated sandbox. Use `/trimmer status` or `/trimmer on` / `/trimmer off`.

[Usage, configuration and upgrades](docs/usage.md) · [Artifact integration](docs/artifact-manifest.md)

## Benchmark

![1.2.0 benchmark comparing no extension, 1.1.0 and 1.2.0](assets/benchmark-comparison.svg)

Local Pi 1.6.0 mock workflows on 2026-12-08 matched 1.1.0. Against no extension, cold image Base64 was **16.51% lower** and opt-in text JSON was **20.97% lower**. All required evidence checks passed. [Benchmark details](docs/benchmarks.md).

## Contributing

[Contribution guide](CONTRIBUTING.md) · [MIT License](LICENSE)
