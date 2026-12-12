import { dirname, isAbsolute, join, resolve } from "node:path";
import { getAgentDir, type ContextWithSystemEvent, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai";
import { trackArtifacts } from "./artifact-manifest.ts";
import { trackWorkspace } from "./session-workspace.ts";
import { findTextResult, projectTextResults, READ_TEXT_GROUP_DETAIL, RECALL_TEXT_TOOL } from "./text-context.ts";
import { chooseProjection, remainingDeferredBytes, snapshotProjection, type CacheDecision, type WarmProjection } from "./cache-economics.ts";
import { thresholdDeferral } from "./compaction.ts";
import { applyImageBudget, findImage, indexSourceImages, matchPreviewDir, projectImages, READ_PREVIEW_DIR_DETAIL, RECALL_TOOL, resolvePreviewPath, supportsProjection, type PreviewUsage } from "./image-context.ts";
import { defaultConfig, emptyStatistics, measureProjection, measureProviderPayload, readTrimConfig, recordPreviewUsage, recordProjection, renderStatistics, STATS_ENTRY, type BypassReason, type StatsEntryData, type TrimStatistics } from "./statistics.ts";

export function resolveTrimmerPaths(agentDir: string, options: { configPath?: string; previewBaseDir?: string } = {}) {
  const configPath = options.configPath ?? join(agentDir, "session-trimmer.json");
  const previewBaseDir = resolve(options.previewBaseDir ?? join(dirname(configPath), "session-trimmer"));
  return { configPath, previewBaseDir };
}

export default function sessionTrimmer(pi: ExtensionAPI, options: { codexTransport?: "sse"; configPath?: string; previewBaseDir?: string; sandboxMode?: boolean } = {}): void {
  if (options.sandboxMode !== undefined && typeof options.sandboxMode !== "boolean") throw new Error("SDK sandboxMode must be a boolean.");
  if (options.previewBaseDir !== undefined && (!isAbsolute(options.previewBaseDir) || options.previewBaseDir.includes("\0"))) throw new Error("SDK previewBaseDir must be an absolute directory path.");
  if (options.sandboxMode === true && options.previewBaseDir === undefined) throw new Error("SDK sandboxMode: true requires previewBaseDir.");
  const { configPath, previewBaseDir } = resolveTrimmerPaths(getAgentDir(), options);
  let config = { ...defaultConfig };
  try { config = readTrimConfig(configPath); } catch { config.artifactPaths = false; }
  let readPreviewRoot: string | undefined;
  let session = emptyStatistics();
  let task: TrimStatistics | undefined;
  let taskStartedAt: number | undefined;
  // null means another payload was observed before a response; timing is ambiguous.
  let requestStartedAt: number | null | undefined;
  let previous: WarmProjection | undefined;
  let pending: ReturnType<typeof chooseProjection>["snapshot"];
  let previousBudget: ReadonlyMap<string, string> | undefined;
  let pendingBudget: ReadonlyMap<string, string> | undefined;
  let pendingPreview: PreviewUsage | undefined;
  let sent = false;
  let pendingDecision: CacheDecision | undefined;
  let cumulativeDeferredBytes = 0;
  let forceTrim = false;
  let cacheWriteSeen = false;
  let longCacheWriteSeen = false;
  let textWarm = false;
  let previousText: ReadonlySet<string> | undefined;
  let pendingText: ReadonlySet<string> | undefined;
  const resetCache = () => {
    previous = undefined; pending = undefined; pendingDecision = undefined; previousBudget = undefined; pendingBudget = undefined; pendingPreview = undefined; sent = false;
    forceTrim = false; cacheWriteSeen = false; longCacheWriteSeen = false; cumulativeDeferredBytes = 0;
    textWarm = false; previousText = undefined; pendingText = undefined;
  };
  const createProjection = (messages: AgentMessage[], ctx: ExtensionContext) => {
    let lookup: ReturnType<typeof indexSourceImages> | undefined;
    const ids = new WeakMap<ImageContent, string | undefined>();
    const identify = (block: ImageContent) => {
      if (ids.has(block)) return ids.get(block);
      lookup ??= indexSourceImages(ctx.sessionManager.getBranch().flatMap(entry => entry.type === "message" ? [entry.message] : []));
      const id = lookup(block);
      ids.set(block, id);
      return id;
    };
    return { full: projectImages(messages, () => true, identify, undefined, readPreviewRoot, config.trimPreviewImages), identify };
  };

  const forStats = (update: (stats: TrimStatistics) => void) => {
    update(session);
    if (task) update(task);
  };
  const whyBypassed = (ctx: ExtensionContext): BypassReason | undefined => {
    if (!config.enabled) return "disabled";
    if (!ctx.model?.input.includes("image")) return "model has no image input";
    if (!supportsProjection(ctx.model, options.codexTransport)) return "unsupported or incremental API";
    if (!pi.getActiveTools().includes(RECALL_TOOL)) return "recall tool unavailable";
  };
  const textEligible = (ctx: ExtensionContext) => config.enabled && config.trimTextResults &&
    !!ctx.model && supportsProjection(ctx.model, options.codexTransport) && pi.getActiveTools().includes(RECALL_TEXT_TOOL);
  const applyText = (messages: AgentMessage[], ctx: ExtensionContext) => {
    if (!textEligible(ctx)) return undefined;
    const sources = ctx.sessionManager.getBranch().flatMap(entry => entry.type === "message" ? [entry.message] : []);
    const result = projectTextResults(messages, sources, {
      root: workspace.workspace?.previews, allowNew: !config.cacheAware || !textWarm, previous: previousText,
    });
    pendingText = result.omitted;
    forStats(stats => { stats.omittedTextResults += result.omittedResults; stats.omittedTextBytes += result.omittedBytes; });
    return result.omittedResults ? result.messages : undefined;
  };
  const appendStats = (scope: StatsEntryData["scope"], stats: TrimStatistics, details: Pick<StatsEntryData, "bypass" | "aborted"> = {}) => {
    pi.appendEntry<StatsEntryData>(STATS_ENTRY, { scope, stats: structuredClone(stats), config: { ...config }, ...details });
  };

  pi.registerEntryRenderer(STATS_ENTRY, renderStatistics);
  pi.on("session_start", (_event, ctx) => {
    session = emptyStatistics();
    task = undefined;
    taskStartedAt = undefined;
    requestStartedAt = undefined;
    resetCache();
    readPreviewRoot = undefined;
    try {
      config = readTrimConfig(configPath);
    } catch (error) {
      config = { ...defaultConfig, artifactPaths: false };
      ctx.ui.notify(`Invalid Session Trimmer config (${configPath}); using defaults with artifact paths disabled. ${error instanceof Error ? error.message : ""}`, "warning");
    }
  });
  const sandboxMode = () => options.sandboxMode ?? config.sandboxMode;
  const usePaths = () => sandboxMode() && config.artifactPaths;
  const workspace = trackWorkspace(pi, () => ({
    base: options.previewBaseDir !== undefined ? previewBaseDir : config.workspaceBaseDir ?? previewBaseDir,
    sandboxMode: sandboxMode(),
  }), () => config.enabled || usePaths(), usePaths);
  pi.on("tool_result", (event, ctx) => {
    const root = workspace.workspace?.previews;
    if (!root || event.toolName !== "read" || event.isError || event.parentToolCallId ||
        (event.details !== undefined && (event.details === null || typeof event.details !== "object" || Array.isArray(event.details)))) return;
    const path = resolvePreviewPath(ctx.cwd, event.input.path);
    const dir = path ? matchPreviewDir(root, path) : undefined;
    if (!dir) return;
    if (!whyBypassed(ctx) && readPreviewRoot && event.content.some(block => block.type === "image")) {
      return { details: { ...event.details, [READ_PREVIEW_DIR_DETAIL]: dir } };
    }
    if (textEligible(ctx) && event.input.offset === undefined && event.input.limit === undefined &&
        !(event.details as Record<string, unknown> | undefined)?.truncation &&
        event.content.length > 0 && event.content.every(block => block.type === "text")) {
      return { details: { ...event.details, [READ_TEXT_GROUP_DETAIL]: dir } };
    }
  });
  pi.on("before_agent_start", (event, ctx) => {
    const root = workspace.workspace?.previews;
    const instructions = [workspace.guidance()];
    if (root && !whyBypassed(ctx) && pi.getActiveTools().includes("read")) {
      readPreviewRoot = root;
      instructions.push(`Save disposable iterative image previews under ${JSON.stringify(root)}. Choose one stable first-level subdirectory per view before capturing or rendering its first preview. Reuse that directory for every revision (e.g. dashboard-desktop/v1.png, dashboard-desktop/v2.png); put versions or timestamps in filenames or nested directories, never in new first-level groups. Configure screenshot or render outputs accordingly and read from that group. If a tool fixes its output path, copy only the disposable preview into its group before reading it. Use a separate stable group for another iterative view. Keep user inputs, references, independent evidence, comparisons, and deliverables outside disposable groups. Use normal shell and read tools.`);
    }
    if (root && textEligible(ctx) && pi.getActiveTools().includes("read")) {
      instructions.push(`The same preview directory ${JSON.stringify(root)} may contain disposable successive full text results, one first-level group per logical artifact. Never group independent evidence or partial reads. Historic text can be recalled with ${RECALL_TEXT_TOOL}.`);
    }
    const guidance = instructions.filter(Boolean).join("\n");
    if (!guidance) return;
    event.systemPromptOptions.sections.image_context_trimmer = guidance;
    if (event.systemPromptOptions.forceSystemPrompt !== undefined) event.systemPromptOptions.forceSystemPrompt += `\n\n<image_context_trimmer>\n${guidance}\n</image_context_trimmer>`;
  });
  const artifacts = trackArtifacts(pi, () => config.artifactManifest);
  pi.on("agent_start", () => {
    task ??= emptyStatistics();
    taskStartedAt ??= performance.now();
    requestStartedAt = undefined;
  });
  pi.on("before_provider_request", event => {
    const started = performance.now();
    const payloadBytes = config.measureRequestBytes ? measureProviderPayload(event.payload) : undefined;
    const measured = performance.now();
    forStats(({ runtime }) => {
      runtime.providerRequests++;
      if (config.measureRequestBytes) runtime.measurementMs += measured - started;
      if (payloadBytes !== undefined) {
        runtime.measuredPayloads++;
        runtime.payloadBytes += payloadBytes;
        runtime.maxPayloadBytes = Math.max(runtime.maxPayloadBytes, payloadBytes);
      }
    });
    requestStartedAt = requestStartedAt === undefined ? measured : null;
    // Count an issued logical projection once, not context previews, retries, or cache-warming replays.
    if (!task || (!pending && !pendingBudget && !pendingText && !pendingPreview) || sent) return;
    sent = true;
    const preview = pendingPreview;
    if (preview) forStats(stats => recordPreviewUsage(stats, preview));
    const bytes = pendingDecision?.deferredBase64Bytes ?? 0;
    cumulativeDeferredBytes = bytes > 0 ? cumulativeDeferredBytes + bytes : 0;
    const decision = pendingDecision;
    if (decision) forStats(stats => {
      stats.cacheEvaluations++;
      if (bytes > 0) stats.cacheDeferrals++;
      stats.deferredBase64Bytes += bytes;
      if (decision.reason !== "deferred" && bytes > 0) stats.selectiveProjections++;
      if (decision.reason === "cumulative bandwidth limit") stats.cumulativeBandwidthForces++;
      stats.lastCacheDecision = decision;
    });
  });
  pi.on("after_provider_response", event => {
    const elapsed = typeof requestStartedAt === "number" ? performance.now() - requestStartedAt : undefined;
    requestStartedAt = undefined;
    forStats(({ runtime }) => {
      runtime.providerResponses++;
      runtime.lastHttpStatus = event.status;
      if (event.status < 200 || event.status >= 300) runtime.nonSuccessResponses++;
      if (elapsed !== undefined) {
        runtime.timedResponses++;
        runtime.responseWaitMs += elapsed;
        runtime.maxResponseWaitMs = Math.max(runtime.maxResponseWaitMs, elapsed);
      }
    });
  });
  pi.on("tool_execution_end", event => {
    forStats(({ runtime }) => {
      runtime.toolResults++;
      if (event.isError) runtime.toolErrors++;
      if (event.durationMs !== undefined && Number.isFinite(event.durationMs) && event.durationMs >= 0) {
        runtime.timedTools++;
        runtime.toolMs += event.durationMs;
        runtime.maxToolMs = Math.max(runtime.maxToolMs, event.durationMs);
      }
    });
  });
  pi.on("model_select", resetCache);
  pi.on("session_tree", resetCache);
  pi.on("session_compact", event => {
    resetCache();
    forStats(stats => {
      stats.nativeCompactions++;
      const tokens = event.compactionEntry.usage?.totalTokens;
      if (tokens !== undefined && Number.isFinite(tokens) && tokens > 0) {
        stats.nativeCompactionTokens += tokens;
        stats.nativeCompactionUsageRecords++;
      }
    });
  });
  pi.on("turn_end", event => {
    if (event.message.role !== "assistant") return;
    const { usage, stopReason } = event.message;
    requestStartedAt = undefined;
    forStats(({ runtime }) => {
      if (stopReason === "error") runtime.assistantErrors++;
      if (stopReason === "aborted") runtime.assistantAborts++;
    });
    if (stopReason === "stop" || stopReason === "toolUse") {
      cacheWriteSeen ||= usage.cacheWrite > 0;
      longCacheWriteSeen ||= (usage.cacheWrite1h ?? 0) > 0;
    }
    if (sent && pending && (stopReason === "stop" || stopReason === "toolUse") && usage.totalTokens > 0) {
      previous = { ...pending, usage, at: Date.now(), cacheWriteSeen, longCacheWriteSeen };
    } else previous = undefined;
    if (sent && pendingBudget && (stopReason === "stop" || stopReason === "toolUse")) previousBudget = pendingBudget;
    if (stopReason === "stop" || stopReason === "toolUse") {
      textWarm = (usage.cacheRead ?? 0) > 0 || (usage.cacheWrite ?? 0) > 0 || (usage.cacheWrite1h ?? 0) > 0;
      if (sent && pendingText) previousText = pendingText;
    } else { textWarm = false; previousText = undefined; }
    pendingText = undefined;
    pending = undefined;
    pendingDecision = undefined;
    pendingBudget = undefined;
    pendingPreview = undefined;
    sent = false;
    const tokens = usage.totalTokens;
    if (!Number.isFinite(tokens) || tokens < 0) return;
    forStats(stats => {
      stats.reportedTokens += tokens; stats.reportedResponses++;
      stats.inputTokens += usage.input; stats.cacheReadTokens += usage.cacheRead;
      stats.cacheWriteTokens += usage.cacheWrite; stats.outputTokens += usage.output;
    });
  });
  pi.on("agent_settled", event => {
    if (taskStartedAt !== undefined) {
      const elapsed = performance.now() - taskStartedAt;
      forStats(({ runtime }) => { runtime.settledTasks++; runtime.taskMs += elapsed; });
    }
    taskStartedAt = undefined;
    requestStartedAt = undefined;
    const settled = task;
    task = undefined;
    if (config.display === "summary" && settled && (settled.imageBlocks > 0 || settled.recallAttempts > 0 || settled.deferredCompactions > 0 || settled.omittedTextResults > 0 || settled.textRecallAttempts > 0 || config.measureRequestBytes || settled.runtime.nonSuccessResponses > 0 || settled.runtime.assistantErrors > 0 || settled.runtime.toolErrors > 0)) {
      appendStats("task", settled, { aborted: event.aborted });
    }
  });

  pi.registerTool({
    name: RECALL_TOOL,
    // Codemode scripts receive only the text of unstructured tool results.
    exposure: "model-only",
    label: "Recall context image",
    description: "Read an original image from the current conversation by its image-reference ID. Completed-task images, explicitly replaceable previews, and older processed tool images under an enabled request budget may become references. Use this tool only when exact visual details are needed and not already visible. Recalled images stay available throughout the current task.",
    parameters: Type.Object({ id: Type.String({ description: "The exact 64-character image reference ID.", pattern: "^[a-f0-9]{64}$" }) }),
    async execute(_toolCallId, { id }, _signal, _onUpdate, ctx) {
      forStats(stats => { stats.recallAttempts++; });
      const messages = ctx.sessionManager.getBranch().flatMap(entry => entry.type === "message" ? [entry.message] : []);
      const image = findImage(messages, id);
      if (!image) throw new Error("Image reference is unavailable in the current session branch.");
      forStats(stats => { stats.successfulRecalls++; });
      return { content: [{ type: "text", text: `Original image ${id}:` }, image], details: {} };
    },
  });

  pi.registerTool({
    name: RECALL_TEXT_TOOL,
    defaultActive: config.enabled && config.trimTextResults,
    annotations: { readOnlyHint: true, openWorldHint: false },
    label: "Recall context result",
    description: "Recover exact historical text from a context-result reference in the current session branch, not from the current file on disk.",
    parameters: Type.Object({ id: Type.String({ pattern: "^[a-f0-9]{64}$" }) }),
    async execute(_id, { id }, _signal, _onUpdate, ctx) {
      forStats(stats => { stats.textRecallAttempts++; });
      const messages = ctx.sessionManager.getBranch().flatMap(entry => entry.type === "message" ? [entry.message] : []);
      const content = findTextResult(messages, id);
      if (!content) throw new Error("Context result is unavailable in this session branch.");
      forStats(stats => { stats.successfulTextRecalls++; });
      return { content, details: {} };
    },
  });

  pi.on("session_before_compact", (event, ctx) => {
    if (!config.compactionGuard || event.reason !== "threshold" || event.willRetry || whyBypassed(ctx) || !ctx.model) return;
    const projection = ctx.sessionManager.buildSessionProjection();
    const raw = projection.messages;
    const { full } = createProjection(raw, ctx);
    if (!full.omittedImages) return;
    const assessment = thresholdDeferral(raw, full.messages, event.preparation.tokensBefore, ctx.model.contextWindow, event.preparation.settings.reserveTokens, { projection, branchEntries: event.branchEntries });
    if (!assessment.defer) return;
    forceTrim = true;
    forStats(stats => { stats.deferredCompactions++; });
    return { cancel: true };
  });

  const projectContext = (event: ContextWithSystemEvent, ctx: ExtensionContext) => {
    artifacts.projected(event.messages);
    pending = undefined;
    pendingDecision = undefined;
    pendingBudget = undefined;
    pendingText = undefined;
    pendingPreview = undefined;
    sent = false;
    const bypass = whyBypassed(ctx);
    if (bypass || !ctx.model) {
      if (!textEligible(ctx)) resetCache();
      else { previous = undefined; previousBudget = undefined; }
      const metrics = measureProjection(event.messages);
      forStats(stats => recordProjection(stats, metrics, bypass));
      const text = applyText(event.messages, ctx);
      if (text) return { messages: text };
      return;
    }
    const text = applyText(event.messages, ctx);
    const raw = text ?? event.messages;
    const { full, identify } = createProjection(raw, ctx);
    const usage = full.omittedImages && config.cacheAware && previous ? ctx.getContextUsage() : undefined;
    const pressure = forceTrim || (usage?.tokens != null && usage.contextWindow > 0 && usage.tokens >= 0.85 * usage.contextWindow);
    const { projection, snapshot, decision } = chooseProjection(raw, full, identify, previous, ctx.model, { ...config, readPreviewRoot }, pressure, Date.now(), cumulativeDeferredBytes);
    pendingPreview = projection.previewUsage.results.length ? projection.previewUsage : undefined;
    forceTrim = false;
    const budgeted = applyImageBudget(projection.messages, () => true, identify, {
      maxImages: config.maxRequestImages,
      maxBytes: config.maxRequestImageBytes,
      countQuantum: config.imageOffloadCountQuantum,
      byteQuantum: config.imageOffloadByteQuantum,
    }, { raw, previous: previousBudget, readPreviewRoot });
    pendingBudget = config.maxRequestImages || config.maxRequestImageBytes ? budgeted.offloaded : undefined;
    pending = snapshot && budgeted.budgetImages ? snapshotProjection(raw, budgeted.messages, identify, snapshot.raw) : snapshot;
    pendingDecision = decision;
    if (decision && budgeted.budgetImages) {
      const deferredBase64Bytes = remainingDeferredBytes(raw, full.messages, budgeted.messages);
      pendingDecision = { ...decision, budgetApplied: true, deferredBase64Bytes,
        reason: deferredBase64Bytes < decision.deferredBase64Bytes ? "request image budget" : decision.reason };
    }
    const metrics = measureProjection(event.messages, {
      messages: budgeted.messages,
      omittedImages: projection.omittedImages + budgeted.budgetImages,
      omittedBase64Bytes: projection.omittedBase64Bytes + budgeted.budgetBytes,
      budgetImages: budgeted.budgetImages,
      budgetBytes: budgeted.budgetBytes,
      budgetExceededProjections: budgeted.budgetExceeded ? 1 : 0,
    });
    forStats(stats => recordProjection(stats, metrics));
    if (projection.omittedImages) artifacts.projected(event.messages, projection.messages);
    if (text || projection.omittedImages || budgeted.budgetImages) return { messages: budgeted.messages };
  };
  pi.on("context_with_system", (event, ctx) => {
    const started = performance.now();
    try { return projectContext(event, ctx); }
    finally {
      const elapsed = performance.now() - started;
      forStats(({ runtime }) => {
        runtime.projectionCalls++;
        runtime.projectionMs += elapsed;
        runtime.maxProjectionMs = Math.max(runtime.maxProjectionMs, elapsed);
      });
    }
  });

  pi.registerCommand("trimmer", {
    description: "Context optimization: status, on, off, display summary/off, rotation on/off",
    async handler(args, ctx) {
      const action = args.trim() || "status";
      if (action === "on" || action === "off") {
        config.enabled = action === "on";
        resetCache();
        ctx.ui.notify(`Context trimming: ${action}. Artifact path management is unchanged.`, "info");
      } else if (action === "display summary" || action === "display on" || action === "display off") {
        config.display = action === "display off" ? "off" : "summary";
        ctx.ui.notify(`Session Trimmer automatic cards: ${config.display}.`, "info");
      } else if (action === "rotation on" || action === "rotation off") {
        config.trimPreviewImages = action === "rotation on";
        ctx.ui.notify(`Preview image rotation is ${config.trimPreviewImages ? "on" : "off"} for this session. Set trimPreviewImages in the config file to persist the setting.`, "info");
      } else if (action === "status") {
        appendStats("session", session, { bypass: whyBypassed(ctx) });
      } else {
        ctx.ui.notify("Usage: /trimmer [status|on|off|display summary|display off|rotation on|rotation off]", "warning");
      }
    },
  });
}
