import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { writeSnapshot } from "./artifact-manifest.ts";

export const PATH_TOOL = "trimmer_update_artifact_paths";
const PATH_ENTRY = "image-context-trimmer-paths";
const SESSION_ID = /^[a-zA-Z0-9_-]+$/;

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
}

/**
 * How a base becomes a workspace. `root` uses the base directory itself: artifacts.json and previews/ sit
 * beside the files written there, which is what a project directory or a mounted sandbox workspace wants.
 * `sessions` nests `<session-id>/workspace` below the base and is kept for SDK hosts that already place the
 * base that way.
 */
export type WorkspaceLayout = "sessions" | "root";

const emptyPaths = (): ArtifactPaths => ({ persistPaths: [], uploadPaths: [] });
const unique = (paths: string[]) => [...new Set(paths)].sort();

/**
 * Ensure `path` is a directory. An existing base may legitimately be a symlink, a Windows 8.3 short name,
 * or a mount point, so only directories this module creates itself are required to survive realpath
 * canonicalization; containment is instead enforced per artifact path by inspectPath.
 */
function directory(path: string, created = false): string {
  mkdirSync(path, { mode: 0o700, recursive: true });
  if (!lstatSync(path).isDirectory()) throw new Error("Workspace path is not a directory.");
  if (created && realpathSync(path) !== path) throw new Error("Workspace directory is aliased or outside its session.");
  return path;
}

const child = (parent: string, name: string) => directory(join(parent, name), true);

export function createWorkspace(base: string, sessionId: string, layout: WorkspaceLayout = "root"): SessionWorkspace {
  if (!SESSION_ID.test(sessionId)) throw new Error("Invalid session ID.");
  if (layout === "root") {
    // The base is the workspace root; artifacts.json and previews/ live directly in it.
    const root = directory(base);
    return { sessionId, directory: root, root, previews: child(root, "previews") };
  }
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const session = child(realpathSync(base), sessionId);
  const root = child(session, "workspace");
  return { sessionId, directory: session, root, previews: child(root, "previews") };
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
  const candidate = join(root, ...normalized.split("/"));
  // The root may be a symlink or a Windows short name; what must not alias is the artifact path itself,
  // and it must stay below the root once both are canonicalized.
  if (realpathSync(candidate) !== candidate || relative(realpathSync(root), candidate).split(sep).join("/") !== normalized) {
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

export function trackWorkspace(pi: ExtensionAPI, getBase: (ctx: ExtensionContext) => { base: string; layout: WorkspaceLayout }, useWorkspace: () => boolean, usePaths: () => boolean) {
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
      active.revision = writeSnapshot(join(workspace.directory, "artifacts.json"), manifest, active.revision);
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
      const { base, layout } = getBase(ctx);
      const workspace = createWorkspace(base, ctx.sessionManager.getSessionId(), layout);
      active = { ctx, workspace, ready: false, usable: true };
      // Invalidate an existing ready snapshot even if restoring the session records fails.
      publish(false);
      load();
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
      if (!active || !usePaths() || !active.usable || !pi.getActiveTools().includes(PATH_TOOL)) return "";
      return `Use ${JSON.stringify(active.workspace.root)} for session-generated artifacts. Organize build inputs, editable sources, outputs and disposable drafts in separate subdirectories as needed. The host may persist only paths listed by ${PATH_TOOL} after a successful confirmed task. Keep user inputs and external project files under their existing host policy. Add required paths as you work; list deliverables separately for upload. Confirm both lists after all artifact operations when you want the host to use them. For unrelated tasks, no confirmation is needed. Unconfirmed runs preserve the workspace. Call the tool without changes to inspect the current lists.`;
    },
  };
}
