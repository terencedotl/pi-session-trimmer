import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";

export const RECALL_TOOL = "recall_context_image";
export const PREVIEW_GROUP_DETAIL = "imageContextTrimmerPreviewGroup";
export const READ_PREVIEW_DIR_DETAIL = "imageContextTrimmerReadPreviewDir";

export function isPreviewPath(path: unknown): path is string {
  return typeof path === "string" && path.length > 0 && path === path.trim() &&
    !/^[~@]|^file:\/\/|[\x00-\x1f\x7f\u00a0\u2000-\u200a\u202f\u205f\u3000]/.test(path);
}

export function resolvePreviewPath(cwd: string, path: unknown): string | undefined {
  return isPreviewPath(path) ? resolve(cwd, path) : undefined;
}

/** Windows compares case-insensitively; every other platform compares exact code units. */
function fold(path: string): string {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

/** Whether `path` is a file anywhere below `dir`; false for the directory itself and for `/a/bc` vs `/a/b`. */
export function isWithinDir(dir: string, path: string): boolean {
  const rel = relative(fold(dir), fold(path));
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

/** The most specific configured directory containing `path`, if any. */
export function matchPreviewDir(dirs: readonly string[], path: string): string | undefined {
  let matched: string | undefined;
  for (const dir of dirs) {
    if (!isWithinDir(dir, path)) continue;
    if (matched === undefined || dir.length > matched.length) matched = dir;
  }
  return matched;
}

function previewGroup(message: AgentMessage, tools: readonly string[], readDirs: readonly string[]): string | undefined {
  if (message.role !== "toolResult" || message.isError || message.toolName === RECALL_TOOL) return undefined;
  const details = message.details as Record<string, unknown> | undefined;
  if (message.toolName === "read") {
    const dir = details?.[READ_PREVIEW_DIR_DETAIL];
    return typeof dir === "string" && readDirs.includes(dir) ? JSON.stringify(["read-dir", dir]) : undefined;
  }
  if (!tools.includes(message.toolName)) return undefined;
  const group = details?.[PREVIEW_GROUP_DETAIL];
  if (group !== undefined && (typeof group !== "string" || !group.length || group !== group.trim())) return undefined;
  return JSON.stringify(["tool", message.toolName, group ?? null]);
}

const imageIds = new WeakMap<ImageContent, { mimeType: string; data: string; id: string }>();

export function imageId(image: ImageContent): string {
  const cached = imageIds.get(image);
  if (cached?.mimeType === image.mimeType && cached.data === image.data) return cached.id;
  const id = createHash("sha256").update(image.mimeType).update("\0").update(image.data).digest("hex");
  imageIds.set(image, { mimeType: image.mimeType, data: image.data, id });
  return id;
}

function imageBlocks(message: AgentMessage): (ImageContent | TextContent)[] | undefined {
  if (message.role === "user" || message.role === "toolResult") {
    return Array.isArray(message.content) ? message.content : undefined;
  }
  return undefined;
}

export function findImage(messages: readonly AgentMessage[], id: string): ImageContent | undefined {
  for (const message of messages) {
    for (const block of imageBlocks(message) ?? []) {
      if (block.type === "image" && imageId(block) === id) return block;
    }
  }
  return undefined;
}

export function supportsProjection(model: { api: string; baseUrl: string; compat?: unknown }, codexTransport?: "sse"): boolean {
  if (model.api === "anthropic-messages") {
    const compat = model.compat;
    const threads = typeof compat === "object" && compat !== null && "supportsMessageThreads" in compat
      ? compat.supportsMessageThreads : undefined;
    return !(typeof threads === "boolean" ? threads : model.baseUrl.includes("api.anthropic.com"));
  }
  return model.api === "openai-completions" || model.api === "openai-responses" || (model.api === "openai-codex-responses" && codexTransport === "sse");
}

/** Index original session blocks so Pi's request-time clones reuse their cached hashes. */
export function indexSourceImages(messages: readonly AgentMessage[]) {
  const images = new Map<string, Map<string, ImageContent>>();
  for (const message of messages) {
    for (const block of imageBlocks(message) ?? []) {
      if (block.type !== "image") continue;
      let byData = images.get(block.mimeType);
      if (!byData) images.set(block.mimeType, byData = new Map());
      if (!byData.has(block.data)) byData.set(block.data, block);
    }
  }
  return (image: ImageContent): string | undefined => {
    const source = images.get(image.mimeType)?.get(image.data);
    return source ? imageId(source) : undefined;
  };
}

function retiredPreviews(messages: AgentMessage[], start: number, identify: (image: ImageContent) => string | undefined, tools: readonly string[], readDirs: readonly string[]) {
  if (!tools.length && !readDirs.length) return () => false;
  const latest = new Map<string, { generation: number; ids: Set<string> }>();
  const generations = new Map<number, { generation: number; group: string }>();
  let generation = 0;
  for (let i = start; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === "assistant" && (message.stopReason === "stop" || message.stopReason === "toolUse")) generation++;
    const group = previewGroup(message, tools, readDirs);
    if (group === undefined) continue;
    const ids = (imageBlocks(message) ?? []).flatMap(block => block.type === "image" ? identify(block) ?? [] : []);
    if (!ids.length) continue;
    generations.set(i, { generation, group });
    let batch = latest.get(group);
    // Parallel results share a generation; failed responses do not advance it.
    if (batch?.generation !== generation) latest.set(group, batch = { generation, ids: new Set() });
    for (const id of ids) batch.ids.add(id);
  }
  return (i: number, id: string) => {
    const at = generations.get(i);
    const batch = at ? latest.get(at.group) : undefined;
    return at !== undefined && batch !== undefined && at.generation < batch.generation && !batch.ids.has(id);
  };
}

export function projectImages(messages: AgentMessage[], recoverable: (id: string) => boolean, identify: (image: ImageContent) => string | undefined = imageId, shouldReplace: (messageIndex: number, blockIndex: number, active: boolean, mandatory: boolean) => boolean = () => true, replaceableImageTools: readonly string[] = [], replaceableReadDirs: readonly string[] = []) {
  let completedThrough = -1;
  let pendingStop = -1;
  // Tool calls do not prove the model has finished using the visual evidence.
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === "assistant") pendingStop = message.stopReason === "stop" ? i : -1;
    else if (message.role === "user") {
      if (pendingStop !== -1) completedThrough = pendingStop;
      pendingStop = -1;
    }
  }
  let omittedImages = 0;
  let omittedBase64Bytes = 0;
  const result = messages.slice();
  const includedImages = new Set<string>();
  const activeImages = new Set<string>();
  const isRetired = retiredPreviews(messages, completedThrough + 1, identify, replaceableImageTools, replaceableReadDirs);
  for (let i = completedThrough + 1; i < messages.length; i++) {
    for (const block of imageBlocks(messages[i]) ?? []) {
      if (block.type === "image") {
        const id = identify(block);
        if (id) activeImages.add(id);
      }
    }
  }

  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role !== "user" && message.role !== "toolResult") continue;
    if (!Array.isArray(message.content)) continue;
    const content = message.content.map((block, j) => {
      if (block.type !== "image") return block;
      const id = identify(block);
      if (!id) return block;
      const active = i > completedThrough;
      const firstActive = active && !includedImages.has(id);
      if (firstActive && !isRetired(i, id)) {
        includedImages.add(id);
        return block;
      }
      // The same reference text remains valid when its first visible copy becomes historical.
      const text = `[Image reference ${id}. Use ${RECALL_TOOL} only if not visible.]`;
      const mandatory = active ? !firstActive : activeImages.has(id);
      if (block.data.length <= text.length || !recoverable(id) || !shouldReplace(i, j, active, mandatory)) {
        if (active) includedImages.add(id);
        return block;
      }
      omittedImages++;
      omittedBase64Bytes += block.data.length;
      return { type: "text" as const, text };
    });
    if (content.some((block, index) => block !== message.content[index])) {
      result[i] = { ...message, content };
    }
  }
  return { messages: result, omittedImages, omittedBase64Bytes };
}

export interface RequestImageBudget {
  /** Maximum retained images per request; undefined or 0 disables the count bound. */
  maxImages?: number;
  /** Maximum retained base64 bytes per request; undefined or 0 disables the byte bound. */
  maxBytes?: number;
  /** Remove whole count steps so one excess does not re-trigger on every request. */
  countQuantum?: number;
  /** Remove whole byte steps for the same reason. */
  byteQuantum?: number;
}

/** How many leading (oldest) occurrences one request must drop to fit both bounds. */
export function imageBudgetPrefix(lengths: readonly number[], budget: RequestImageBudget): number {
  const maxImages = budget.maxImages && budget.maxImages > 0 ? budget.maxImages : undefined;
  const maxBytes = budget.maxBytes && budget.maxBytes > 0 ? budget.maxBytes : undefined;
  if (maxImages === undefined && maxBytes === undefined) return 0;
  const total = lengths.reduce((sum, bytes) => sum + bytes, 0);
  const excessCount = maxImages === undefined ? 0 : Math.max(0, lengths.length - maxImages);
  const excessBytes = maxBytes === undefined ? 0 : Math.max(0, total - maxBytes);
  if (!excessCount && !excessBytes) return 0;
  const countStep = budget.countQuantum && budget.countQuantum > 0 ? budget.countQuantum : 1;
  const byteStep = budget.byteQuantum && budget.byteQuantum > 0 ? budget.byteQuantum : 1;
  const needCount = Math.ceil(excessCount / countStep) * countStep;
  const needBytes = Math.ceil(excessBytes / byteStep) * byteStep;
  let count = 0;
  let removed = 0;
  for (const bytes of lengths) {
    if (count >= needCount && removed >= needBytes) break;
    removed += bytes;
    count += 1;
  }
  return count;
}

/** Replace the oldest retained images until the request fits its configured bounds. */
export function applyImageBudget(messages: AgentMessage[], recoverable: (id: string) => boolean, identify: (image: ImageContent) => string | undefined, budget: RequestImageBudget) {
  const positions: { i: number; j: number; bytes: number }[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const blocks = imageBlocks(messages[i]);
    if (!blocks) continue;
    for (let j = 0; j < blocks.length; j += 1) {
      const block = blocks[j];
      if (block.type === "image") positions.push({ i, j, bytes: block.data.length });
    }
  }
  // Never strip the last image: a request that carries images keeps its newest evidence.
  const drop = Math.min(imageBudgetPrefix(positions.map(position => position.bytes), budget), Math.max(0, positions.length - 1));
  if (drop <= 0) return { messages, budgetImages: 0, budgetBytes: 0 };
  const result = messages.slice();
  let budgetImages = 0;
  let budgetBytes = 0;
  for (const position of positions.slice(0, drop)) {
    const blocks = imageBlocks(result[position.i]);
    if (!blocks) continue;
    const block = blocks[position.j];
    if (!block || block.type !== "image") continue;
    const id = identify(block);
    if (!id || !recoverable(id)) continue;
    const text = `[Image reference ${id}. Use ${RECALL_TOOL} only if not visible.]`;
    if (block.data.length <= text.length) continue;
    const content = blocks.slice();
    content[position.j] = { type: "text", text };
    result[position.i] = { ...result[position.i], content } as unknown as AgentMessage;
    budgetImages += 1;
    budgetBytes += block.data.length;
  }
  return { messages: result, budgetImages, budgetBytes };
}
