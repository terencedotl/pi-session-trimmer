# Usage and configuration

[Back to README](../README.md)

## Compatibility

Requires Pi with `context_with_system` (tested with 1.6.0). Supports vision-capable stateless `openai-completions`, `openai-responses`, and `anthropic-messages` APIs. SDK hosts explicitly using `openai-codex-responses` over SSE can load `pi => imageContext(pi, { codexTransport: "sse" })` through `extensionFactories`. Native incremental/WebSocket transports and sessions without the recall tool are bypassed. Core-only hosts must integrate the context transformation and image lookup from `src/image-context.ts` themselves.

Node.js 22.19.0 or later is required. For a local source checkout, see [Contributing](../CONTRIBUTING.md).

## Image handling

- Exact image duplicates and eligible completed-task images become recoverable SHA-256 references. `recall_context_image` restores the original from the current session branch.
- Cache-aware trimming compares ordered content-block prefixes, estimated cache-rebuild costs, and future read savings, including projected pricing tiers. Inspired by [SoL-Pi](https://github.com/NVlabs/SoL-Pi/blob/097fad0105181dd93003eb4948a0d649a550bfe2/src/sol-pi/extensions/online-context-compact/economics.ts).
- Per-request and cumulative deferred-Base64 budgets constrain cache deferral; context-window pressure can override deferral.
- Automatic threshold compaction may be deferred when the trimmed context safely fits. Manual compaction and overflow recovery are unchanged.

Trimmer introduces no external image storage, persistent history edits, or extra summarization requests. Single-image resizing remains Pi's responsibility (`inputLimits.images.resize`).

## Configuration defaults

Defaults in `~/.pi/agent/image-context-trimmer.json` (or the configured Pi agent directory):

```json
{
  "enabled": true,
  "display": "summary",
  "cacheAware": true,
  "cacheHorizonRequests": 4,
  "maxDeferredBase64Bytes": 1048576,
  "maxCumulativeDeferredBase64Bytes": 4194304,
  "compactionGuard": true,
  "maxRequestImages": 0,
  "maxRequestImageBytes": 0,
  "imageOffloadCountQuantum": 5,
  "imageOffloadByteQuantum": 2621440,
  "artifactManifest": false
}
```

`cacheAware: false` or a zero byte budget gives bandwidth-first trimming. The assumed horizon is not a forecast. The cumulative budget resets after eligible history is fully trimmed or the cache/session context changes; the statistics remain cumulative. SDK hosts may override `configPath`.

## Native preview workspace

For native tools, Trimmer creates `~/.pi/agent/image-context-trimmer/sessions/<session-id>/previews/` when an eligible run starts with `read` enabled, and gives the agent the actual path in the system prompt. Each first-level subdirectory is a separate replaceable preview group (for example `desktop/` and `mobile/`); the agent can choose names and freely create multiple files within a group. Use each group only for disposable iterations of the same view. Keep references, independent pages, comparisons, and deliverables elsewhere. Root-level images, failed or nested reads, unavailable files, escaped or aliased group paths, and unsupported path aliases are not grouped. The extension creates directories, never moves, overwrites, or deletes files. If the workspace is unavailable, conservative image handling continues. SDK hosts may supply `previewBaseDir` (the parent of the session-ID directories) when tools use an isolated accessible filesystem. With a custom `configPath`, the default workspace is relative to the configuration directory.

## Custom preview tools

Direct-image tools can explicitly opt into disposable preview grouping by including `details: { imageContextTrimmerReplaceablePreviewGroup: "desktop" }` with the returned image. Only use this field when a subsequent iteration can replace the earlier image; choose a stable nonempty group identifier. Groups are isolated per tool, independently of native read groups. Without the declaration, an image retains its ordinary lifecycle. Pending, failed, and parallel batches remain protected, and cache and bandwidth policies still apply.

## Upgrading to 0.7.0

Remove `replaceableReadPaths`, `replaceableReadDirs`, and `replaceableImageTools` from existing configuration files. These keys are no longer used; other settings remain effective. The old `imageContextTrimmerPreviewGroup` metadata field is not a standalone authorization to replace images and is no longer used. Custom tools should adopt the new field only for disposable previews. No image grouping declaration grants permission to dispose of a physical file.

## Request image targets

`maxRequestImages` and `maxRequestImageBytes` are optional per-request **targets** (`0` disables each). After ordinary lifecycle and cache decisions, the oldest eligible retained images are replaced with recallable references when the request exceeds a target. This can offload older processed tool images even outside declared preview groups, so comparisons may require explicit recall. Current-task user attachments, explicit recalls, failed or pending tool results, the latest batch in each recognized group, and the newest retained image take priority. Unidentifiable or unrecoverable images are never replaced. If protected evidence prevents meeting a target, the request can exceed it and the statistics card reports that outcome.

`imageOffloadCountQuantum` and `imageOffloadByteQuantum` batch additional replacements to reduce frequent prompt-prefix changes. Issued references remain stable across successful requests in the same loaded context unless an image becomes protected; branch, model or session changes reset the policy. For example, set `maxRequestImages` to `20` and `maxRequestImageBytes` to `10485760` (10 MiB of Base64 content). The budget can override cache deferral, so smaller requests do not necessarily cost less. Both targets are off by default.

## Artifact manifests

Enable `artifactManifest` with dedicated absolute root and manifest directory paths, and explicitly register the managed files through a shared Pi event bus or allowlisted tool result metadata. See the [integration reference](artifact-manifest.md) for the versioned JSON contract, registration examples, session isolation, readiness checks and consumer responsibilities. A budget-only image omission does not establish automatic file deletion eligibility.

## Commands and statistics

| Command | Effect |
|---|---|
| `/trimmer status` | Show cumulative statistics since load. |
| `/trimmer on` / `off` | Enable/disable trimming. |
| `/trimmer display summary` / `display off` | Enable/disable automatic task cards. |

Expand the native conversation card with `Ctrl+O` to inspect omitted bytes, image recalls, reported token usage/cache-read ratio, estimated break-even, deferred bytes, and compactions. Cards never enter the model context. Commands apply to the loaded session; they do not edit the config file.
