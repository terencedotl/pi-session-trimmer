# pi-session-trimmer

English | [简体中文](README_zh.md)

Trim redundant Pi context while preserving evidence and session artifact retention intents.

## Installation

```sh
pi install npm:pi-session-trimmer
```

Pi 1.5.2+ for this checkout · Pi 1.6.0+ for `pi-session-trimmer@1.2.1` · Node.js 22.19.0+. [Compatibility](docs/usage.md#compatibility).

## Features

- Trim redundant images and let the model recall originals directly, even when Codemode uses `only` mode.
- Group temporary previews and intermediate files without redirecting final outputs.
- Control preview rotation and image budgets while keeping cache-aware trimming and optional text trimming.
- Inspect request and runtime diagnostics with optional JSON payload measurement.
- Opt into sandbox persistence and upload intents without moving, deleting, or uploading files.

## Usage

Works without configuration. Final files follow the user or project location. Set `sandboxMode: true` and an absolute `workspaceBaseDir` in `session-trimmer.json` for an isolated sandbox. Use `/trimmer status` or `/trimmer on` / `/trimmer off`.

[Usage, configuration and upgrades](docs/usage.md) · [Artifact integration](docs/artifact-manifest.md)

## Benchmark

![1.2.1 benchmark comparing no extension, 1.2.0 and 1.2.1](assets/benchmark-comparison.svg)

In local Pi 1.10.0 mock workflows on 2026-12-12, request sizes matched 1.2.0. Compared with no extension, cold-cache image Base64 fell **16.51%** and opt-in text JSON fell **20.92%**. All required images and text remained available. [Benchmark details](docs/benchmarks.md).

## Contributing

[Contribution guide](CONTRIBUTING.md) · [MIT License](LICENSE)
