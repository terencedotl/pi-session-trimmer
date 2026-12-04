# Usage and configuration

[Back to README](../README.md)

## Compatibility

Requires Pi with `context_with_system` (tested with 1.6.0). Image trimming supports vision-capable stateless `openai-completions`, `openai-responses`, and `anthropic-messages` APIs. SDK hosts explicitly using `openai-codex-responses` over SSE can load `pi => imageContext(pi, { codexTransport: "sse" })` through `extensionFactories`. Native incremental/WebSocket transports and sessions without the recall tool are bypassed. Core-only hosts must integrate the context transformation and image lookup from `src/image-context.ts` themselves.

Node.js 22.19.0 or later is required. For a local source checkout, see [Contributing](../CONTRIBUTING.md).

## Image handling

- Exact image duplicates and eligible completed-task images become recoverable SHA-256 references. `recall_context_image` restores the original from the current session branch.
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
  "cacheAware": true,
  "cacheHorizonRequests": 4,
  "maxDeferredBase64Bytes": 1048576,
  "maxCumulativeDeferredBase64Bytes": 4194304,
  "compactionGuard": false,
  "artifactPaths": true,
  "workspacePerSession": true,
  "trimTextResults": false,
  "maxRequestImages": 0,
  "maxRequestImageBytes": 0,
  "imageOffloadCountQuantum": 5,
  "imageOffloadByteQuantum": 2621440,
  "artifactManifest": false
}
```

`cacheAware: false` or a zero byte budget gives bandwidth-first trimming. The assumed horizon is not a forecast. The cumulative budget resets after eligible history is fully trimmed or the cache/session context changes; the statistics remain cumulative. SDK hosts may override `configPath`.

## Session workspace

To set an independent workspace location, add the optional absolute path `workspaceBaseDir` to `session-trimmer.json`:

```json
{
  "workspaceBaseDir": "/sandbox/artifacts/sessions"
}
```

With `workspacePerSession: true` (the default), the configured directory contains `<session-id>/workspace/` and `<session-id>/artifacts.json`, keeping sessions and forks separate.

For a sandbox or host that already provides an independent directory for one session, disable Trimmer's per-session directory layout explicitly:

```json
{
  "workspaceBaseDir": "/workspace",
  "workspacePerSession": false
}
```

The configured base then becomes the workspace root itself, with `/workspace/previews/` and `/workspace/artifacts.json` when path management is enabled. No session ID or additional `workspace/` directory is appended. Direct mode requires an explicit absolute base, never defaults to the project's working directory, and is intended for one session per directory. The host must allocate distinct bases for other independent sessions or forks. With path management enabled, an existing manifest belonging to a different session prevents that directory from being used by the new session; the existing manifest is not overwritten.

These settings work with the Pi CLI and RPC mode without changing `PI_CODING_AGENT_DIR` or Pi's session history directory. An SDK host can select its own layout with `pi => imageContext(pi, { previewBaseDir: "/workspace", workspacePerSession: false })`. When a host supplies `previewBaseDir`, it overrides the JSON base and uses per-session nesting unless the SDK option is explicitly false. SDK direct mode also requires an absolute base. Otherwise Trimmer uses the JSON settings, then the legacy/default location. Use a writable directory visible inside the agent's filesystem; restart or reload the extension after changing it. Existing base directory aliases are resolved to their canonical location. Changing layout or location does not migrate files; use the same base and layout to resume a session.

Without a base override, Trimmer creates `~/.pi/agent/session-trimmer/sessions/<session-id>/workspace/` (or uses the retained legacy base) when context trimming or path management is enabled. The model organizes generated artifacts beneath it; the sibling `artifacts.json` contains the session's path intents. Files are never moved or deleted. When image trimming is eligible and `read` is enabled, the system prompt supplies the actual `workspace/previews/` path. Each first-level subdirectory is a separate replaceable preview group. Choose a stable directory for each iterative view before generating its first preview (for example `dashboard-desktop/v1.png` and `dashboard-desktop/v2.png`). Put versions and timestamps in filenames or nested directories, not in first-level directory names. Configure screenshot and render outputs to use that group; if a tool fixes its output path, the agent can copy the disposable preview into the group before reading it. Use a different stable group for another iterative view. Keep user inputs, references, independent evidence, comparisons, and deliverables outside disposable groups. Trimmer guides the model but does not enforce the layout or infer semantic relationships between unrelated paths. Although `dashboard-v1/` and `dashboard-v2/` are both recognized groups, their images cannot replace each other through this mechanism. Root-level images, failed or nested reads, unavailable files, escaped or aliased group paths, and unsupported path aliases are not grouped. The extension creates directories, never moves, overwrites, or deletes files. If the workspace is unavailable, conservative image handling continues. SDK hosts may override the configured base with `previewBaseDir` when tools use an isolated accessible filesystem. With a custom `configPath`, the default workspace is relative to the configuration directory. Existing v0.7.0 preview directories at the former `sessions/<session-id>/previews/` location are not moved or implicitly included in the new workspace; they remain subject to the host's ordinary retention policy.

## Custom preview tools

Direct-image tools can explicitly opt into disposable preview grouping by including `details: { imageContextTrimmerReplaceablePreviewGroup: "desktop" }` with the returned image. Only use this field when a subsequent iteration can replace the earlier image; choose a stable nonempty group identifier. Groups are isolated per tool, independently of native read groups. Without the declaration, an image retains its ordinary lifecycle. Pending, failed, and parallel batches remain protected, and cache and bandwidth policies still apply.

## Upgrading from pi-image-context-trimmer

The npm name is now `pi-session-trimmer`. Remove the former extension before installing the new package to avoid duplicate context handlers and tool names:

```sh
pi remove npm:pi-image-context-trimmer
pi install npm:pi-session-trimmer
```

The new default config file is `session-trimmer.json`. The former `image-context-trimmer.json` is loaded when the new one is absent. When no base is explicitly configured, an existing `image-context-trimmer/sessions/` root is retained; Trimmer does not migrate, move, or delete the saved session files. The `configPath` and `previewBaseDir` SDK overrides still take precedence. Legacy event names, recorded entry identifiers, tool group metadata and `/trimmer` remain compatible.

### Earlier upgrades to 0.7.0

Remove `replaceableReadPaths`, `replaceableReadDirs`, and `replaceableImageTools` from existing configuration files. These keys are no longer used; other settings remain effective. The old `imageContextTrimmerPreviewGroup` metadata field is not a standalone authorization to replace images and is no longer used. Custom tools should adopt the new field only for disposable previews. No image grouping declaration grants permission to dispose of a physical file.

## Request image targets

`maxRequestImages` and `maxRequestImageBytes` are optional per-request **targets** (`0` disables each). After ordinary lifecycle and cache decisions, the oldest eligible retained images are replaced with recallable references when the request exceeds a target. This can offload older processed tool images even outside declared preview groups, so comparisons may require explicit recall. Current-task user attachments, explicit recalls, failed or pending tool results, the latest batch in each recognized group, and the newest retained image take priority. Unidentifiable or unrecoverable images are never replaced. If protected evidence prevents meeting a target, the request can exceed it and the statistics card reports that outcome.

`imageOffloadCountQuantum` and `imageOffloadByteQuantum` batch additional replacements to reduce frequent prompt-prefix changes. Issued references remain stable across successful requests in the same loaded context unless an image becomes protected; branch, model or session changes reset the policy. For example, set `maxRequestImages` to `20` and `maxRequestImageBytes` to `10485760` (10 MiB of Base64 content). The budget can override cache deferral, so smaller requests do not necessarily cost less. Both targets are off by default.

## Artifact paths

`artifactPaths: true` (default) enables the model's `trimmer_update_artifact_paths` tool and the schema-2 path manifest. It is independent of context trimming and requires no external program. An integrating host can use confirmed path lists to select persistence and upload targets. See [artifact integration](artifact-manifest.md#path-manifests-schema-2). Set `artifactPaths: false` to disable the new path interface. Reload the extension after changing settings that determine model tool availability. The legacy opt-in `artifactManifest` schema-1 contract remains available for explicitly registered files outside the new workspace; it is never converted into a schema-2 whitelist.

## Optional text-result trimming

Set `trimTextResults: true` to replace explicitly replaceable historical **text-only** results with references. Native full reads from the same first-level group under the workspace's `previews/` directory may replace older processed batches; partial/truncated reads, failures, unrelated groups, mixed image/text results and the newest parallel batch remain intact. Custom tools may declare `details: { imageContextTrimmerReplaceableTextGroup: "document" }` when successive results truly replace each other.

`trimmer_recall_context_result` recalls the exact stored historical text rather than reading the current file path. No original session messages are rewritten. Text trimming works with supported stateless APIs even on text-only models. With cache awareness enabled, observed cache reads or writes defer new text replacements; already-issued eligible references remain stable. This conservative policy is not a cost estimator. Statistics report the net UTF-8 text bytes omitted, not tokens or actual billing.

## Other context-management extensions

Use **artifact-only mode** alongside a plugin that manages the whole context:

```json
{
  "enabled": false,
  "artifactPaths": true,
  "workspacePerSession": true,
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
| `/trimmer status` | Show cumulative statistics since load (image and experimental text projections). |
| `/trimmer on` / `off` | Enable/disable context trimming; artifact paths remain independent. |
| `/trimmer display summary` / `display off` | Enable/disable automatic task cards. |

Task cards and `/trimmer status` also show grouped and ungrouped tool images, and the number of distinct preview groups with actual replacements out of the recognized groups. Each successful active-task image tool result is counted once when observed in an issued eligible Trimmer projection; user attachments, recalls and failed results are excluded. Ungrouped images can be legitimate independent evidence, not necessarily missed optimization. A group counts as replaced only when the selected preview lifecycle projection actually replaces an earlier image within that group; cache-deferred candidates, ordinary duplicate or completed-task replacements, and request-budget-only replacements do not count. Group and tool-result identities are held in memory, and only aggregate counts are stored in cards.

Expand the native conversation card with `Ctrl+O` to inspect omitted bytes, image/text recalls, reported token usage/cache-read ratio, estimated break-even, deferred bytes, and compactions. Cards never enter the model context. Commands apply to the loaded session; they do not edit the config file.
