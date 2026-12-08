import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { EntryRenderer } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { parseArtifactConfig, type ArtifactManifestConfig } from "./artifact-manifest.ts";
import { defaultCachePolicy, type CacheDecision, type CachePolicy } from "./cache-economics.ts";
import type { PreviewUsage } from "./image-context.ts";

export const STATS_ENTRY = "image-context-trimmer-statistics";
export type DisplayMode = "summary" | "off";
export interface TrimConfig extends CachePolicy { enabled: boolean; display: DisplayMode; measureRequestBytes: boolean; compactionGuard: boolean; maxRequestImages: number; maxRequestImageBytes: number; imageOffloadCountQuantum: number; imageOffloadByteQuantum: number; artifactManifest?: ArtifactManifestConfig; artifactPaths: boolean; trimTextResults: boolean; trimPreviewImages: boolean; workspaceBaseDir?: string; sandboxMode: boolean }
export const defaultConfig: TrimConfig = { enabled: true, display: "summary", measureRequestBytes: false, ...defaultCachePolicy, compactionGuard: false, artifactPaths: true, trimTextResults: false, trimPreviewImages: true, sandboxMode: false, maxRequestImages: 0, maxRequestImageBytes: 0, imageOffloadCountQuantum: 5, imageOffloadByteQuantum: 2_621_440 };

export function readTrimConfig(path: string): TrimConfig {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return { ...defaultConfig };
    throw error;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error("Expected a configuration object.");
  if ("workspacePerSession" in data) throw new Error("workspacePerSession is no longer supported; use sandboxMode.");
  const { enabled, display, measureRequestBytes, artifactPaths, trimTextResults, trimPreviewImages, workspaceBaseDir, sandboxMode, cacheAware, cacheHorizonRequests, maxDeferredBase64Bytes, maxCumulativeDeferredBase64Bytes, compactionGuard, maxRequestImages, maxRequestImageBytes, imageOffloadCountQuantum, imageOffloadByteQuantum } = data as Partial<TrimConfig>;
  if (workspaceBaseDir !== undefined && (typeof workspaceBaseDir !== "string" || !isAbsolute(workspaceBaseDir) || workspaceBaseDir.includes("\0"))) {
    throw new Error("workspaceBaseDir must be an absolute directory path.");
  }
  if (sandboxMode !== undefined && typeof sandboxMode !== "boolean") throw new Error("sandboxMode must be a boolean.");
  if (sandboxMode === true && workspaceBaseDir === undefined) throw new Error("sandboxMode: true requires workspaceBaseDir.");
  if (artifactPaths !== undefined && typeof artifactPaths !== "boolean") throw new Error("artifactPaths must be a boolean.");
  if (trimTextResults !== undefined && typeof trimTextResults !== "boolean") throw new Error("trimTextResults must be a boolean.");
  if (trimPreviewImages !== undefined && typeof trimPreviewImages !== "boolean") throw new Error("trimPreviewImages must be a boolean.");
  if (enabled !== undefined && typeof enabled !== "boolean") throw new Error("enabled must be a boolean.");
  if (display !== undefined && display !== "summary" && display !== "off") throw new Error("display must be summary or off.");
  if (measureRequestBytes !== undefined && typeof measureRequestBytes !== "boolean") throw new Error("measureRequestBytes must be a boolean.");
  if (cacheAware !== undefined && typeof cacheAware !== "boolean") throw new Error("cacheAware must be a boolean.");
  if (compactionGuard !== undefined && typeof compactionGuard !== "boolean") throw new Error("compactionGuard must be a boolean.");
  if (maxRequestImages !== undefined && (!Number.isSafeInteger(maxRequestImages) || maxRequestImages < 0)) throw new Error("maxRequestImages must be a non-negative integer.");
  if (maxRequestImageBytes !== undefined && (!Number.isSafeInteger(maxRequestImageBytes) || maxRequestImageBytes < 0)) throw new Error("maxRequestImageBytes must be a non-negative integer.");
  if (imageOffloadCountQuantum !== undefined && (!Number.isSafeInteger(imageOffloadCountQuantum) || imageOffloadCountQuantum < 1)) throw new Error("imageOffloadCountQuantum must be a positive integer.");
  if (imageOffloadByteQuantum !== undefined && (!Number.isSafeInteger(imageOffloadByteQuantum) || imageOffloadByteQuantum < 1)) throw new Error("imageOffloadByteQuantum must be a positive integer.");
  if (cacheHorizonRequests !== undefined && (!Number.isSafeInteger(cacheHorizonRequests) || cacheHorizonRequests < 1)) throw new Error("cacheHorizonRequests must be a positive integer.");
  if (maxDeferredBase64Bytes !== undefined && (!Number.isSafeInteger(maxDeferredBase64Bytes) || maxDeferredBase64Bytes < 0)) throw new Error("maxDeferredBase64Bytes must be a non-negative integer.");
  if (maxCumulativeDeferredBase64Bytes !== undefined && (!Number.isSafeInteger(maxCumulativeDeferredBase64Bytes) || maxCumulativeDeferredBase64Bytes < 0)) throw new Error("maxCumulativeDeferredBase64Bytes must be a non-negative integer.");
  const artifactManifest = parseArtifactConfig((data as Record<string, unknown>).artifactManifest);
  return { ...(artifactManifest ? { artifactManifest } : {}), ...(workspaceBaseDir !== undefined ? { workspaceBaseDir } : {}), enabled: enabled ?? defaultConfig.enabled, display: display ?? defaultConfig.display, measureRequestBytes: measureRequestBytes ?? defaultConfig.measureRequestBytes, artifactPaths: artifactPaths ?? defaultConfig.artifactPaths, trimTextResults: trimTextResults ?? defaultConfig.trimTextResults, trimPreviewImages: trimPreviewImages ?? defaultConfig.trimPreviewImages, sandboxMode: sandboxMode ?? defaultConfig.sandboxMode,
    cacheAware: cacheAware ?? defaultConfig.cacheAware, cacheHorizonRequests: cacheHorizonRequests ?? defaultConfig.cacheHorizonRequests,
    maxDeferredBase64Bytes: maxDeferredBase64Bytes ?? defaultConfig.maxDeferredBase64Bytes,
    maxCumulativeDeferredBase64Bytes: maxCumulativeDeferredBase64Bytes ?? defaultConfig.maxCumulativeDeferredBase64Bytes,
    compactionGuard: compactionGuard ?? defaultConfig.compactionGuard,
    maxRequestImages: maxRequestImages ?? defaultConfig.maxRequestImages,
    maxRequestImageBytes: maxRequestImageBytes ?? defaultConfig.maxRequestImageBytes,
    imageOffloadCountQuantum: imageOffloadCountQuantum ?? defaultConfig.imageOffloadCountQuantum,
    imageOffloadByteQuantum: imageOffloadByteQuantum ?? defaultConfig.imageOffloadByteQuantum };
}

export interface ProjectionMetrics {
  imageBlocks: number;
  imageBase64Bytes: number;
  userImageBlocks: number;
  userImageBase64Bytes: number;
  toolImageBlocks: number;
  toolImageBase64Bytes: number;
  omittedImages: number;
  omittedBase64Bytes: number;
  referenceBytes: number;
  budgetImages: number;
  budgetBytes: number;
  budgetExceededProjections: number;
}

export function measureProjection(messages: readonly AgentMessage[], projected?: { messages: readonly AgentMessage[]; omittedImages: number; omittedBase64Bytes: number; budgetImages?: number; budgetBytes?: number; budgetExceededProjections?: number }): ProjectionMetrics {
  const metrics = { imageBlocks: 0, imageBase64Bytes: 0, userImageBlocks: 0, userImageBase64Bytes: 0, toolImageBlocks: 0, toolImageBase64Bytes: 0, omittedImages: projected?.omittedImages ?? 0, omittedBase64Bytes: projected?.omittedBase64Bytes ?? 0, referenceBytes: 0, budgetImages: projected?.budgetImages ?? 0, budgetBytes: projected?.budgetBytes ?? 0, budgetExceededProjections: projected?.budgetExceededProjections ?? 0 };
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if ((message.role !== "user" && message.role !== "toolResult") || !Array.isArray(message.content)) continue;
    const after = projected?.messages[i];
    for (let j = 0; j < message.content.length; j++) {
      const block = message.content[j];
      if (block.type !== "image") continue;
      metrics.imageBlocks++;
      metrics.imageBase64Bytes += block.data.length;
      if (message.role === "user") {
        metrics.userImageBlocks++;
        metrics.userImageBase64Bytes += block.data.length;
      } else {
        metrics.toolImageBlocks++;
        metrics.toolImageBase64Bytes += block.data.length;
      }
      if (after && (after.role === "user" || after.role === "toolResult") && Array.isArray(after.content)) {
        const replacement = after.content[j];
        if (replacement?.type === "text") metrics.referenceBytes += Buffer.byteLength(replacement.text);
      }
    }
  }
  return metrics;
}

export type BypassReason = "disabled" | "model has no image input" | "unsupported or incremental API" | "recall tool unavailable";

export function measureProviderPayload(payload: unknown): number | undefined {
  try {
    const serialized = JSON.stringify(payload);
    return serialized === undefined ? undefined : Buffer.byteLength(serialized);
  } catch {
    return undefined;
  }
}

interface RuntimeMetrics {
  projectionCalls: number;
  projectionMs: number;
  maxProjectionMs: number;
  providerRequests: number;
  providerResponses: number;
  nonSuccessResponses: number;
  lastHttpStatus?: number;
  timedResponses: number;
  responseWaitMs: number;
  maxResponseWaitMs: number;
  measuredPayloads: number;
  payloadBytes: number;
  maxPayloadBytes: number;
  measurementMs: number;
  toolResults: number;
  toolErrors: number;
  timedTools: number;
  toolMs: number;
  maxToolMs: number;
  assistantErrors: number;
  assistantAborts: number;
  settledTasks: number;
  taskMs: number;
}

function emptyRuntimeMetrics(): RuntimeMetrics {
  return { projectionCalls: 0, projectionMs: 0, maxProjectionMs: 0, providerRequests: 0, providerResponses: 0, nonSuccessResponses: 0, timedResponses: 0, responseWaitMs: 0, maxResponseWaitMs: 0, measuredPayloads: 0, payloadBytes: 0, maxPayloadBytes: 0, measurementMs: 0, toolResults: 0, toolErrors: 0, timedTools: 0, toolMs: 0, maxToolMs: 0, assistantErrors: 0, assistantAborts: 0, settledTasks: 0, taskMs: 0 };
}

export interface TrimStatistics extends ProjectionMetrics {
  runtime: RuntimeMetrics;
  groupedPreviewImages: number;
  ungroupedToolImages: number;
  previewGroups: number;
  replacedPreviewGroups: number;
  omittedTextResults: number;
  omittedTextBytes: number;
  textRecallAttempts: number;
  successfulTextRecalls: number;
  eligibleProjections: number;
  optimizedProjections: number;
  bypassedProjections: number;
  bypassReasons: Partial<Record<BypassReason, number>>;
  recallAttempts: number;
  successfulRecalls: number;
  reportedTokens: number;
  reportedResponses: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  cacheEvaluations: number;
  cacheDeferrals: number;
  deferredBase64Bytes: number;
  selectiveProjections: number;
  cumulativeBandwidthForces: number;
  deferredCompactions: number;
  nativeCompactions: number;
  nativeCompactionTokens: number;
  nativeCompactionUsageRecords: number;
  lastCacheDecision?: CacheDecision;
}

export function emptyStatistics(): TrimStatistics {
  return { runtime: emptyRuntimeMetrics(), groupedPreviewImages: 0, ungroupedToolImages: 0, previewGroups: 0, replacedPreviewGroups: 0, omittedTextResults: 0, omittedTextBytes: 0, textRecallAttempts: 0, successfulTextRecalls: 0, imageBlocks: 0, imageBase64Bytes: 0, userImageBlocks: 0, userImageBase64Bytes: 0, toolImageBlocks: 0, toolImageBase64Bytes: 0, omittedImages: 0, omittedBase64Bytes: 0, referenceBytes: 0, budgetImages: 0, budgetBytes: 0, budgetExceededProjections: 0, eligibleProjections: 0, optimizedProjections: 0, bypassedProjections: 0, bypassReasons: {}, recallAttempts: 0, successfulRecalls: 0, reportedTokens: 0, reportedResponses: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, cacheEvaluations: 0, cacheDeferrals: 0, deferredBase64Bytes: 0, selectiveProjections: 0, cumulativeBandwidthForces: 0, deferredCompactions: 0, nativeCompactions: 0, nativeCompactionTokens: 0, nativeCompactionUsageRecords: 0 };
}

// Keep observation identities in memory only; durable cards contain counts.
const previewObservations = new WeakMap<TrimStatistics, { results: Set<string>; groups: Set<string>; replaced: Set<string> }>();

export function recordPreviewUsage(stats: TrimStatistics, usage: PreviewUsage): void {
  let seen = previewObservations.get(stats);
  if (!seen) previewObservations.set(stats, seen = { results: new Set(), groups: new Set(), replaced: new Set() });
  for (const result of usage.results) {
    if (result.group) seen.groups.add(result.group);
    if (seen.results.has(result.key)) continue;
    seen.results.add(result.key);
    if (result.group) stats.groupedPreviewImages += result.images;
    else stats.ungroupedToolImages += result.images;
  }
  for (const group of usage.replacedGroups) seen.replaced.add(group);
  stats.previewGroups = seen.groups.size;
  stats.replacedPreviewGroups = seen.replaced.size;
}

export function recordProjection(stats: TrimStatistics, metrics: ProjectionMetrics, bypass?: BypassReason): void {
  stats.imageBlocks += metrics.imageBlocks;
  stats.imageBase64Bytes += metrics.imageBase64Bytes;
  stats.userImageBlocks += metrics.userImageBlocks;
  stats.userImageBase64Bytes += metrics.userImageBase64Bytes;
  stats.toolImageBlocks += metrics.toolImageBlocks;
  stats.toolImageBase64Bytes += metrics.toolImageBase64Bytes;
  stats.omittedImages += metrics.omittedImages;
  stats.omittedBase64Bytes += metrics.omittedBase64Bytes;
  stats.referenceBytes += metrics.referenceBytes;
  stats.budgetImages += metrics.budgetImages;
  stats.budgetBytes += metrics.budgetBytes;
  stats.budgetExceededProjections += metrics.budgetExceededProjections;
  if (bypass) {
    stats.bypassedProjections++;
    stats.bypassReasons[bypass] = (stats.bypassReasons[bypass] ?? 0) + 1;
  } else {
    stats.eligibleProjections++;
    if (metrics.omittedImages > 0) stats.optimizedProjections++;
  }
}

export interface StatsEntryData {
  scope: "task" | "session";
  stats: TrimStatistics;
  config: TrimConfig;
  bypass?: BypassReason;
  aborted?: boolean;
}

const formatBytes = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(2)} MiB` : bytes >= 1024 ? `${(bytes / 1024).toFixed(2)} KiB` : `${bytes} B`;

export const renderStatistics: EntryRenderer<StatsEntryData> = (entry, { expanded }, theme) => {
  const data = entry.data;
  if (!data?.stats) return undefined;
  const s = data.stats;
  const percent = s.imageBase64Bytes ? ` (${(100 * s.omittedBase64Bytes / s.imageBase64Bytes).toFixed(1)}%)` : "";
  const box = new Box(1, 1, text => theme.bg("customMessageBg", text));
  const scope = data.scope === "session" ? "Session since load" : data.aborted ? "Task stopped" : "Task";
  box.addChild(new Text(`${theme.fg("accent", "Session Trimmer")} · ${scope}`, 0, 0));
  if (data.scope === "session") box.addChild(new Text(`Trimming: ${data.config.enabled ? "on" : "off"} · Image projection: ${data.bypass ? "bypassed" : "eligible"} · Auto display: ${data.config.display}`, 0, 0));
  box.addChild(new Text(`Image blocks ${s.imageBlocks} → ${s.imageBlocks - s.omittedImages} · ${s.omittedImages} replaced · Base64 omitted ${formatBytes(s.omittedBase64Bytes)}${percent}`, 0, 0));
  if (s.runtime && (s.runtime.providerRequests || s.runtime.assistantErrors || s.runtime.toolErrors)) box.addChild(new Text(`Observed payloads: ${s.runtime.providerRequests} · assistant errors: ${s.runtime.assistantErrors} · tool errors: ${s.runtime.toolErrors}`, 0, 0));
  if ((s.groupedPreviewImages ?? 0) + (s.ungroupedToolImages ?? 0) > 0) box.addChild(new Text(`Tool images: ${s.groupedPreviewImages} grouped / ${s.ungroupedToolImages} ungrouped · Preview groups: ${s.replacedPreviewGroups}/${s.previewGroups} with replacements`, 0, 0));
  if (s.budgetImages > 0) box.addChild(new Text(`Request budget: ${s.budgetImages} image(s) replaced · ${formatBytes(s.budgetBytes)} removed (target ${data.config.maxRequestImages || "off"} images / ${data.config.maxRequestImageBytes ? formatBytes(data.config.maxRequestImageBytes) : "off"})`, 0, 0));
  if (s.budgetExceededProjections > 0) box.addChild(new Text(`Request budget exceeded in ${s.budgetExceededProjections} projection(s); protected images retained.`, 0, 0));
  if (s.omittedTextResults > 0) box.addChild(new Text(`Text results ${s.omittedTextResults} replaced · net text omitted ${formatBytes(s.omittedTextBytes)}`, 0, 0));
  if (s.textRecallAttempts > 0) box.addChild(new Text(`Text recalls ${s.successfulTextRecalls}/${s.textRecallAttempts} successful`, 0, 0));
  if (s.recallAttempts > 0) box.addChild(new Text(`Image recalls ${s.successfulRecalls}/${s.recallAttempts} successful`, 0, 0));
  const reasons = Object.entries(s.bypassReasons).map(([reason, count]) => `${reason} (${count})`).join(", ");
  if (data.bypass || reasons) box.addChild(new Text(theme.fg("dim", `Image bypass: ${data.bypass ?? reasons}`), 0, 0));
  else if (s.imageBlocks > 0 && s.omittedImages === 0) box.addChild(new Text(theme.fg("dim", "No image blocks replaced; existing images retained."), 0, 0));
  if (s.cacheEvaluations) box.addChild(new Text(`Cache economics: ${s.cacheDeferrals}/${s.cacheEvaluations} decisions retained images${s.selectiveProjections ? ` · ${s.selectiveProjections} selective` : ""}`, 0, 0));
  if (s.deferredBase64Bytes) box.addChild(new Text(`Cache-deferred Base64: ${formatBytes(s.deferredBase64Bytes)} across issued projections`, 0, 0));
  if (s.deferredCompactions) box.addChild(new Text(`Native threshold compactions deferred: ${s.deferredCompactions}`, 0, 0));
  if (expanded) {
    const decision = s.lastCacheDecision;
    const inputTotal = (s.inputTokens ?? 0) + (s.cacheReadTokens ?? 0) + (s.cacheWriteTokens ?? 0);

    box.addChild(new Text([
      `Base64 in image context: ${formatBytes(s.imageBase64Bytes)} → ${formatBytes(s.imageBase64Bytes - s.omittedBase64Bytes)}`,
      `Replacement text: ${formatBytes(s.referenceBytes)} · net content omitted: ${formatBytes(s.omittedBase64Bytes - s.referenceBytes)}`,
      `Projections (including previews): ${s.eligibleProjections} eligible · ${s.optimizedProjections} optimized · ${s.bypassedProjections} bypassed`,
      ...(s.userImageBlocks !== undefined ? [`Projection input: user images ${s.userImageBlocks} / ${formatBytes(s.userImageBase64Bytes)} · tool images ${s.toolImageBlocks} / ${formatBytes(s.toolImageBase64Bytes)}`] : []),
      ...(s.runtime ? [
        `Provider hooks: ${s.runtime.providerRequests} payloads · ${s.runtime.providerResponses} responses · ${s.runtime.nonSuccessResponses} non-2xx · last HTTP ${s.runtime.lastHttpStatus ?? "n/a"}`,
        `Observed payload-to-response interval: ${s.runtime.responseWaitMs.toFixed(1)} ms sum / ${s.runtime.maxResponseWaitMs.toFixed(1)} ms max (${s.runtime.timedResponses} sequential observations)`,
        `JSON payload at hook: ${s.runtime.measuredPayloads ? formatBytes(s.runtime.payloadBytes) + " total / " + formatBytes(s.runtime.maxPayloadBytes) + " max" : "not measured"} (${s.runtime.measuredPayloads}/${s.runtime.providerRequests} payloads; measurement ${s.runtime.measurementMs.toFixed(1)} ms)`,
        `Trimmer projection time: ${s.runtime.projectionMs.toFixed(1)} ms total / ${s.runtime.maxProjectionMs.toFixed(1)} ms max (${s.runtime.projectionCalls} calls)`,
        `Tool results: ${s.runtime.toolResults} · errors ${s.runtime.toolErrors} · execution ${s.runtime.toolMs.toFixed(1)} ms sum / ${s.runtime.maxToolMs.toFixed(1)} ms max (${s.runtime.timedTools} timed)`,
        `Assistant errors: ${s.runtime.assistantErrors} · aborts: ${s.runtime.assistantAborts} · settled tasks: ${s.runtime.settledTasks} · elapsed ${(s.runtime.taskMs / 1000).toFixed(2)} s`,
      ] : []),
      `Pi-reported total tokens: ${s.reportedResponses ? s.reportedTokens.toLocaleString("en-US") : "n/a"} (not tokens saved)`,
      ...(s.nativeCompactions !== undefined && s.nativeCompactions > 0 ? [`Native compactions completed: ${s.nativeCompactions} · summary tokens: ${s.nativeCompactionUsageRecords ? s.nativeCompactionTokens.toLocaleString("en-US") : "n/a"} (${s.nativeCompactionUsageRecords} with reported usage)`] : []),
      ...(s.inputTokens !== undefined ? [`Input ${s.inputTokens.toLocaleString("en-US")} · cache read ${s.cacheReadTokens.toLocaleString("en-US")} · cache write ${s.cacheWriteTokens.toLocaleString("en-US")} · output ${s.outputTokens.toLocaleString("en-US")}`] : []),
      ...(inputTotal > 0 ? [`Reported cache-read ratio: ${(100 * s.cacheReadTokens / inputTotal).toFixed(1)}% of input tokens`] : []),
      ...(s.cumulativeBandwidthForces !== undefined ? [`Cumulative bandwidth limit enforced: ${s.cumulativeBandwidthForces} · selective projections: ${s.selectiveProjections}`] : []),
      ...(decision ? [`Latest cache decision${decision.budgetApplied ? " (pre-budget estimates)" : ""}: ${decision.reason} · horizon ${decision.horizonRequests} requests`,
        `Estimated retained cache tokens invalidated: ${decision.invalidatedRetainedTokens} · saved/request: ${decision.savedTokensPerRequest}`,
        `Estimated rewrite cost: ${decision.estimatedRewriteCost === undefined ? "n/a" : "$" + decision.estimatedRewriteCost.toFixed(6)} · projected read savings: ${decision.estimatedReadSavings === undefined ? "n/a" : "$" + decision.estimatedReadSavings.toFixed(6)} · break-even: ${decision.breakEvenRequests === undefined ? "n/a" : decision.breakEvenRequests.toFixed(1) + " requests"}`,
        `Deferred Base64 for latest decision: ${formatBytes(decision.deferredBase64Bytes)} (catalog estimates, not billing)`] : []),
      ...(data.config.cacheAware !== undefined ? [`Cache-aware: ${data.config.cacheAware ? "on" : "off"} · horizon ${data.config.cacheHorizonRequests} requests · deferred-byte limit ${formatBytes(data.config.maxDeferredBase64Bytes)} · compaction guard: ${data.config.compactionGuard ? "on" : "off"}`] : []),
      ...(data.config.maxCumulativeDeferredBase64Bytes !== undefined ? [`Cumulative deferred-byte budget: ${formatBytes(data.config.maxCumulativeDeferredBase64Bytes)}`] : []),
      ...(data.scope === "task" ? [`Trimming: ${data.config.enabled ? "on" : "off"} · Auto display: ${data.config.display}`] : []),
      "Context measurements, not network traffic or billing.",
    ].join("\n"), 0, 0));
  }
  return box;
};
