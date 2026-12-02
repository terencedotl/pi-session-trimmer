import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { imageId } from "./image-context.ts";

export const ARTIFACT_REGISTER_EVENT = "image-context-trimmer:register-artifact";
export const ARTIFACT_TOOL_DETAILS = "imageContextTrimmerArtifacts";
const ARTIFACT_ENTRY = "image-context-trimmer-artifact";
const ARTIFACT_CONFIRM_ENTRY = "image-context-trimmer-artifact-confirmed";
const SHA256 = /^[a-f0-9]{64}$/;
const SESSION_ID = /^[a-zA-Z0-9_-]+$/;

export type ArtifactStatus = "delete" | "archive" | "upload";
export interface ArtifactManifestConfig {
  root: string;
  directory: string;
  tools?: readonly string[];
}
export interface ArtifactRegistration {
  path: string;
  status?: ArtifactStatus;
  imageIds?: readonly string[];
  deleteWhenTrimmed?: boolean;
}
export interface ArtifactManifestFile {
  path: string;
  sha256: string;
  sizeBytes: number;
  status: ArtifactStatus;
  reason: string;
  imageIds: readonly string[];
  contextTrimmed: boolean;
}
export interface ArtifactManifest {
  schemaVersion: 1;
  sessionId: string;
  revision: number;
  updatedAt: string;
  ready: boolean;
  files: ArtifactManifestFile[];
}
type Registration = Required<ArtifactRegistration> & Pick<ArtifactManifestFile, "sha256" | "sizeBytes"> & { registeredSessionId: string; registeredRoot: string };

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const isStatus = (status: unknown): status is ArtifactStatus => status === "archive" || status === "delete" || status === "upload";
const isId = (id: unknown): id is string => typeof id === "string" && SHA256.test(id);
const safePath = (path: unknown): path is string => typeof path === "string" && path.length > 0 &&
  !/[\\:\0]/.test(path) && path.split("/").every(part => part.length > 0 && part !== "." && part !== "..");
const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
};
const missing = (error: unknown) => object(error)?.code === "ENOENT";

export function parseArtifactConfig(value: unknown): ArtifactManifestConfig | undefined {
  if (value === undefined || value === false) return undefined;
  const data = object(value);
  if (!data || typeof data.root !== "string" || !isAbsolute(data.root) ||
      typeof data.directory !== "string" || !isAbsolute(data.directory) ||
      (data.tools !== undefined && (!Array.isArray(data.tools) || !data.tools.every(name => typeof name === "string" && name.length > 0 && name.trim() === name)))) {
    throw new Error("artifactManifest requires absolute root and directory paths and optional exact tool names.");
  }
  return { root: data.root, directory: data.directory, tools: data.tools as string[] | undefined };
}

function parseRegistration(value: unknown): Required<ArtifactRegistration> {
  const data = object(value);
  if (!data || !safePath(data.path) || (data.status !== undefined && !isStatus(data.status)) ||
      (data.imageIds !== undefined && (!Array.isArray(data.imageIds) || !data.imageIds.every(isId))) ||
      (data.deleteWhenTrimmed !== undefined && typeof data.deleteWhenTrimmed !== "boolean")) {
    throw new Error("Invalid artifact registration.");
  }
  const status = data.status ?? "archive";
  const imageIds = [...new Set((data.imageIds ?? []) as string[])];
  const deleteWhenTrimmed = data.deleteWhenTrimmed === true;
  if (deleteWhenTrimmed && (status !== "archive" || !imageIds.length)) throw new Error("deleteWhenTrimmed requires archive and explicit image IDs.");
  return { path: data.path, status, imageIds, deleteWhenTrimmed };
}

function parseStored(value: unknown): Registration {
  const registration = parseRegistration(value);
  const data = object(value)!;
  if (typeof data.registeredSessionId !== "string" || !SESSION_ID.test(data.registeredSessionId) || typeof data.registeredRoot !== "string" || !isAbsolute(data.registeredRoot) || !isId(data.sha256) || typeof data.sizeBytes !== "number" || !Number.isSafeInteger(data.sizeBytes) || data.sizeBytes < 0) throw new Error("Invalid recorded artifact identity.");
  return { ...registration, sha256: data.sha256, sizeBytes: data.sizeBytes, registeredSessionId: data.registeredSessionId, registeredRoot: data.registeredRoot };
}

function inspectFile(root: string, directory: string, path: string): Pick<Registration, "sha256" | "sizeBytes"> {
  const candidate = resolve(root, ...path.split("/"));
  if (!safePath(path) || !inside(root, candidate) || inside(directory, candidate) || realpathSync(candidate) !== candidate || !lstatSync(candidate).isFile()) {
    throw new Error("Artifact must be a regular file within the managed root, outside the manifest directory, without symlinks.");
  }
  const fd = openSync(candidate, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = fstatSync(fd);
    if (!before.isFile()) throw new Error("Artifact is not a regular file.");
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (let n = readSync(fd, buffer); n > 0; n = readSync(fd, buffer)) hash.update(buffer.subarray(0, n));
    const after = fstatSync(fd);
    const current = lstatSync(candidate);
    const same = (a: typeof before, b: typeof before) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
    if (!same(before, after) || !same(after, current) || realpathSync(candidate) !== candidate) throw new Error("Artifact changed during inspection.");
    return { sha256: hash.digest("hex"), sizeBytes: after.size };
  } finally { closeSync(fd); }
}

function readRevision(path: string, sessionId: string, schemaVersion: number): number {
  let data: unknown;
  try {
    if (!lstatSync(path).isFile() || realpathSync(path) !== path) throw new Error("Artifact manifest must be a regular file without symlinks.");
    data = JSON.parse(readFileSync(path, "utf8"));
  }
  catch (error) { if (missing(error)) return 0; throw error; }
  const record = object(data);
  if (record?.schemaVersion !== schemaVersion || record.sessionId !== sessionId || typeof record.revision !== "number" ||
      !Number.isSafeInteger(record.revision) || record.revision < 1 || record.revision >= Number.MAX_SAFE_INTEGER || typeof record.ready !== "boolean" || (schemaVersion === 1 ? !Array.isArray(record.files) : !Array.isArray(record.persistPaths) || !Array.isArray(record.uploadPaths))) {
    throw new Error("Invalid or incompatible artifact manifest.");
  }
  return record.revision;
}

export function writeSnapshot<T extends { schemaVersion: number; sessionId: string; revision: number; ready: boolean }>(path: string, snapshot: T, expected?: number): number {
  const lock = path + ".lock";
  const fd = openSync(lock, "wx", 0o600);
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    const revision = readRevision(path, snapshot.sessionId, snapshot.schemaVersion);
    if (expected !== undefined && revision !== expected) throw new Error("Artifact manifest was changed by another writer.");
    snapshot.revision = revision + 1;
    writeFileSync(temp, JSON.stringify(snapshot, null, 2) + "\n", { flag: "wx", mode: 0o600, flush: true });
    renameSync(temp, path);
    return snapshot.revision;
  } finally {
    try { unlinkSync(temp); } catch (error) { if (!missing(error)) throw error; }
    finally { closeSync(fd); unlinkSync(lock); }
  }
}

function imagesIn(messages: readonly AgentMessage[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if ((message.role !== "user" && message.role !== "toolResult") || !Array.isArray(message.content)) continue;
    for (const block of message.content) if (block.type === "image") ids.add(imageId(block));
  }
  return ids;
}

export function trackArtifacts(pi: ExtensionAPI, getConfig: () => ArtifactManifestConfig | undefined) {
  let active: { ctx: ExtensionContext; sessionId: string; config: ArtifactManifestConfig; root: string; directory: string; path: string; revision?: number; ready: boolean } | undefined;
  let pending = new Set<string>();
  let omitted = new Set<string>();
  let outcome = false;
  let successfulStop = false;
  let pendingRegistrations = new Set<string>();

  const warn = (ctx: ExtensionContext, error: unknown) => ctx.ui.notify("Artifact manifest: " + (error instanceof Error ? error.message : String(error)), "warning");
  const publish = (ready: boolean) => {
    if (!active) return;
    const { ctx, sessionId, root, directory, path } = active;
    try {
      if (ctx.sessionManager.getSessionId() !== sessionId) throw new Error("Artifact manifest session changed before publication.");
      const branch = new Set(ctx.sessionManager.getBranch().map(entry => entry.id));
      const records = new Map<string, { id: string; registration: Registration; activeBranch: boolean }[]>();
      const confirmed = new Set<string>();
      for (const entry of ctx.sessionManager.getEntries()) {
        if (entry.type === "custom" && entry.customType === ARTIFACT_CONFIRM_ENTRY && branch.has(entry.id)) {
          const data = object(entry.data);
          if (data?.sessionId === sessionId && data.root === root && Array.isArray(data.ids)) {
            for (const id of data.ids) if (typeof id === "string") confirmed.add(id);
          }
        }
        if (entry.type !== "custom" || entry.customType !== ARTIFACT_ENTRY) continue;
        const registration = parseStored(entry.data);
        if (registration.registeredRoot !== root) continue;
        const items = records.get(registration.path) ?? [];
        items.push({ id: entry.id, registration, activeBranch: branch.has(entry.id) });
        records.set(registration.path, items);
      }
      const files: ArtifactManifestFile[] = [];
      for (const [file, items] of records) {
        const last = items.at(-1)!.registration;
        let identity = { sha256: last.sha256, sizeBytes: last.sizeBytes };
        let status: ArtifactStatus = "archive";
        let reason = ready ? "registered" : "awaiting-settlement";
        let imageIds = last.imageIds;
        let contextTrimmed = false;
        if (ready) {
          try {
            identity = inspectFile(root, directory, file);
            const currentEntry = items.filter(item => item.activeBranch).at(-1);
            const current = currentEntry?.registration;
            if (last.sha256 !== identity.sha256 || last.sizeBytes !== identity.sizeBytes) reason = "file-changed";
            else if (!current || items.some(item => !item.activeBranch)) reason = "inactive-branch";
            else if (current.registeredSessionId !== sessionId) reason = "inherited";
            else if (!confirmed.has(currentEntry!.id)) reason = "unconfirmed-registration";
            else {
              imageIds = current.imageIds;
              contextTrimmed = imageIds.length > 0 && imageIds.every(id => omitted.has(id));
              status = current.status === "archive" && current.deleteWhenTrimmed && contextTrimmed ? "delete" : current.status;
              reason = status === "delete" ? (current.deleteWhenTrimmed ? "trimmed-preview" : "explicit-delete") : status === "upload" ? "explicit-upload" : "registered";
            }
          } catch { reason = "file-unavailable"; }
        }
        files.push({ path: file, ...identity, status, reason, imageIds, contextTrimmed });
      }
      active.revision = writeSnapshot(path, { schemaVersion: 1, sessionId, revision: 0, updatedAt: new Date().toISOString(), ready, files }, active.revision);
      active.ready = ready;
    } catch (error) {
      warn(ctx, error);
      active = undefined;
    }
  };
  const register = (value: unknown, failed = false) => {
    if (!active) return;
    const { ctx, sessionId, root, directory } = active;
    try {
      if (ctx.sessionManager.getSessionId() !== sessionId) throw new Error("Artifact registration session changed.");
      const registration = parseRegistration(value);
      if (active.ready) publish(false);
      if (!active) return;
      const identity = inspectFile(root, directory, registration.path);
      pi.appendEntry<Registration>(ARTIFACT_ENTRY, { ...registration, ...identity, registeredSessionId: sessionId, registeredRoot: root, ...(failed ? { status: "archive", deleteWhenTrimmed: false } : {}) });
      const id = ctx.sessionManager.getLeafId();
      if (id) pendingRegistrations.add(id);
    } catch (error) { warn(ctx, error); }
  };

  pi.on("session_start", (_event, ctx) => {
    active = undefined;
    pendingRegistrations = new Set();
    const config = getConfig();
    if (!config) return;
    try {
      const sessionId = ctx.sessionManager.getSessionId();
      if (!SESSION_ID.test(sessionId)) throw new Error("Invalid session ID.");
      const root = realpathSync(config.root);
      if (!lstatSync(root).isDirectory()) throw new Error("Artifact root must be a directory.");
      mkdirSync(config.directory, { recursive: true, mode: 0o700 });
      const directory = realpathSync(config.directory);
      if (inside(directory, root)) throw new Error("Artifact manifest directory cannot contain the managed root.");
      active = { ctx, sessionId, config, root, directory, path: join(directory, sessionId + ".json"), ready: false };
      pending = new Set(); omitted = new Set(); outcome = false; successfulStop = false;
      publish(false);
    } catch (error) { warn(ctx, error); }
  });
  pi.events.on(ARTIFACT_REGISTER_EVENT, value => {
    const record = object(value);
    if (active && record?.sessionId === active.sessionId) register(value);
  });
  pi.on("agent_start", () => { pending = new Set(); omitted = new Set(); outcome = false; successfulStop = false; publish(false); });
  pi.on("tool_result", event => {
    if (!active?.config.tools?.includes(event.toolName)) return;
    const values = object(event.details)?.[ARTIFACT_TOOL_DETAILS];
    if (!Array.isArray(values)) return;
    const ids = new Set(event.content.flatMap(block => block.type === "image" ? [imageId(block)] : []));
    for (const value of values) {
      const data = object(value);
      const unmatched = data?.deleteWhenTrimmed === true && Array.isArray(data.imageIds) && data.imageIds.some(id => !ids.has(id));
      register(value, event.isError || unmatched);
    }
  });
  pi.on("before_provider_request", () => { omitted = pending; });
  pi.on("turn_end", event => { successfulStop = event.message.role === "assistant" && event.message.stopReason === "stop"; });
  pi.on("agent_before_settle", event => { outcome = event.outcome === "completed"; });
  pi.on("agent_settled", event => {
    let ready = outcome && successfulStop && !event.aborted;
    if (active && ready && pendingRegistrations.size) {
      try {
        pi.appendEntry(ARTIFACT_CONFIRM_ENTRY, { sessionId: active.sessionId, root: active.root, ids: [...pendingRegistrations] });
      } catch (error) { warn(active.ctx, error); ready = false; }
    }
    pendingRegistrations.clear();
    publish(ready);
  });
  pi.on("session_tree", () => { pendingRegistrations.clear(); pending = new Set(); omitted = new Set(); outcome = false; successfulStop = false; publish(false); });
  pi.on("session_shutdown", () => { pendingRegistrations.clear(); if (active && !active.ready) publish(false); active = undefined; });

  return {
    projected(raw: readonly AgentMessage[], projected?: readonly AgentMessage[]) {
      if (!active) return;
      pending = new Set();
      if (!projected) return;
      const visible = imagesIn(projected);
      for (const id of imagesIn(raw)) if (!visible.has(id)) pending.add(id);
    },
  };
}
