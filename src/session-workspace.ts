import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { writeSnapshot } from "./artifact-manifest.ts";
import { isValidSessionId } from "./session-id.ts";

export const PATH_TOOL = "trimmer_update_artifact_paths";
const PATH_ENTRY = "session-trimmer-sandbox-paths";
const SANDBOX_DIRECTORY = ".trimmer";
const MANIFEST = "artifacts.json";

export interface ArtifactPaths {
  persistPaths: string[];
  uploadPaths: string[];
}

export interface PathManifest extends ArtifactPaths {
  schemaVersion: 2;
  sessionId: string;
  revision: number;
  updatedAt: string;
  ready: boolean;
}

export interface SessionWorkspace {
  sessionId: string;
  directory: string;
  root: string;
  previews: string;
  sandboxMode: boolean;
}

const emptyPaths = (): ArtifactPaths => ({ persistPaths: [], uploadPaths: [] });
const unique = (paths: string[]) => [...new Set(paths)].sort();

function directory(parent: string, name: string): string {
  const path = join(parent, name);
  mkdirSync(path, { mode: 0o700, recursive: true });
  if (realpathSync(path) !== path || !lstatSync(path).isDirectory()) throw new Error("Workspace directory is aliased or outside its session.");
  return path;
}

export function createWorkspace(base: string, sessionId: string, sandboxMode = false): SessionWorkspace {
  if (!isValidSessionId(sessionId)) throw new Error("Invalid session ID.");
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const canonicalBase = realpathSync(base);
  if (!lstatSync(canonicalBase).isDirectory()) throw new Error("Workspace path is not a directory.");
  const intermediates = directory(canonicalBase, sandboxMode ? SANDBOX_DIRECTORY : sessionId);
  return { sessionId, directory: intermediates, root: sandboxMode ? canonicalBase : intermediates, previews: directory(intermediates, "previews"), sandboxMode };
}

function normalizePath(path: string): string {
  const normalized = path.endsWith("/") ? path.slice(0, -1) : path;
  if (!normalized || /[\\:\x00-\x1f\x7f]/.test(normalized) || normalized.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Use a workspace-relative file or directory path.");
  }
  return normalized;
}

export function inspectPath(root: string, path: string): string {
  const normalized = normalizePath(path);
  const manifest = SANDBOX_DIRECTORY + "/" + MANIFEST;
  if (normalized === SANDBOX_DIRECTORY || normalized === manifest || normalized.startsWith(manifest + ".")) throw new Error("Trimmer manifest metadata is not an artifact path.");
  const candidate = join(root, ...normalized.split("/"));
  if (relative(root, candidate).split(sep).join("/") !== normalized || realpathSync(candidate) !== candidate || realpathSync(root) !== root) {
    throw new Error("Artifact path must be within this workspace without symlinks.");
  }
  const stat = lstatSync(candidate);
  if (stat.isDirectory()) return normalized + "/";
  if (stat.isFile() && !path.endsWith("/")) return normalized;
  throw new Error("Artifact path must be an existing regular file or directory.");
}

const delta = Type.Object({ add: Type.Optional(Type.Array(Type.String())), remove: Type.Optional(Type.Array(Type.String())) });
const parameters = Type.Object({
  persist: Type.Optional(delta),
  upload: Type.Optional(delta),
  confirm: Type.Optional(Type.Boolean({ description: "Confirm both lists after finishing artifact writes for this task. An empty confirmed list requests no persistence within the managed workspace." })),
});

function updatePaths(root: string, previous: string[], change?: { add?: string[]; remove?: string[] }): string[] {
  if (!change) return previous.slice();
  const remove = new Set((change.remove ?? []).map(normalizePath));
  const add = (change.add ?? []).map(path => inspectPath(root, path));
  return unique([...previous.filter(path => !remove.has(normalizePath(path))), ...add]);
}

function recordedPaths(ctx: ExtensionContext, workspace: SessionWorkspace) {
  const branch = ctx.sessionManager.getBranch();
  const branchIds = new Set(branch.map(entry => entry.id));
  let current = emptyPaths();
  const protectedPaths: string[] = [];
  for (const entry of ctx.sessionManager.getEntries()) {
    if (entry.type !== "custom" || entry.customType !== PATH_ENTRY) continue;
    const data = entry.data as (ArtifactPaths & { sessionId: string; root: string }) | undefined;
    if (data?.sessionId !== workspace.sessionId || data.root !== workspace.root) continue;
    if (!Array.isArray(data.persistPaths) || !Array.isArray(data.uploadPaths) || ![...data.persistPaths, ...data.uploadPaths].every(path => typeof path === "string" && normalizePath(path))) throw new Error("Invalid recorded artifact paths.");
    if (!branchIds.has(entry.id)) protectedPaths.push(...data.persistPaths, ...data.uploadPaths);
  }
  for (const entry of branch) {
    if (entry.type !== "custom" || entry.customType !== PATH_ENTRY) continue;
    const data = entry.data as (ArtifactPaths & { sessionId: string; root: string }) | undefined;
    if (data?.sessionId === workspace.sessionId && data.root === workspace.root) current = { persistPaths: data.persistPaths.slice(), uploadPaths: data.uploadPaths.slice() };
  }
  return { current, protectedPaths };
}

export function trackWorkspace(pi: ExtensionAPI, getBase: () => { base: string; sandboxMode: boolean }, useWorkspace: () => boolean, usePaths: () => boolean) {
  let active: { ctx: ExtensionContext; workspace: SessionWorkspace; revision?: number; ready: boolean; usable: boolean } | undefined;
  let paths = emptyPaths();
  let protectedPaths: string[] = [];
  let confirmed = false, completed = false, stopped = false;

  const warn = (ctx: ExtensionContext, error: unknown) => ctx.ui.notify("Session workspace: " + (error instanceof Error ? error.message : String(error)), "warning");
  const publish = (ready: boolean) => {
    if (!active || !usePaths() || !active.usable) return;
    const { ctx, workspace } = active;
    const persistPaths = unique([...paths.persistPaths, ...protectedPaths]);
    const uploadPaths = unique(paths.uploadPaths);
    if (ready) {
      try {
        for (const path of [...persistPaths, ...uploadPaths]) if (inspectPath(workspace.root, path) !== path) throw new Error("Artifact path type changed.");
      } catch (error) { warn(ctx, error); ready = false; }
    }
    const manifest: PathManifest = { schemaVersion: 2, sessionId: workspace.sessionId, revision: 0, updatedAt: new Date().toISOString(), ready, persistPaths, uploadPaths };
    try {
      if (realpathSync(workspace.directory) !== workspace.directory) throw new Error("Session directory changed.");
      active.revision = writeSnapshot(join(workspace.directory, MANIFEST), manifest, active.revision);
      active.ready = ready;
    } catch (error) { active.usable = false; warn(ctx, error); }
  };
  const reset = () => { confirmed = false; completed = false; stopped = false; };
  const load = () => {
    if (!active || !usePaths()) return;
    try {
      ({ current: paths, protectedPaths } = recordedPaths(active.ctx, active.workspace));
    } catch (error) { warn(active.ctx, error); active.usable = false; }
  };

  pi.on("session_start", (_event, ctx) => {
    active = undefined;
    paths = emptyPaths(); protectedPaths = []; reset();
    if (!useWorkspace()) return;
    try {
      const { base, sandboxMode } = getBase();
      const workspace = createWorkspace(base, ctx.sessionManager.getSessionId(), sandboxMode);
      active = { ctx, workspace, ready: false, usable: true };
      // Invalidate an existing ready snapshot even if restoring the session records fails.
      publish(false);
      load();
      // A sandbox belongs to one session; do not group its previews after a failed claim.
      if (sandboxMode && !active.usable) active = undefined;
    } catch (error) { warn(ctx, error); }
  });
  pi.on("agent_start", () => { reset(); publish(false); });
  pi.on("tool_call", event => { if (event.toolName !== PATH_TOOL) confirmed = false; });
  pi.on("tool_result", event => { if (event.toolName !== PATH_TOOL || event.isError) confirmed = false; });
  pi.on("turn_end", event => { stopped = event.message.role === "assistant" && event.message.stopReason === "stop"; });
  pi.on("agent_before_settle", event => { completed = event.outcome === "completed"; });
  pi.on("agent_settled", event => { publish(confirmed && completed && stopped && !event.aborted); reset(); });
  pi.on("session_tree", () => { reset(); publish(false); load(); });
  pi.on("session_shutdown", () => { if (active && !active.ready) publish(false); active = undefined; reset(); });

  pi.registerTool({
    name: PATH_TOOL,
    defaultActive: usePaths(),
    exposure: "model-only",
    executionMode: "sequential",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    label: "Update artifact paths",
    description: "Manage workspace-relative persistence and upload path lists. Directories include all descendants. Add or remove paths independently. Omitted changes leave a list unchanged. Confirm after all task file operations; confirmation is a retention request, not permission to upload or delete.",
    parameters,
    async execute(_id, args, _signal, _update, ctx) {
      if (!active || !usePaths() || !active.usable || active.workspace.sessionId !== ctx.sessionManager.getSessionId()) throw new Error("Artifact path management is unavailable for this session.");
      if (active.ready) publish(false);
      if (!active.usable) throw new Error("Artifact manifest could not be invalidated.");
      confirmed = false;
      const { workspace } = active;
      const next = { persistPaths: updatePaths(workspace.root, paths.persistPaths, args.persist), uploadPaths: updatePaths(workspace.root, paths.uploadPaths, args.upload) };
      if (args.confirm) for (const path of [...next.persistPaths, ...next.uploadPaths]) if (inspectPath(workspace.root, path) !== path) throw new Error("Artifact path type changed.");
      if (args.persist || args.upload) {
        pi.appendEntry(PATH_ENTRY, { ...next, sessionId: workspace.sessionId, root: workspace.root });
        paths = next;
      }
      confirmed = args.confirm === true;
      return { content: [{ type: "text", text: JSON.stringify({ ...next, confirmed }) }], details: {} };
    },
  });
  return {
    get workspace() { return active?.workspace; },
    guidance() {
      if (!active || !active.usable) return "";
      const { workspace } = active;
      const intermediates = `Use ${JSON.stringify(workspace.directory)} for temporary drafts, build scripts and other intermediate files, not user-facing deliverables. Do not relocate existing project files or inputs.`;
      if (!workspace.sandboxMode) return `${intermediates} Save final output to the user-specified path or existing project location; otherwise use the current working directory.`;
      const sandbox = `Keep generated files, including final deliverables, within the sandbox workspace ${JSON.stringify(workspace.root)}. ${intermediates} Choose final output locations according to the user request and project conventions within that workspace; otherwise use the current working directory if it is inside the sandbox, or the sandbox root.`;
      if (!usePaths() || !pi.getActiveTools().includes(PATH_TOOL)) return sandbox;
      return `${sandbox} The host may apply persistence exclusions only within that workspace after a successfully confirmed task. Register required intermediate files and final deliverables relative to the sandbox workspace, and list files to upload independently using ${PATH_TOOL}. Never register the Trimmer manifest or its containing directory. Confirm both lists after all artifact operations. The host must preserve user and runtime files, authorize uploads, and retain unconfirmed workspaces. Call the tool without changes to inspect the current lists.`;

    },
  };
}
