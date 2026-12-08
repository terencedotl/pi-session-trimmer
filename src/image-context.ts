import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";

export const RECALL_TOOL = "recall_context_image";
export const PREVIEW_GROUP_DETAIL = "imageContextTrimmerReplaceablePreviewGroup";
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
  return rel.length > 0 && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Identify a declared view by its first-level directory under the session preview root. */
export function matchPreviewDir(root: string, path: string): string | undefined {
  if (!isWithinDir(root, path)) return undefined;
  const parts = relative(root, path).split(sep);
  if (parts.length < 2) return undefined;
  const group = join(root, parts[0]);
  try {
    const realGroup = realpathSync(group);
    if (fold(realGroup) !== fold(join(realpathSync(root), basename(group)))) return undefined;
    return isWithinDir(realGroup, realpathSync(path)) ? group : undefined;
  } catch { return undefined; }
}

function previewGroup(message: AgentMessage, readPreviewRoot?: string): string | undefined {
  if (message.role !== "toolResult" || message.isError || message.toolName === RECALL_TOOL) return undefined;
  const details = message.details as Record<string, unknown> | undefined;
  if (message.toolName === "read") {
    const dir = details?.[READ_PREVIEW_DIR_DETAIL];
    return readPreviewRoot && typeof dir === "string" && isWithinDir(readPreviewRoot, dir) &&
      fold(dir) === fold(join(readPreviewRoot, basename(dir))) ? JSON.stringify(["read-dir", fold(dir)]) : undefined;
  }
  const group = details?.[PREVIEW_GROUP_DETAIL];
  return typeof group === "string" && group.length > 0 && group === group.trim() ? JSON.stringify(["tool", message.toolName, group]) : undefined;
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

function retiredPreviews(messages: AgentMessage[], start: number, identify: (image: ImageContent) => string | undefined, readPreviewRoot?: string) {
  const latest = new Map<string, { generation: number; ids: Set<string> }>();
  const generations = new Map<number, { generation: number; group: string }>();
  let generation = 0;
  for (let i = start; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === "assistant" && (message.stopReason === "stop" || message.stopReason === "toolUse")) generation++;
    const group = previewGroup(message, readPreviewRoot);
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

function activeTaskStart(messages: AgentMessage[]): number {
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
  return completedThrough + 1;
}

const imageReference = (id: string) => `[Image reference ${id}. Use ${RECALL_TOOL} only if not visible.]`;

export interface PreviewUsage {
  results: { key: string; group?: string; images: number }[];
  replacedGroups: Set<string>;
}

export function projectImages(messages: AgentMessage[], recoverable: (id: string) => boolean, identify: (image: ImageContent) => string | undefined = imageId, shouldReplace: (messageIndex: number, blockIndex: number, active: boolean, mandatory: boolean) => boolean = () => true, readPreviewRoot?: string, rotatePreviews = true) {
  let omittedImages = 0;
  let omittedBase64Bytes = 0;
  const result = messages.slice();
  const previewUsage: PreviewUsage = { results: [], replacedGroups: new Set() };
  if (!messages.some(message => imageBlocks(message)?.some(block => block.type === "image"))) return { messages: result, omittedImages, omittedBase64Bytes, previewUsage };
  const completedThrough = activeTaskStart(messages) - 1;
  const includedImages = new Set<string>();
  const activeImages = new Set<string>();
  const isRetired = retiredPreviews(messages, completedThrough + 1, identify, readPreviewRoot);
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
    const active = i > completedThrough;
    const observe = active && message.role === "toolResult" && !message.isError && message.toolName !== RECALL_TOOL;
    const group = observe ? previewGroup(message, readPreviewRoot) : undefined;
    let observedImages = 0;
    const content = message.content.map((block, j) => {
      if (block.type !== "image") return block;
      if (observe) observedImages++;
      const id = identify(block);
      if (!id) return block;
      const firstActive = active && !includedImages.has(id);
      // Retirement is always evaluated so preview statistics stay truthful. Rotation decides whether a
      // retired image loses its visible copy; the request budget keeps its own view of the same predicate.
      const retired = firstActive && isRetired(i, id);
      if (firstActive && (!retired || !rotatePreviews)) {
        includedImages.add(id);
        return block;
      }
      // The same reference text remains valid when its first visible copy becomes historical.
      const text = imageReference(id);
      const mandatory = active ? !firstActive : activeImages.has(id);
      if (block.data.length <= text.length || !recoverable(id) || !shouldReplace(i, j, active, mandatory)) {
        if (active) includedImages.add(id);
        return block;
      }
      omittedImages++;
      omittedBase64Bytes += block.data.length;
      if (retired && rotatePreviews && group) previewUsage.replacedGroups.add(group);
      return { type: "text" as const, text };
    });
    if (observedImages && message.role === "toolResult") {
      previewUsage.results.push({ key: JSON.stringify([message.toolCallId, message.timestamp]), group, images: observedImages });
    }
    if (content.some((block, index) => block !== message.content[index])) {
      result[i] = { ...message, content };
    }
  }
  return { messages: result, omittedImages, omittedBase64Bytes, previewUsage };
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
export function imageBudgetPrefix(lengths: readonly number[], budget: RequestImageBudget, totalCount = lengths.length, totalBytes = lengths.reduce((sum, bytes) => sum + bytes, 0)): number {
  const maxImages = budget.maxImages && budget.maxImages > 0 ? budget.maxImages : undefined;
  const maxBytes = budget.maxBytes && budget.maxBytes > 0 ? budget.maxBytes : undefined;
  if (maxImages === undefined && maxBytes === undefined) return 0;
  const excessCount = maxImages === undefined ? 0 : Math.max(0, totalCount - maxImages);
  const excessBytes = maxBytes === undefined ? 0 : Math.max(0, totalBytes - maxBytes);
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

/**
 * Prefer the configured budget, but never evict protected or unrecoverable evidence.
 *
 * Protection is scoped to the current task, meaning every message after activeTaskStart. User attachments,
 * recall results, failed results and results no assistant turn has answered yet are never replaced while
 * that task runs. Once an assistant turn completes and the user starts a new task, evidence from the
 * finished task leaves the protected set: it still counts toward the budget and may become a reference, so
 * the context stops growing without losing recall. Unrecoverable images stay in place regardless of age.
 */
export function applyImageBudget(messages: AgentMessage[], recoverable: (id: string) => boolean, identify: (image: ImageContent) => string | undefined, budget: RequestImageBudget, options: {
  raw?: AgentMessage[];
  previous?: ReadonlyMap<string, string>;
  readPreviewRoot?: string;
} = {}) {
  let result = messages;
  let budgetImages = 0, budgetBytes = 0;
  const offloaded = new Map<string, string>();
  if (!budget.maxImages && !budget.maxBytes) return { messages, budgetImages, budgetBytes, budgetExceeded: false, offloaded };
  const raw = options.raw ?? messages;
  const start = activeTaskStart(raw);
  let lastProcessed = start - 1;
  for (let i = start; i < raw.length; i++) {
    const message = raw[i];
    if (message.role === "assistant" && (message.stopReason === "stop" || message.stopReason === "toolUse")) lastProcessed = i;
  }
  const isRetired = retiredPreviews(raw, start, identify, options.readPreviewRoot);
  const protectedIds = new Set<string>();
  // Current-task evidence: plain user attachments, explicit recall, failures, and results no assistant turn
  // has answered yet. Everything from finished tasks is deliberately absent so budgets can reclaim it.
  for (let i = start; i < raw.length; i++) {
    const message = raw[i];
    const protect = message.role === "user" || (message.role === "toolResult" && (message.toolName === RECALL_TOOL || message.isError || i > lastProcessed));
    const group = previewGroup(message, options.readPreviewRoot);
    if (!protect && group === undefined) continue;
    for (const block of imageBlocks(message) ?? []) {
      if (block.type !== "image") continue;
      const id = identify(block);
      if (id && (protect || !isRetired(i, id))) protectedIds.add(id);
    }
  }
  // Every image in the request counts toward the budget, including protected ones: a bound that protected
  // evidence alone exceeds is reported through budgetExceeded instead of being enforced by eviction.
  const positions: { i: number; j: number; block: ImageContent }[] = [];
  let remainingBytes = 0;
  for (let i = 0; i < messages.length; i++) {
    const blocks = imageBlocks(messages[i]) ?? [];
    for (let j = 0; j < blocks.length; j++) {
      const block = blocks[j];
      if (block.type !== "image") continue;
      positions.push({ i, j, block });
      remainingBytes += block.data.length;
    }
  }
  let remainingCount = positions.length;
  const exceeds = () => (budget.maxImages !== undefined && budget.maxImages > 0 && remainingCount > budget.maxImages) ||
    (budget.maxBytes !== undefined && budget.maxBytes > 0 && remainingBytes > budget.maxBytes);
  if (!exceeds() && !options.previous?.size) return { messages, budgetImages, budgetBytes, budgetExceeded: false, offloaded };
  const candidates = positions.slice(0, -1).flatMap(position => {
    const id = identify(position.block);
    if (!id || protectedIds.has(id) || !recoverable(id)) return [];
    const text = imageReference(id);
    return position.block.data.length > text.length ? [{ ...position, id, text, key: `${position.i}:${position.j}` }] : [];
  });
  const replace = ({ i, j, block, id, text, key }: typeof candidates[number]) => {
    if (result === messages) result = messages.slice();
    const message = result[i];
    if (message !== undefined && (message.role === "user" || message.role === "toolResult") && Array.isArray(message.content)) {
      if (message === messages[i]) result[i] = { ...message, content: message.content.slice() };
      imageBlocks(result[i])![j] = { type: "text", text };
      offloaded.set(key, id);
      remainingCount--;
      remainingBytes -= block.data.length;
      budgetImages++;
      budgetBytes += block.data.length;
    }
  };
  // Keep issued references stable between requests; explicit recall and pending evidence take priority.
  const eligible = candidates.filter(candidate => {
    if (options.previous?.get(candidate.key) !== candidate.id) return true;
    replace(candidate);
    return false;
  });
  const drop = imageBudgetPrefix(eligible.map(position => position.block.data.length), budget, remainingCount, remainingBytes);
  for (const candidate of eligible.slice(0, drop)) replace(candidate);
  return { messages: result, budgetImages, budgetBytes, budgetExceeded: exceeds(), offloaded };
}
