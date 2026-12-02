import { mkdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai";
import { trackArtifacts } from "./artifact-manifest.ts";
import { chooseProjection, remainingDeferredBytes, snapshotProjection, type CacheDecision, type WarmProjection } from "./cache-economics.ts";
import { thresholdDeferral } from "./compaction.ts";
import { applyImageBudget, findImage, indexSourceImages, matchPreviewDir, projectImages, READ_PREVIEW_DIR_DETAIL, RECALL_TOOL, resolvePreviewPath, supportsProjection } from "./image-context.ts";
import { defaultConfig, emptyStatistics, measureProjection, readTrimConfig, recordProjection, renderStatistics, STATS_ENTRY, type BypassReason, type StatsEntryData, type TrimStatistics } from "./statistics.ts";

export default function imageContext(pi: ExtensionAPI, options: { codexTransport?: "sse"; configPath?: string; previewBaseDir?: string } = {}): void {
  let config = { ...defaultConfig };
  const configPath = options.configPath ?? join(getAgentDir(), "image-context-trimmer.json");
  const previewBaseDir = resolve(options.previewBaseDir ?? join(dirname(configPath), "image-context-trimmer", "sessions"));
  let readPreviewRoot: string | undefined;
  let session = emptyStatistics();
  let task: TrimStatistics | undefined;
  let previous: WarmProjection | undefined;
  let pending: ReturnType<typeof chooseProjection>["snapshot"];
  let previousBudget: ReadonlyMap<string, string> | undefined;
  let pendingBudget: ReadonlyMap<string, string> | undefined;
  let sent = false;
  let pendingDecision: CacheDecision | undefined;
  let cumulativeDeferredBytes = 0;
  let forceTrim = false;
  let cacheWriteSeen = false;
  let longCacheWriteSeen = false;
  const resetCache = () => {
    previous = undefined; pending = undefined; pendingDecision = undefined; previousBudget = undefined; pendingBudget = undefined; sent = false;
    forceTrim = false; cacheWriteSeen = false; longCacheWriteSeen = false; cumulativeDeferredBytes = 0;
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
    return { full: projectImages(messages, () => true, identify, undefined, readPreviewRoot), identify };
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
  const appendStats = (scope: StatsEntryData["scope"], stats: TrimStatistics, details: Pick<StatsEntryData, "bypass" | "aborted"> = {}) => {
    pi.appendEntry<StatsEntryData>(STATS_ENTRY, { scope, stats: structuredClone(stats), config: { ...config }, ...details });
  };

  pi.registerEntryRenderer(STATS_ENTRY, renderStatistics);
  pi.on("session_start", (_event, ctx) => {
    session = emptyStatistics();
    task = undefined;
    resetCache();
    readPreviewRoot = undefined;
    try {
      config = readTrimConfig(configPath);
    } catch (error) {
      config = { ...defaultConfig };
      ctx.ui.notify(`Invalid image-context-trimmer.json; using defaults. ${error instanceof Error ? error.message : ""}`, "warning");
    }
  });
  pi.on("tool_result", (event, ctx) => {
    if (whyBypassed(ctx) || !readPreviewRoot || event.toolName !== "read" || event.isError || event.parentToolCallId ||
        !event.content.some(block => block.type === "image")) return;
    const path = resolvePreviewPath(ctx.cwd, event.input.path);
    const dir = path ? matchPreviewDir(readPreviewRoot, path) : undefined;
    if (path && dir &&
        (event.details === undefined || (event.details !== null && typeof event.details === "object" && !Array.isArray(event.details)))) {
      return { details: { ...event.details, [READ_PREVIEW_DIR_DETAIL]: dir } };
    }
  });
  pi.on("before_agent_start", (event, ctx) => {
    if (whyBypassed(ctx) || !pi.getActiveTools().includes("read")) return;
    const id = ctx.sessionManager.getSessionId();
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) return;
    const sessionDir = join(previewBaseDir, id);
    const root = join(sessionDir, "previews");
    try {
      mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
      const base = realpathSync(previewBaseDir);
      if (relative(base, realpathSync(sessionDir)) !== id) throw new Error("Preview session directory resolves outside its slot.");
      mkdirSync(root, { recursive: true, mode: 0o700 });
      if (relative(base, realpathSync(root)) !== join(id, "previews")) throw new Error("Preview directory resolves outside its session slot.");
      readPreviewRoot = root;
    } catch (error) {
      readPreviewRoot = undefined;
      ctx.ui.notify(`Image context trimmer: preview workspace unavailable. ${error instanceof Error ? error.message : ""}`, "warning");
      return;
    }
    const guidance = `For disposable iterative image previews only, use ${JSON.stringify(root)}. Create one first-level subdirectory per view, and reuse that subdirectory for successive iterations of the same view. Only images read beneath the same subdirectory can replace older processed previews. Keep references, independent views, comparisons, and deliverables outside disposable groups. Use the normal shell and read tools.`;
    event.systemPromptOptions.sections.image_context_trimmer = guidance;
    if (event.systemPromptOptions.forceSystemPrompt !== undefined) event.systemPromptOptions.forceSystemPrompt += `\n\n<image_context_trimmer>\n${guidance}\n</image_context_trimmer>`;
  });
  const artifacts = trackArtifacts(pi, () => config.artifactManifest);
  pi.on("agent_start", () => { task ??= emptyStatistics(); });
  pi.on("before_provider_request", () => {
    // Count an issued logical projection once, not context previews, retries, or cache-warming replays.
    if (!task || (!pending && !pendingBudget) || sent) return;
    sent = true;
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
    if (stopReason === "stop" || stopReason === "toolUse") {
      cacheWriteSeen ||= usage.cacheWrite > 0;
      longCacheWriteSeen ||= (usage.cacheWrite1h ?? 0) > 0;
    }
    if (sent && pending && (stopReason === "stop" || stopReason === "toolUse") && usage.totalTokens > 0) {
      previous = { ...pending, usage, at: Date.now(), cacheWriteSeen, longCacheWriteSeen };
    } else previous = undefined;
    if (sent && pendingBudget && (stopReason === "stop" || stopReason === "toolUse")) previousBudget = pendingBudget;
    pending = undefined;
    pendingDecision = undefined;
    pendingBudget = undefined;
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
    const settled = task;
    task = undefined;
    if (config.display === "summary" && settled && (settled.imageBlocks > 0 || settled.recallAttempts > 0 || settled.deferredCompactions > 0)) {
      appendStats("task", settled, { aborted: event.aborted });
    }
  });

  pi.registerTool({
    name: RECALL_TOOL,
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

  pi.on("context_with_system", (event, ctx) => {
    artifacts.projected(event.messages);
    pending = undefined;
    pendingDecision = undefined;
    pendingBudget = undefined;
    sent = false;
    const bypass = whyBypassed(ctx);
    if (bypass || !ctx.model) {
      resetCache();
      const metrics = measureProjection(event.messages);
      forStats(stats => recordProjection(stats, metrics, bypass));
      return;
    }
    const { full, identify } = createProjection(event.messages, ctx);
    const usage = full.omittedImages && config.cacheAware && previous ? ctx.getContextUsage() : undefined;
    const pressure = forceTrim || (usage?.tokens != null && usage.contextWindow > 0 && usage.tokens >= 0.85 * usage.contextWindow);
    const { projection, snapshot, decision } = chooseProjection(event.messages, full, identify, previous, ctx.model, { ...config, readPreviewRoot }, pressure, Date.now(), cumulativeDeferredBytes);
    forceTrim = false;
    const budgeted = applyImageBudget(projection.messages, () => true, identify, {
      maxImages: config.maxRequestImages,
      maxBytes: config.maxRequestImageBytes,
      countQuantum: config.imageOffloadCountQuantum,
      byteQuantum: config.imageOffloadByteQuantum,
    }, { raw: event.messages, previous: previousBudget, readPreviewRoot });
    pendingBudget = config.maxRequestImages || config.maxRequestImageBytes ? budgeted.offloaded : undefined;
    pending = snapshot && budgeted.budgetImages ? snapshotProjection(event.messages, budgeted.messages, identify, snapshot.raw) : snapshot;
    pendingDecision = decision;
    if (decision && budgeted.budgetImages) {
      const deferredBase64Bytes = remainingDeferredBytes(event.messages, full.messages, budgeted.messages);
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
    if (projection.omittedImages || budgeted.budgetImages) {
      return { messages: budgeted.messages };
    }
  });

  pi.registerCommand("trimmer", {
    description: "Image history optimization: status, on, off, display summary/off",
    async handler(args, ctx) {
      const action = args.trim() || "status";
      if (action === "on" || action === "off") {
        config.enabled = action === "on";
        resetCache();
        ctx.ui.notify(`Image context trimmer: ${action}.`, "info");
      } else if (action === "display summary" || action === "display on" || action === "display off") {
        config.display = action === "display off" ? "off" : "summary";
        ctx.ui.notify(`Image context trimmer automatic cards: ${config.display}.`, "info");
      } else if (action === "status") {
        appendStats("session", session, { bypass: whyBypassed(ctx) });
      } else {
        ctx.ui.notify("Usage: /trimmer [status|on|off|display summary|display off]", "warning");
      }
    },
  });
}
