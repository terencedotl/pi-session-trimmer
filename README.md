# pi-session-trimmer

English | [简体中文](README_zh.md)

Trim redundant Pi context while preserving evidence and session artifact retention intents.

## Installation

```sh
pi install npm:pi-session-trimmer
```

Version `1.0.1` · Pi 1.6.0+ · Node.js 22.19.0+. [Compatibility](docs/usage.md#compatibility).

## Features

- Remove redundant image context and recall originals on demand.
- Group replaceable previews by first-level directory in the workspace and report grouping usage.
- Balance image trimming against cache costs and optional compaction deferral.
- Bound request image traffic while protecting evidence; optionally trim replaceable text results.
- Maintain persistence and upload path lists without moving, deleting, or uploading files.

## Usage

Works without additional configuration: the workspace defaults to the session's working directory, so artifacts and previews stay beside the project files. Set `workspaceBaseDir` in `session-trimmer.json` to use another directory. Run `/trimmer status` to view statistics or `/trimmer on` / `/trimmer off` to toggle trimming.

[Usage, configuration and upgrades](docs/usage.md) · [Artifact integration](docs/artifact-manifest.md)

## Benchmark

![1.0.1 benchmark: no extension, 1.0.0 and 1.0.1](assets/benchmark-comparison.svg)

Local Pi 1.6.0 mock workflows (2026-12-03): image Base64 and opt-in text JSON match 1.0.0; expanded image guidance adds 6,585 JSON bytes over 15 requests. Against no extension, cold image Base64 is **16.81% lower** and opt-in text JSON is **17.27% lower**. All required evidence checks passed. [Benchmark details](docs/benchmarks.md).

## Contributing

[Contribution guide](CONTRIBUTING.md) · [MIT License](LICENSE)
