# Artifact manifest integration

## Path manifests (schema 2)

A session workspace contains task-generated files of any type. Trimmer publishes persistence and upload **requests**, not final sandbox snapshot decisions. The host remains responsible for storage, authorization and restoration.

### Location and format

The default location is `~/.pi/agent/session-trimmer/sessions/<session-id>/`. Set `workspaceBaseDir` in `session-trimmer.json` to an absolute directory for CLI/RPC use; an explicit SDK `previewBaseDir` overrides it. With `workspacePerSession: true` (default), the base contains per-session directories. With a custom `configPath` and no base override, the default is relative to that config file. The selected base contains both generated files and the schema-2 manifest, independently of Pi's conversation history or the legacy schema-1 settings. The default structure is:

```text
<session-id>/
├── workspace/
│   ├── scripts/
│   ├── output/
│   ├── drafts/
│   └── previews/
└── artifacts.json
```

For a host that isolates a single session in an explicitly configured absolute directory, set `workspacePerSession: false` with `workspaceBaseDir` (or pass it alongside the SDK `previewBaseDir`). The base itself becomes the workspace root:

```text
<configured-base>/
├── scripts/
├── output/
├── drafts/
├── previews/
└── artifacts.json
```

In this mode, the host is responsible for exclusive session ownership of the directory and for preserving any host-owned metadata. Do not register the manifest itself as a deliverable or treat its absence from the path lists as permission to discard it. See [workspace configuration](usage.md#session-workspace) for precedence and upgrade behavior.

Example (illustrative):

```json
{
  "schemaVersion": 2,
  "sessionId": "session-a",
  "revision": 5,
  "updatedAt": "2026-12-02T10:30:00.000Z",
  "ready": true,
  "persistPaths": ["output/", "scripts/"],
  "uploadPaths": ["output/final.pptx"]
}
```

All list entries are relative to the actual workspace root: the sibling `workspace/` directory in the default layout, or the configured base containing the manifest in direct mode. A trailing slash identifies a directory and includes its descendants; other paths designate individual regular files. No glob or exclusion rules are supported. A directory selection includes all descendants, so place disposable files outside retained directories. Lists are independent: an upload-only artifact need not be in the resumed workspace after verified upload. The table below describes membership after applying the incremental `persist` and `upload` parameters.

| In `persistPaths` | In `uploadPaths` | Persistence request | Upload request | Example |
| --- | --- | --- | --- | --- |
| Yes | No | Retain in the restored workspace | None | An editable source script |
| Yes | Yes | Retain in the restored workspace | Upload if authorized | A final presentation that may be revised |
| No | Yes | May omit after verified upload and other retention checks | Upload if authorized | A report needed only in external storage |
| No | No | May omit within the explicitly managed workspace | None | A superseded draft |

The host's required files, user-retention requirements, other sessions, unconfirmed snapshots, and failed or pending uploads take precedence over omission. The lists do not themselves grant deletion or upload authority.

`revision` increases on each atomic replacement, including invalidations. `ready` is true only for an explicitly confirmed, successfully settled task. An empty ready list is an explicit request; a missing or invalid list is not. Paths are validated as existing file or directory entries when added and when confirmed. This interface deliberately does not recursively enumerate or hash directory contents within Trimmer.

### Native model tool

Path management is enabled by default with `artifactPaths: true` and remains independent of `enabled`. The model receives the actual workspace path and can use the standard shell, write and read tools. It can call `trimmer_update_artifact_paths` with incremental changes:

```json
{
  "persist": {"add": ["scripts/", "output/"], "remove": ["drafts/"]},
  "upload": {"add": ["output/final.pptx"]},
  "confirm": true
}
```

Omitted changes leave a list unchanged; calling without changes returns the current editable lists. Confirm after all relevant file operations. A later tool call or failed tool result invalidates confirmation; abnormal settlement, branch navigation, initialization and new tasks publish non-ready snapshots. Paths are stored in append-only custom session entries; the active branch's lists are restored on resume, while paths requested by inactive branches are conservatively retained (including their upload-only files). In the default layout, forks receive a distinct workspace. Direct mode requires a distinct host-provided base for each independent session or fork; a manifest with a different session ID is preserved and path management is unavailable for the new session. Files outside the explicitly managed workspace retain the host's ordinary policy.

### Consumer responsibilities

The consumer must explicitly opt into the path-exclusion policy for this workspace only, and must:

- Verify schema, session ID, current configuration, expected scope, readiness, a fresh revision and absence of a writer lock. Do not use a previous ready snapshot after a new run, a failed write or a disabled extension. Coordinate a quiescent snapshot with the host; a ready flag is not proof of exclusivity or semantic completeness.
- Expand directory paths at snapshot time within the verified workspace. Validate normalized paths, file types, current file identities and contents, and reject symlink traversal or scope escape, including links nested within directories. Treat this model-authored manifest as untrusted input; keep host-owned metadata and retention rules independent.
- Combine the persistence list with host-required files, inputs explicitly retained by the user, other session requirements and outstanding upload needs. Outside the authorized workspace, preserve the host's normal policy.
- Authorize uploads separately, validate uploaded contents, and retain upload-only files until transfer and integrity checks succeed. Record completed transfers by file identity so repeated intent does not cause duplicate uploads. The manifest never specifies destinations or grants upload permission.
- On unknown, incomplete, incompatible or unavailable data, preserve the workspace. Do not physically delete files because they are absent from an unconfirmed list. Trimmer itself never deletes, moves, uploads or packages files.

A consumer may use the valid persistence list to build a selective snapshot without deleting the original workspace. The plugin does not implement a sandbox or guarantee that the requested list captures all restoration dependencies.

### Legacy compatibility

With the default layout, existing installations keep the legacy `image-context-trimmer/sessions/` root when present unless a base is explicitly configured; the plugin falls back to `image-context-trimmer.json` if the new `session-trimmer.json` does not exist. Legacy session entry identifiers and SDK event names are retained so existing consumers and sessions continue to work.

The schema-1 interface below remains opt-in via `artifactManifest`, with its original configured root, directory, explicit file identities, registration mechanism and status semantics. It is separate from the session path manifest. Consumers must choose an appropriate policy and never reinterpret schema 1 as an empty schema-2 list. Do not apply conflicting policies to overlapping paths.

## Legacy file manifests (schema 1)

Trimmer provides an opt-in, file-based interface for programs integrating with Pi. A manifest describes the current session's intent for registered files, including images and other intermediate artifacts. It does not execute any file disposition. A standalone program, a Pi SDK application, or a sandbox integration can consume the same JSON; no HTTP service or sandbox is required.

## Enable

Pi 1.6.0 is the tested host. Add the following to `~/.pi/agent/session-trimmer.json` (or the configured Pi agent directory or SDK `configPath`). Replace the absolute paths with directories under your control.

```json
{
  "artifactManifest": {
    "root": "/absolute/path/to/work-artifacts",
    "directory": "/absolute/path/to/session-manifests",
    "tools": ["capture_preview"]
  }
}
```

- `artifactManifest` is disabled when omitted or set to `false`. It is independent of the image trimming `enabled` switch.
- `root` must already exist. Registered artifact paths are relative to this managed directory.
- `directory` is created if necessary. It must not contain the managed root; if it is inside the root, its contents cannot be registered. Keep it writable only by trusted integration programs. For isolated environments, use separate manifest directories.
- `tools` is an optional allowlist of exact tool names whose structured result metadata is trusted. An empty or omitted list accepts no tool registrations. The independent `imageContextTrimmerReplaceablePreviewGroup` result metadata controls disposable preview grouping; it does not authorize file disposal. The preview workspace is not automatically registered. If explicitly registering workspace files, configure a managed root containing them.
- This feature uses the Pi extension runtime; an Agent Core-only program must integrate its own persistence and lifecycle.

## Register artifacts

Registration is explicit. The extension does not scan the project, interpret tool output text as paths, or guess the disk path of a Base64 image.

From an SDK application, provide a shared event bus to the `DefaultResourceLoader` through its `eventBus` option. After the session has bound extensions and before prompting, use the session ID to register an existing managed file:

```ts
import { createEventBus } from "@earendil-works/pi-coding-agent";

const eventBus = createEventBus();
// Use this eventBus in the application's DefaultResourceLoader options.
// After session.bindExtensions(), with the application's session:
const sessionId = session.sessionManager.getSessionId();
eventBus.emit("image-context-trimmer:register-artifact", {
  sessionId,
  path: "reference.png",
  status: "archive"
});
```

Only the matching active session accepts the event. The event is not an asynchronous operation receipt; check the next published manifest to confirm registration. Other extensions can emit the same event through `pi.events`.

Allowlisted tools can instead return registration records in their result `details` (not in model-visible text). This example assumes that the tool has already written `preview.png` under the managed root and produced its corresponding Pi image block.

```ts
import { createHash } from "node:crypto";

const id = createHash("sha256")
  .update(image.mimeType).update("\0").update(image.data).digest("hex");

return {
  content: [image],
  details: {
    imageContextTrimmerReplaceablePreviewGroup: "desktop",
    imageContextTrimmerArtifacts: [{
      path: "preview.png",
      imageIds: [id],
      deleteWhenTrimmed: true
    }]
  }
};
```

Each registration accepts:

| Field | Type | Meaning |
| --- | --- | --- |
| `path` | string (required) | Relative, slash-separated managed file path without empty, dot, parent, backslash or drive-name segments. |
| `status` | `archive\|delete\|upload` (optional) | Explicit disposition intent; defaults to `archive`. |
| `imageIds` | SHA-256 string array (optional) | Image blocks explicitly associated with the file. These IDs hash MIME type + NUL + Base64 data, not disk bytes. |
| `deleteWhenTrimmed` | boolean (optional) | Default `false`. Requires `archive` (or omitted status) and at least one image ID. Opts a disposable file into trim-based `delete` intent. |

Register `delete` explicitly only when the program knows the file is disposable and no further local access is needed. Register `upload` only for an authorized export. Register evidence, input files, and uncertain artifacts as `archive`. A new registration for the same path supersedes the earlier registration in the current branch. Re-register after a file has changed; consent for the old content does not apply to new content.

Automatic `delete` is considered only after a successful settled run, when **all** linked images were actually omitted from the final issued model request and none of those IDs remained visible there. A candidate that was retained for cache economics is not sufficient. An explicit recall or a visible duplicate prevents that automatic decision. An image omitted solely to satisfy an optional request image budget is not lifecycle-trimmed for automatic file disposition. Tool errors and mismatched preview image IDs are conservatively registered as `archive`. Pi may normalize the image, so an ID computed from a different image representation will not establish a trim match.

Only existing regular files inside the managed root can be registered. The extension rejects symlinks, invalid paths and unsupported status values, hashes file bytes, and reports registration errors through Pi warnings. It records small registration and settlement-confirmation metadata as append-only custom session entries (not sent to the model), so disk-backed sessions and forks can reconstruct the manifest without rewriting messages.

## Read a session manifest

File: `<directory>/<session-id>.json`, using the Pi session ID returned by `session.sessionManager.getSessionId()` (also the ID in a persisted Pi session header). No sandbox identifier is required.

Example (illustrative values):

```json
{
  "schemaVersion": 1,
  "sessionId": "my-session",
  "revision": 3,
  "updatedAt": "2026-12-01T10:30:00.000Z",
  "ready": true,
  "files": [
    {
      "path": "preview.png",
      "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "sizeBytes": 524288,
      "status": "delete",
      "reason": "trimmed-preview",
      "imageIds": ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
      "contextTrimmed": true
    }
  ]
}
```

| Field | Type | Contract |
| --- | --- | --- |
| `schemaVersion` | integer | Exactly `1` for this interface. Reject an unsupported version; compatible readers may ignore unknown fields. |
| `sessionId` | string | ID of the Pi session, matching the filename. |
| `revision` | positive integer | Increases on every successful snapshot replacement, including readiness invalidations. Not a conversation-turn number. |
| `updatedAt` | ISO UTC timestamp | When the snapshot was produced; not a lease or proof that the session is idle. |
| `ready` | boolean | True only after a successful settled run; false during initialization, active work, invalidation, branch navigation or unsuccessful settlement. |
| `files` | array | Current full set of recorded file paths for the managed root. Absence is not permission to act. |
| `files[].path` | string | Managed-root-relative path, not a URL. |
| `files[].sha256` | string | Lowercase hex SHA-256 of file bytes. When unavailable or not yet settled, this is the last recorded identity; do not act on an `archive` entry. |
| `files[].sizeBytes` | nonnegative integer | File bytes associated with the reported identity. |
| `files[].status` | string | Exactly one of the three states defined below. |
| `files[].reason` | string | Descriptive decision reason; not authorization. |
| `files[].imageIds` | string array | Registered session image IDs. |
| `files[].contextTrimmed` | boolean | All linked IDs were omitted by lifecycle trimming from the last issued request for a valid active registration at settlement. Budget-only omissions do not count. False when this cannot be established. |

| Status | Consumer meaning |
| --- | --- |
| `archive` | Retain the local file; this is the conservative default. |
| `delete` | Candidate for local reclamation after consumer-side checks. Nothing has been deleted. |
| `upload` | Request authorized upload; keep the local copy until upload verification and all other retention requirements are satisfied. Nothing has been uploaded. |

Current reasons include `registered`, `explicit-delete`, `explicit-upload`, `trimmed-preview`, `awaiting-settlement`, `file-changed`, `file-unavailable`, `inactive-branch`, `inherited`, and `unconfirmed-registration`. Consumers must use `status`, `ready` and independent checks, not reason strings, for decisions.

## Lifecycle and concurrency

The extension replaces the JSON atomically, with a temporary file and short-lived `<session-id>.json.lock` writer lock in the manifest directory. Session start, agent start, new registration after settlement and branch navigation invalidate readiness; `agent_settled` publishes a new snapshot after retries, compaction, continuations and the final model response. Failed or aborted runs publish only conservative archive intents with `ready: false`. Registrations from unfinished or unsuccessful runs do not acquire deletion or upload permission in a later run unless explicitly registered again. Normal shutdown preserves an already settled snapshot. A crashed writer may leave the lock; do not consume that snapshot until an operator has confirmed no writer remains and the lock has been resolved.

Use one active writer per session and manifest directory. Revision checks refuse overwrites by stale writers; they are not a substitute for integration-level coordination. A resumed session recomputes from its registration records. A fork uses its own session ID and inherits only records in its inherited history, retaining them until explicitly re-registered; registrations on an inactive branch of the same session protect their files. Changing the managed root requires registration in the new root.

Coordinate with the program running Pi to ensure no session can start work or use an affected file during disposition. In particular, a previously ready snapshot can be stale if a run fails to publish, the extension is disabled, or the configuration changes. Require a fresh revision from the completed run, current configuration and a quiescent work environment. Fail closed on missing, malformed, incompatible, locked or stale snapshots.

When multiple sessions reference a file, use the managed environment, normalized path and file identity to reconcile all relevant sessions, including resumable ones. Any `archive` requirement pins the local file. Upload requests can still be fulfilled, but local removal is permitted only after all relevant sessions allow reclamation and any requested upload has been verified. An absent or unknown session cannot grant deletion permission.

## Minimal independent reader

The following is a read-only example (Node.js 22+). Run it after a settled run, while your integration guarantees no active file access. Pass the revision observed before that run (or zero for the initial run) and the expected session ID. It lists intents; it deliberately performs **no** file dispositions.

```sh
node --input-type=module - /absolute/path/to/session-manifests my-session 0 <<'JS'
import { readFile, access } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";

const [directory, sessionId, previousRevision] = process.argv.slice(2);
assert(/^[a-zA-Z0-9_-]+$/.test(sessionId));
assert(Number.isSafeInteger(Number(previousRevision)) && Number(previousRevision) >= 0);
const path = join(directory, sessionId + ".json");
const unlocked = async () => {
  try { await access(path + ".lock"); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  throw new Error("Manifest writer is active or needs recovery");
};
await unlocked();
const manifest = JSON.parse(await readFile(path, "utf8"));
await unlocked();
assert(manifest.schemaVersion === 1 && manifest.sessionId === sessionId);
assert(manifest.ready === true && Number.isSafeInteger(manifest.revision));
assert(manifest.revision > Number(previousRevision));
assert(Array.isArray(manifest.files));
for (const file of manifest.files) {
  assert(["archive", "delete", "upload"].includes(file.status));
  assert(typeof file.path === "string" && /^[a-f0-9]{64}$/.test(file.sha256));
  assert(Number.isSafeInteger(file.sizeBytes) && file.sizeBytes >= 0);
  console.log(file.status, file.sizeBytes, file.path);
}
JS
```

Before an authorized consumer physically modifies any file, validate its full schema, path containment, absence of symlink escapes, current size and SHA-256, and all cross-session and activity requirements. The example is only a listing utility, not a cleanup implementation. Upload destinations and access controls are owned by the consumer and must never be derived from arbitrary manifest content. Record action outcomes separately; retry failed uploads without removing their local copies.

## Scope and limitations

The extension writes only its manifest metadata and append-only registration records. It does not remove, move, compress, or upload registered files, and does not modify existing Pi session image blocks. Image recall still returns the image stored in the current session branch; it cannot reconstruct the original file after Pi has resized it.

A sandbox can use the manifest to decide what to exclude from its disk snapshot, but disk space is not saved until a separate consumer safely acts. Ordinary non-sandbox consumers use the same file interface. The extension does not reduce the size of persistent Base64 session history through this feature. The documented SDK workflow is covered by a real Pi 1.6.0 local HTTP integration test; external upload backends, sandbox snapshot behavior and other Pi versions are not verified.
