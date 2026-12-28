# Usage and configuration

[Back to README](../README.md)

## Compatibility

This checkout requires Pi 1.5.2 or later with `context_with_system`. On Pi 1.5.2, run `pi install .` from the checkout and reload Pi. The npm package `pi-session-trimmer@1.2.1` declares a minimum of Pi 1.6.0. Local SDK tests cover Pi 1.5.2, 1.6.0, 1.6.1, 1.7.0, 1.8.0, 1.9.1, 1.10.0, 1.11.0, and 1.12.0.

Image trimming supports vision-capable stateless `openai-completions`, `openai-responses`, and `anthropic-messages` APIs. SDK hosts explicitly using `openai-codex-responses` over SSE can load `pi => imageContext(pi, { codexTransport: "sse" })` through `extensionFactories`. Native incremental/WebSocket transports and sessions without the recall tool are bypassed. For Anthropic on Pi 1.5.2, use the `anthropic` provider with the native endpoint to enable incremental message threads. Core-only hosts must integrate the context transformation and image lookup from `src/image-context.ts` themselves.

Node.js 22.19.0 or later is required. For a local source checkout, see [Contributing](../CONTRIBUTING.md).

## Image handling

- Exact image duplicates and eligible completed-task images become recoverable SHA-256 references. `recall_context_image` restores the original from the current session branch. The model calls this tool directly even when `codemode.mode` is `"only"`. Scripts and other tools cannot invoke it.
- Cache-aware trimming compares ordered content-block prefixes, estimated cache-rebuild costs, and future read savings, including projected pricing tiers. Inspired by [SoL-Pi](https://github.com/NVlabs/SoL-Pi/blob/097fad0105181dd93003eb4948a0d649a550bfe2/src/sol-pi/extensions/online-context-compact/economics.ts).
- Per-request and cumulative deferred-Base64 budgets constrain cache deferral; context-window pressure can override deferral.
- When `compactionGuard: true`, automatic threshold compaction may be deferred when the trimmed context safely fits. Manual compaction and overflow recovery are unchanged.

Trimmer introduces no external image storage, persistent history edits, or extra summarization requests. Single-image resizing remains Pi's responsibility (`inputLimits.images.resize`).

## Configuration defaults

Defaults in `~/.pi/agent/session-trimmer.json` (or the configured Pi agent directory):

```json
{
  "enabled": true,
  "display": "summary",
  "measureRequestBytes": false,
  "cacheAware": true,
  "cacheHorizonRequests": 4,
  "maxDeferredBase64Bytes": 1048576,
  "maxCumulativeDeferredBase64Bytes": 4194304,
  "compactionGuard": false,
  "artifactPaths": true,
  "sandboxMode": false,
  "trimTextResults": false,
  "trimPreviewImages": true,
  "maxRequestImages": 0,
  "maxRequestImageBytes": 0,
  "imageOffloadCountQuantum": 5,
  "imageOffloadByteQuantum": 2621440,
  "artifactManifest": false
}
```

`cacheAware: false` or a zero byte budget gives bandwidth-first trimming. The assumed horizon is not a forecast. The cumulative budget resets after eligible history is fully trimmed or the cache/session context changes; the statistics remain cumulative. SDK hosts may override `configPath`.

## Session workspace

### Ordinary mode (default)

Trimmer guides the model to place temporary drafts, build scripts and replaceable previews in `~/.pi/agent/session-trimmer/<session-id>/`. The model chooses the final output location according to the user's request and project conventions, falling back to Pi's current working directory. Existing project files and inputs remain in place. No schema-2 path tool or manifest is enabled in ordinary mode.

```text
project/
└── docs/report.md                 # user-facing deliverable

~/.pi/agent/session-trimmer/<session-id>/
├── previews/
├── drafts/
└── scripts/
```

To relocate intermediate files, set an absolute `workspaceBaseDir` (for example `"/tmp/session-trimmer"`). The session ID is appended directly to this base. With a custom SDK `configPath`, the default base is relative to the configuration directory.

### Sandbox mode (opt-in)

For a host that allocates an independent filesystem directory for one session, configure:

```json
{
  "sandboxMode": true,
  "workspaceBaseDir": "/workspace"
}
```

The specified absolute base is the sandbox workspace itself. No session ID or extra workspace directory is appended. Trimmer places intermediate files and its manifest under the reserved `.trimmer/` directory. Final deliverables remain in the sandbox at the model's chosen user or project location. All schema-2 persistence and upload paths are relative to the sandbox root.

```text
/workspace/
├── docs/report.md
├── presentation.pptx
└── .trimmer/
    ├── artifacts.json
    ├── previews/
    ├── drafts/
    └── scripts/
```

The host must allocate a distinct root for every independent session or fork. When path management is enabled, an existing manifest owned by another session prevents Trimmer from using that workspace; the manifest is not overwritten. Sandbox mode does not implement operating-system isolation or change Pi's working directory. The host must enforce its filesystem and upload permissions independently.

### Configuration and preview grouping

CLI and RPC read `session-trimmer.json` from the configured Pi agent directory. The workspace base can be configured independently of Pi's settings and session history location. SDK hosts may pass `pi => imageContext(pi, { previewBaseDir: "/workspace", sandboxMode: true })`. Explicit SDK `previewBaseDir` and `sandboxMode` override their JSON counterparts; SDK opt-in requires an explicit absolute base. Configured bases are canonicalized, while managed descendants may not be symlink aliases. Reload or restart after changing configuration.

When image trimming is eligible and `read` is enabled, the system prompt supplies the actual intermediate `previews/` path. Each first-level subdirectory is a separate replaceable preview group. Choose a stable directory for each iterative view before generating its first preview (for example `dashboard-desktop/v1.png` and `dashboard-desktop/v2.png`). Put versions and timestamps in filenames or nested directories, not in first-level directory names. If a tool fixes its output path, copy only disposable previews into their group before reading them. Keep user inputs, references, independent evidence, comparisons, and deliverables outside disposable groups. Trimmer guides the model but does not enforce the layout or infer relationships between unrelated paths. Root-level images, failed or nested reads, unavailable files, escaped or aliased group paths, and unsupported path aliases are not grouped. Files are never moved, overwritten, or deleted.

## Custom preview tools

Direct-image tools can explicitly opt into disposable preview grouping by including `details: { imageContextTrimmerReplaceablePreviewGroup: "desktop" }` with the returned image. Only use this field when a subsequent iteration can replace the earlier image; choose a stable nonempty group identifier. Groups are isolated per tool, independently of native read groups. Without the declaration, an image retains its ordinary lifecycle. Pending, failed, and parallel batches remain protected, and cache and bandwidth policies still apply.

## Upgrading

Since 1.1.0, sandbox integration uses `sandboxMode` and rejects the legacy `workspacePerSession` setting. Set `sandboxMode` explicitly with the absolute sandbox root and read `.trimmer/artifacts.json`. Ordinary sessions use the per-session intermediate directory. Preserve any files you need before switching because existing layouts and manifests require manual migration. The extension discovers `session-trimmer.json` automatically.

If you still have the former npm package installed, remove it before installing this package to avoid duplicate context handlers and tool names:

```sh
pi remove npm:pi-image-context-trimmer
pi install npm:pi-session-trimmer
```

### Earlier upgrades to 0.7.0

Remove `replaceableReadPaths`, `replaceableReadDirs`, and `replaceableImageTools` from existing configuration files. These keys are no longer used; other settings remain effective. The old `imageContextTrimmerPreviewGroup` metadata field is not a standalone authorization to replace images and is no longer used. Custom tools should adopt the new field only for disposable previews. No image grouping declaration grants permission to dispose of a physical file.

## Request image targets

`maxRequestImages` and `maxRequestImageBytes` are optional per-request **targets** (`0` disables each). After ordinary lifecycle and cache decisions, the oldest eligible retained images are replaced with recallable references when the request exceeds a target. This can offload older processed tool images even outside declared preview groups, so comparisons may require explicit recall. Current-task user attachments, explicit recalls, failed or pending tool results, the latest batch in each recognized group, and the newest retained image take priority. Unidentifiable or unrecoverable images are never replaced. If protected evidence prevents meeting a target, the request can exceed it and the statistics card reports that outcome.

`imageOffloadCountQuantum` and `imageOffloadByteQuantum` batch additional replacements to reduce frequent prompt-prefix changes. Issued references remain stable across successful requests in the same loaded context unless an image becomes protected; branch, model or session changes reset the policy. For example, set `maxRequestImages` to `20` and `maxRequestImageBytes` to `10485760` (10 MiB of Base64 content). The budget can override cache deferral, so smaller requests do not necessarily cost less. Both targets are off by default.

## Preview rotation

Preview rotation is on by default. When a group produces a new revision, earlier revisions become eligible for replacement under the usual cache policy. Set `trimPreviewImages: false` to retain superseded previews from the current task until an enabled request image target replaces them. Grouping statistics still count these previews, and ordinary deduplication and completed-task trimming still apply.

Use `/trimmer rotation on` or `/trimmer rotation off` to override the setting for the current session. Starting, resuming, forking, or reloading a session reads the configuration again. Set `trimPreviewImages` in the config file to make the preference persistent.

## Artifact paths

`sandboxMode: true` with `artifactPaths: true` (the default within sandbox mode) enables the model's `trimmer_update_artifact_paths` tool and the schema-2 manifest. This capability is independent of context trimming. Set `artifactPaths: false` to disable it in sandbox mode; ordinary mode never activates it. An integrating host can consume confirmed path lists to select persistence and upload targets. See [artifact integration](artifact-manifest.md#path-manifests-schema-2). Reload after changing settings that determine tool availability. The separate opt-in `artifactManifest` schema-1 contract remains available for explicitly registered files; it is never converted into a schema-2 whitelist.

## Optional text-result trimming

Set `trimTextResults: true` to replace explicitly replaceable historical **text-only** results with references. Native full reads from the same first-level group under the workspace's `previews/` directory may replace older processed batches; partial/truncated reads, failures, unrelated groups, mixed image/text results and the newest parallel batch remain intact. Custom tools may declare `details: { imageContextTrimmerReplaceableTextGroup: "document" }` when successive results truly replace each other.

`trimmer_recall_context_result` recalls the exact stored historical text rather than reading the current file path. No original session messages are rewritten. Text trimming works with supported stateless APIs even on text-only models. With cache awareness enabled, observed cache reads or writes defer new text replacements; already-issued eligible references remain stable. This conservative policy is not a cost estimator. Statistics report the net UTF-8 text bytes omitted, not tokens or actual billing.

## Other context-management extensions

Use **artifact-only mode** alongside a plugin that manages the whole context:

```json
{
  "enabled": false,
  "sandboxMode": true,
  "workspaceBaseDir": "/workspace",
  "artifactPaths": true,
  "trimTextResults": false,
  "compactionGuard": false
}
```

This keeps the workspace and path tool while disabling Trimmer's request transformations and native compaction intervention. `/trimmer off` disables context trimming for the current loaded session, not path management. `compactionGuard` is off by default to avoid competing with other summary or compaction handlers.

| Extension / mechanism | Integration guidance |
| --- | --- |
| [pi-clm](https://github.com/lolipopshock/pi-clm), [billion-context](https://github.com/ranxianglei/billion-context) | Prefer artifact-only mode when the other system owns the projected request. |
| [SoL-Pi](https://github.com/NVlabs/SoL-Pi/blob/main/docs/compatibility.md), [pi-condense](https://github.com/jjuraszek/pi-condense), [context-mode](https://github.com/mksglu/context-mode) | Text-result trimming overlaps observation or output reduction; keep it off. Use artifact-only mode for the most conservative integration. |
| [pi-tuck](https://github.com/galyavin/pi-tuck), [pi-blackhole](https://github.com/k0valik/pi-blackhole), [pi-compact](https://github.com/DanielusG/pi-compact) | Keep Trimmer's compaction guard off when another extension owns native compaction. |

Local co-loading checks on Pi 1.6.0 used published packages: pi-clm 1.0.0, SoL-Pi 0.1.0, pi-tuck 1.12.1, pi-blackhole 0.5.20 and pi-condense 2.18.2. Each passed an artifact-only workflow and a two-preview image workflow with text trimming and the compaction guard disabled. SoL-Pi used ObservationPack and Online Context Compact; its published peer range is older than Pi 1.6.0, so this smoke test does not establish supported-version compatibility. All checks used a local mock model and loaded the external extension first. Real-model outcomes, competing text policies, threshold compaction under load, and proxy-driven compression were not tested.

Pi 1.6.0 applies ordinary context handlers before context-with-system handlers, and runs handlers of each kind in extension load order. Text projection requires an exact unchanged result from the active session branch; it does not overwrite an earlier transform's replacement. Another extension running later can still modify Trimmer's output. This is not a universal compatibility guarantee or a combined cache-cost estimate. Do not enable competing text or compaction policies merely because both extensions load. No package-name detection or external-plugin dependency is used.

## Commands and statistics

| Command | Effect |
|---|---|
| `/trimmer status` | Show cumulative statistics since load (projections, provider observations and runtime diagnostics). |
| `/trimmer on` / `off` | Enable/disable context trimming; artifact paths remain independent. |
| `/trimmer rotation on` / `rotation off` | Override preview rotation for the loaded session. |
| `/trimmer display summary` / `display off` | Enable/disable automatic task cards. |

Task cards and `/trimmer status` also show grouped and ungrouped tool images, and the number of distinct preview groups with actual replacements out of the recognized groups. Each successful active-task image tool result is counted once when observed in an issued eligible Trimmer projection; user attachments, recalls and failed results are excluded. Ungrouped images can be legitimate independent evidence, not necessarily missed optimization. A group counts as replaced only when the selected preview lifecycle projection actually replaces an earlier image within that group; cache-deferred candidates, ordinary duplicate or completed-task replacements, and request-budget-only replacements do not count. Group and tool-result identities are held in memory, and only aggregate counts are stored in cards.

Expand the native conversation card with `Ctrl+O` to inspect omitted bytes, image/text recalls, reported token usage/cache-read ratio, estimated break-even, deferred bytes, and compactions. Cards never enter the model context. Commands apply to the loaded session; they do not edit the config file.

### Request and runtime diagnostics

Expanded task cards and `/trimmer status` distinguish computed projections (including unsent context previews) from provider payload and response hook observations. The projection input breakdown counts user and tool-result image blocks and Base64 bytes, including repeated occurrences and recalls. It is not sent traffic. Cache decisions and preview-group observations retain their issued-projection accounting.

Runtime diagnostics include total and maximum Trimmer projection time, observed payload-to-response intervals, the last HTTP status reported by Pi, assistant errors and aborts, tool errors and execution durations, and settled-task elapsed time. Only sequential payload/response observations contribute to the interval; it is not time to first token or a guaranteed HTTP round trip. Provider retries, cache warming, incremental transports and errors can have different hook coverage. For example, Pi 1.6.0 reports an HTTP 400 from `openai-completions` as an assistant error without a response hook. Starting with Pi 1.6.1, the adapter also reports the HTTP status. Counts describe observed hooks, not the provider's actual request or failure totals. Tool times are summed execution durations, which can exceed elapsed time during parallel execution.

Set `measureRequestBytes: true` in the configuration and reload to measure the cumulative and largest UTF-8 JSON serialization of payloads visible to Trimmer at the provider hook. Only successfully serialized payloads count as measured. The option adds a transient serialization and can increase time and memory for large payloads; it is disabled by default. Later extension handlers and transport serialization may change the actual request, and the measurement excludes HTTP headers, compression and network framing. These figures are not network traffic or billing.

Only aggregate counts, durations, and the last observed status are added to cards; no new request bodies, images, prompts, headers, credentials or tool output are retained by these diagnostics. Automatic summaries retain the normal image/text criteria and additionally appear for observed errors or opt-in payload measurements. `display: "off"` still suppresses automatic cards. Manual status also covers successful text-only tasks. These are task/session summaries, not a live watchdog for an unresponsive process.
