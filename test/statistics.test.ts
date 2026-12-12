import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type Theme } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, type ImageContent, type Model } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import imageContext from "../src/index.ts";
import { previewFixtures } from "./fixtures/preview-workflow.ts";
import { imageId, PREVIEW_GROUP_DETAIL, RECALL_TOOL } from "../src/image-context.ts";
import { defaultConfig, measureProviderPayload, readTrimConfig, renderStatistics, STATS_ENTRY, type StatsEntryData, type TrimConfig } from "../src/statistics.ts";
import { TEXT_GROUP_DETAIL } from "../src/text-context.ts";

const fixture = await readFile(new URL("./fixture.png", import.meta.url));
const image: ImageContent = { type: "image", mimeType: "image/png", data: fixture.toString("base64") };
const imageCount = (body: string) => body.split(image.data).length - 1;

const tailImage: ImageContent = (() => {
  // Insert a valid PNG text chunk before IEND for a distinct, larger synthetic payload.
  const type = Buffer.from("tEXt");
  const data = Buffer.alloc(128 * 1024 - fixture.length - 12, "x");
  data.write("Fixture\0Tail");
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  type.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([type, data])), 8 + data.length);
  return { type: "image", mimeType: "image/png", data: Buffer.concat([fixture.subarray(0, -12), chunk, fixture.subarray(-12)]).toString("base64") };
})();
const tailImageCount = (body: string) => body.split(tailImage.data).length - 1;

async function setup(t: TestContext, config?: Partial<TrimConfig>, recall = false, options: {
  warm?: boolean; tailImage?: boolean; warmAgainAt?: number; seed?: Parameters<SessionManager["appendMessage"]>[0][]; seedEdit?: { index: number; replacement: Parameters<SessionManager["appendContextEdit"]>[1] }; contextWindow?: number; reserveTokens?: number; previews?: ImageContent[]; declaredPreviews?: boolean; httpFailureAt?: number;
} = {}) {
  const bodies: string[] = [];
  const responseStatuses: number[] = [];
  let previousPrefix: { key: string; tokens: number }[] = [];
  const simulatedUsage: { input: number; cached: number }[] = [];
  const simulateCache = (body: string) => {
    const payload = JSON.parse(body);
    const messages = [payload.tools ?? [], ...payload.messages].map(message => {
      const key = JSON.stringify(message);
      let images = 0;
      const text = key.replace(/data:image\/[^;"\s]+;base64,[A-Za-z0-9+/=]+/g, () => { images++; return "[image]"; });
      return { key, tokens: Math.ceil(text.length / 4) + images * 1200 };
    });
    let shared = 0;
    while (shared < previousPrefix.length && shared < messages.length && previousPrefix[shared].key === messages[shared].key) shared++;
    const promptTokens = messages.reduce((sum, message) => sum + message.tokens, 0);
    const cached = messages.slice(0, shared).reduce((sum, message) => sum + message.tokens, 0);
    previousPrefix = messages;
    simulatedUsage.push({ input: promptTokens - cached, cached });
    return { prompt_tokens: promptTokens, prompt_tokens_details: { cached_tokens: cached }, completion_tokens: 2, total_tokens: promptTokens + 2 };
  };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    bodies.push(Buffer.concat(chunks).toString("utf8"));
    if (bodies.length === options.httpFailureAt) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Fixture request rejected", type: "invalid_request_error" } }));
      return;
    }
    const previewTool = options.previews && bodies.length <= options.previews.length;
    const shouldRecall = recall && bodies.length === (options.previews ? options.previews.length + 1 : 2);
    const longTool = options.warm && (bodies.length === 1 || bodies.length === options.warmAgainAt);
    const tailTool = options.tailImage && bodies.length === 2;
    const delta = previewTool ? { role: "assistant", tool_calls: [{ index: 0, id: `preview-${bodies.length}`, type: "function", function: { name: "preview", arguments: "{}" } }] } :
      longTool ? { role: "assistant", tool_calls: [{ index: 0, id: bodies.length === 1 ? "long-result" : `long-result-${bodies.length}`, type: "function", function: { name: "long_result", arguments: "{}" } }] } :
      tailTool ? { role: "assistant", tool_calls: [{ index: 0, id: "tail-result", type: "function", function: { name: "tail_result", arguments: "{}" } }] } :
      shouldRecall ? { role: "assistant", tool_calls: [{ index: 0, id: "stats-recall", type: "function", function: { name: RECALL_TOOL, arguments: JSON.stringify({ id: imageId(options.previews?.[0] ?? image) }) } }] } : { role: "assistant", content: "Done." };
    const frame = (choices: object[], usage?: object) => `data: ${JSON.stringify({ id: `stats-${bodies.length}`, object: "chat.completion.chunk", created: 1, model: "fixture", choices, usage })}\n\n`;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(frame([{ index: 0, delta, finish_reason: null }]) + frame([{ index: 0, delta: {}, finish_reason: shouldRecall || longTool || tailTool || previewTool ? "tool_calls" : "stop" }]) + frame([], options.warm ? simulateCache(bodies.at(-1)!) : { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 }) + "data: [DONE]\n\n");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cwd = await mkdtemp(join(tmpdir(), "pi-image-stats-"));
  const agentDir = join(cwd, "agent");
  await mkdir(agentDir);
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const configPath = join(agentDir, "session-trimmer.json");
  if (config) await writeFile(configPath, JSON.stringify(config));
  const model: Model<"openai-completions"> = {
    id: "fixture", name: "Fixture", provider: "image-stats-test", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, api: "openai-completions", input: ["text", "image"], reasoning: false,
    cost: options.warm ? { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: options.contextWindow ?? 128000, maxTokens: 4096,
  };
  const settings = SettingsManager.inMemory({ compaction: options.reserveTokens === undefined ? { enabled: false } : { enabled: true, reserveTokens: options.reserveTokens, keepRecentTokens: 100 }, retry: { enabled: false }, cacheWarming: "off" });
  const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: settings, noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
    extensionFactories: [pi => pi.registerProvider(model.provider, { baseUrl: model.baseUrl, api: model.api, apiKey: "local-fixture", models: [model] }),
      pi => pi.on("after_provider_response", event => { responseStatuses.push(event.status); }),
      ...(options.previews ? [(pi: import("@earendil-works/pi-coding-agent").ExtensionAPI) => {
        let next = 0;
        pi.registerTool({ name: "preview", label: "Preview", description: "Return the next preview image.", parameters: Type.Object({}), async execute() { const preview = options.previews?.[next++]; assert(preview); return { content: [preview], details: options.declaredPreviews ? { [PREVIEW_GROUP_DETAIL]: "view" } : {} }; } });
      }] : []),
      ...(options.warm ? [(pi: import("@earendil-works/pi-coding-agent").ExtensionAPI) => pi.registerTool({
        name: "long_result", label: "Long result", description: "Return a text result.", parameters: Type.Object({}),
        async execute() {
          return { content: [{ type: "text", text: "warm cache evidence ".repeat(2000) }],
            details: config?.trimTextResults ? { [TEXT_GROUP_DETAIL]: "fixture" } : {} };
        },
      })] : []),
      ...(options.tailImage ? [(pi: import("@earendil-works/pi-coding-agent").ExtensionAPI) => pi.registerTool({ name: "tail_result", label: "Tail image", description: "Return a second image.", parameters: Type.Object({}), async execute() { return { content: [tailImage], details: {} }; } })] : []), pi => imageContext(pi, { configPath })] });
  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, []);
  assert(loader.getExtensions().extensions.some(ext => ext.entryRenderers?.has(STATS_ENTRY)));
  const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, modelsStorePath: join(agentDir, "models-cache.json"), refreshOnCreate: false });
  const manager = SessionManager.create(cwd, join(agentDir, "sessions"));
  const seedIds = (options.seed ?? []).map(message => manager.appendMessage(message));
  if (options.seedEdit) manager.appendContextEdit(seedIds[options.seedEdit.index], options.seedEdit.replacement);
  const { session } = await createAgentSession({ cwd, agentDir, modelRuntime: runtime, model, resourceLoader: loader, settingsManager: settings, sessionManager: manager, noTools: "builtin" });
  t.after(() => session.dispose());
  const errors: string[] = [];
  await session.bindExtensions({ onError: error => errors.push(error.error) });
  t.after(() => assert.deepEqual(errors, []));
  const entries = () => session.sessionManager.getBranch().flatMap(entry => entry.type === "custom" && entry.customType === STATS_ENTRY ? [{ ...entry, data: entry.data as StatsEntryData }] : []);
  return { session, bodies, entries, configPath, simulatedUsage, responseStatuses };
}

test("settled tasks render durable cards, report recalls and token usage without entering model context", async t => {
  const { session, bodies, entries } = await setup(t, undefined, true);
  await session.prompt("Read the image", { images: [image] });
  assert.equal(entries().length, 1);
  const first = entries()[0].data;
  assert.equal(first.scope, "task");
  assert.equal(first.stats.imageBlocks, 1);
  assert.equal(first.stats.omittedImages, 0);
  assert.equal(first.stats.runtime.providerRequests, 1);
  assert.equal(first.stats.runtime.providerResponses, 1);
  assert.equal(first.stats.runtime.measuredPayloads, 0);
  assert.equal(first.stats.runtime.projectionCalls, 1);
  await session.prompt("Revisit the image");
  assert.equal(entries().length, 2, "one card per settled task, not per model request");
  const stats = entries()[1].data.stats;
  assert.deepEqual(bodies.map(imageCount), [1, 0, 1]);
  assert.equal(stats.eligibleProjections, 2);
  assert.equal(stats.imageBlocks, 3);
  assert.equal(stats.omittedImages, 2);
  assert.equal(stats.omittedBase64Bytes, 2 * image.data.length);
  assert.equal(stats.userImageBlocks, 2);
  assert.equal(stats.toolImageBlocks, 1);
  assert.equal(stats.userImageBase64Bytes + stats.toolImageBase64Bytes, stats.imageBase64Bytes);
  assert.equal(stats.runtime.providerRequests, 2);
  assert.equal(stats.runtime.providerResponses, 2);
  assert.equal(stats.runtime.timedResponses, 2);
  assert.equal(stats.runtime.toolResults, 1);
  assert.equal(stats.runtime.timedTools, 1);
  assert.equal(stats.runtime.toolErrors, 0);
  assert.equal(stats.runtime.settledTasks, 1);
  assert(stats.runtime.taskMs > 0);
  assert(stats.runtime.projectionMs >= stats.runtime.maxProjectionMs);
  assert(stats.referenceBytes > 0 && stats.referenceBytes < stats.omittedBase64Bytes);
  assert.equal(stats.recallAttempts, 1);
  assert.equal(stats.successfulRecalls, 1);
  assert.equal(stats.reportedTokens, 20);
  assert.equal(entries()[0].data.stats.omittedImages, 0, "earlier card is a snapshot");
  await session.prompt("/trimmer status");
  assert.equal(bodies.length, 3, "manual status does not call the model");
  const summary = entries().at(-1)!.data;
  assert.equal(summary.scope, "session");
  assert.equal(summary.stats.reportedTokens, 30);
  assert.equal(summary.stats.omittedImages, 2);
  await session.prompt("Finish");
  const sessionFile = session.sessionManager.getSessionFile();
  assert(sessionFile);
  const restored = SessionManager.open(sessionFile);
  assert.equal(restored.getBranch().filter(entry => entry.type === "custom" && entry.customType === STATS_ENTRY).length, entries().length, "cards survive reopening a file-backed session");
  assert(bodies.every(body => !body.includes(STATS_ENTRY) && !body.includes("Pi-reported total tokens") && !body.includes("omittedBase64Bytes")), "custom entries must not enter LLM requests");
  // Render the real registered card in compact and expanded form with a colorless theme.
  const theme = { bg: (_name: string, value: string) => value, fg: (_name: string, value: string) => value } as Theme;
  const opts = { expanded: false, keyHint: () => "", keyText: () => "" };
  const card = entries()[1];
  const compact = renderStatistics(card, opts, theme)!.render(100).join("\n");
  const expanded = renderStatistics(card, { ...opts, expanded: true }, theme)!.render(100).join("\n");
  assert(compact.includes("2 replaced"));
  assert(!compact.includes("Pi-reported"));
  assert(expanded.includes("Pi-reported total tokens: 20"));
  assert(expanded.includes("Provider hooks: 2 payloads"));
  assert(expanded.includes("JSON payload at hook: not measured"));
  // Previously persisted cards lack the new counters and cumulative budget.
  const legacy = JSON.parse(JSON.stringify(card));
  delete legacy.data.stats.deferredBase64Bytes;
  delete legacy.data.stats.selectiveProjections;
  delete legacy.data.stats.cumulativeBandwidthForces;
  delete legacy.data.stats.groupedPreviewImages;
  delete legacy.data.stats.ungroupedToolImages;
  delete legacy.data.stats.previewGroups;
  delete legacy.data.stats.replacedPreviewGroups;
  delete legacy.data.stats.runtime;
  delete legacy.data.stats.userImageBlocks;
  delete legacy.data.stats.userImageBase64Bytes;
  delete legacy.data.stats.toolImageBlocks;
  delete legacy.data.stats.toolImageBase64Bytes;
  delete legacy.data.config.measureRequestBytes;
  delete legacy.data.config.maxCumulativeDeferredBase64Bytes;
  const restoredCard = renderStatistics(legacy, { ...opts, expanded: true }, theme)!.render(100).join("\n");
  assert(restoredCard.includes("Pi-reported total tokens: 20"));
  assert(!restoredCard.includes("undefined") && !restoredCard.includes("NaN"));
});

test("opt-in payload measurements match actual HTTP JSON bytes and exclude unsent projections", async t => {
  const { session, bodies, entries } = await setup(t, { measureRequestBytes: true }, true);
  await session.prompt("Inspect the image.", { images: [image] });
  await session.prompt("Recall the original. 测量");
  const stats = entries().at(-1)!.data.stats.runtime;
  const taskBytes = bodies.slice(1).map(body => Buffer.byteLength(body));
  assert.equal(stats.providerRequests, taskBytes.length);
  assert.equal(stats.measuredPayloads, taskBytes.length);
  assert.equal(stats.payloadBytes, taskBytes.reduce((sum, bytes) => sum + bytes, 0));
  assert.equal(stats.maxPayloadBytes, Math.max(...taskBytes));
  assert(stats.measurementMs >= 0);
  const before = bodies.length;
  await session.agent.transformContext?.(session.messages);
  await session.prompt("/trimmer status");
  const total = entries().at(-1)!.data.stats.runtime;
  assert.equal(bodies.length, before);
  assert.equal(total.providerRequests, before);
  assert.equal(total.measuredPayloads, before);
  assert.equal(total.payloadBytes, bodies.reduce((sum, body) => sum + Buffer.byteLength(body), 0));
  assert(total.projectionCalls > total.providerRequests);
  const durable = JSON.stringify(entries());
  assert(!durable.includes(image.data) && !durable.includes("Recall the original") && !durable.includes("local-fixture"));
});

test("payload diagnostics handle text-only tasks and unsuccessful requests", async t => {
  const { session, bodies, entries, responseStatuses } = await setup(t, { measureRequestBytes: true }, false, { httpFailureAt: 2 });
  await session.prompt("A text-only task.");
  assert.equal(entries().at(-1)!.data.stats.runtime.providerRequests, 1);
  assert.equal(entries().at(-1)!.data.stats.runtime.payloadBytes, Buffer.byteLength(bodies[0]));
  await session.prompt("A rejected task.");
  await session.prompt("/trimmer status");
  const runtime = entries().at(-1)!.data.stats.runtime;
  assert.equal(runtime.providerRequests, 2);
  assert.equal(runtime.measuredPayloads, 2);
  assert.equal(bodies.length, 2);
  // Pi 1.6.1 added HTTP error responses to the OpenAI adapter's response hook.
  const reportedFailure = responseStatuses.includes(400);
  assert.deepEqual(responseStatuses, reportedFailure ? [200, 400] : [200]);
  assert.equal(runtime.providerResponses, responseStatuses.length);
  assert.equal(runtime.nonSuccessResponses, reportedFailure ? 1 : 0);
  assert.equal(runtime.lastHttpStatus, responseStatuses.at(-1));
  assert.equal(runtime.assistantErrors, 1);
});

test("a failed recall is counted as a tool error even without image projections", async t => {
  const { session, bodies, entries } = await setup(t, undefined, true);
  await session.prompt("First text task.");
  await session.prompt("Attempt to retrieve a missing image.");
  assert.equal(bodies.length, 3);
  const stats = entries().at(-1)!.data.stats;
  assert.equal(stats.runtime.toolResults, 1);
  assert.equal(stats.runtime.toolErrors, 1);
  assert.equal(stats.recallAttempts, 1);
  assert.equal(stats.successfulRecalls, 0);
});

test("unserializable payloads are not recorded as zero-byte requests", () => {
  const value = { text: "测试\n" };
  assert.equal(measureProviderPayload(value), Buffer.byteLength(JSON.stringify(value)));
  assert.equal(measureProviderPayload(undefined), undefined);
  const cyclic: { self?: unknown } = {};
  cyclic.self = cyclic;
  assert.equal(measureProviderPayload(cyclic), undefined);
});

test("configuration and display commands control cards independently of trimming", async t => {
  const { session, bodies, entries, configPath } = await setup(t, { enabled: true, display: "off" });
  await session.prompt("Inspect", { images: [image] });
  await session.prompt("Continue");
  assert.equal(entries().length, 0);
  assert.deepEqual(bodies.map(imageCount), [1, 0]);
  await session.prompt("/trimmer status");
  assert.equal(entries().length, 1);
  assert.equal(entries()[0].data.stats.omittedImages, 1);
  await session.prompt("/trimmer display summary");
  await session.prompt("One more question");
  assert.equal(entries().length, 2);
  assert.equal(entries()[1].data.scope, "task");
  await session.prompt("/trimmer display off");
  await session.prompt("Finish");
  assert.equal(entries().length, 2);
  assert.deepEqual(bodies.map(imageCount), [1, 0, 0, 0]);
  assert.deepEqual(readTrimConfig(configPath), { ...defaultConfig, display: "off" }, "slash commands change only current session");
});

test("disabled trimming emits an explanatory card only when images are relevant", async t => {
  const { session, bodies, entries } = await setup(t, { enabled: false, display: "summary" });
  await session.prompt("Text only");
  assert.equal(entries().length, 0);
  await session.prompt("Inspect", { images: [image] });
  await session.prompt("Follow up");
  assert.equal(entries().length, 2);
  assert.deepEqual(bodies.map(imageCount), [0, 1, 1]);
  assert.equal(entries()[1].data.stats.bypassReasons.disabled, 1);
  assert.equal(entries()[1].data.stats.omittedImages, 0);
  await session.prompt("/trimmer on");
  await session.prompt("Continue");
  assert.equal(imageCount(bodies.at(-1)!), 0);
  assert.equal(entries()[2].data.stats.omittedImages, 1);
});

test("rotation commands preserve warm-cache deferral for text results", async t => {
  const { session, bodies, simulatedUsage } = await setup(t, { trimTextResults: true }, false, { warm: true, warmAgainAt: 3 });
  const textResults = (body: string) => JSON.parse(body).messages.filter((message: { role: string; content: unknown }) =>
    message.role === "tool" && JSON.stringify(message.content).includes("warm cache evidence")).length;
  await session.prompt("Collect the first result");
  await session.prompt("Collect another result in the same group");
  assert(simulatedUsage.at(-1)!.cached > 0);
  assert.equal(textResults(bodies.at(-1)!), 2);

  await session.prompt("/trimmer rotation off");
  await session.prompt("Continue with both results");
  assert.equal(textResults(bodies.at(-1)!), 2, "the image setting must preserve text deferral");
});


test("configuration validates display mode and enable flag", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-image-stats-config-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const file = join(cwd, "session-trimmer.json");
  assert.deepEqual(readTrimConfig(file), defaultConfig);
  const workspaceBaseDir = join(cwd, "artifacts");
  await writeFile(file, JSON.stringify({ workspaceBaseDir }));
  assert.deepEqual(readTrimConfig(file), { ...defaultConfig, workspaceBaseDir });
  for (const value of ["relative/path", "", null, 1, "bad\0path"]) {
    await writeFile(file, JSON.stringify({ workspaceBaseDir: value }));
    assert.throws(() => readTrimConfig(file), /workspaceBaseDir must be an absolute directory path/);
  }
  for (const sandboxMode of [true, false]) {
    await writeFile(file, JSON.stringify({ workspaceBaseDir, sandboxMode }));
    assert.deepEqual(readTrimConfig(file), { ...defaultConfig, workspaceBaseDir, sandboxMode });
  }
  for (const value of ["false", 0, null]) {
    await writeFile(file, JSON.stringify({ workspaceBaseDir, sandboxMode: value }));
    assert.throws(() => readTrimConfig(file), /sandboxMode must be a boolean/);
  }
  await writeFile(file, '{"sandboxMode":true}');
  assert.throws(() => readTrimConfig(file), /requires workspaceBaseDir/);
  await writeFile(file, '{"workspacePerSession":false}');
  assert.throws(() => readTrimConfig(file), /no longer supported/);
  await writeFile(file, '{"enabled":false}');
  assert.deepEqual(readTrimConfig(file), { ...defaultConfig, enabled: false });
  await writeFile(file, '{"enabled":"false"}');
  assert.throws(() => readTrimConfig(file), /enabled must be a boolean/);
  await writeFile(file, '{"trimPreviewImages":false}');
  assert.deepEqual(readTrimConfig(file), { ...defaultConfig, trimPreviewImages: false });
  await writeFile(file, '{"trimPreviewImages":"false"}');
  assert.throws(() => readTrimConfig(file), /trimPreviewImages must be a boolean/);
  await writeFile(file, '{"display":"live"}');
  assert.throws(() => readTrimConfig(file), /display must be summary or off/);
  await writeFile(file, '{"measureRequestBytes":true}');
  assert.deepEqual(readTrimConfig(file), { ...defaultConfig, measureRequestBytes: true });
  await writeFile(file, '{"measureRequestBytes":"true"}');
  assert.throws(() => readTrimConfig(file), /measureRequestBytes must be a boolean/);
  await writeFile(file, '{"cacheHorizonRequests":0}');
  assert.throws(() => readTrimConfig(file), /positive integer/);
  await writeFile(file, '{"maxDeferredBase64Bytes":-1}');
  assert.throws(() => readTrimConfig(file), /non-negative integer/);
  for (const value of [-1, 1.5, "0", Number.MAX_SAFE_INTEGER + 1]) {
    await writeFile(file, JSON.stringify({ maxCumulativeDeferredBase64Bytes: value }));
    assert.throws(() => readTrimConfig(file), /maxCumulativeDeferredBase64Bytes must be a non-negative integer/);
  }
  await writeFile(file, JSON.stringify({ replaceableImageTools: ["preview"], replaceableReadPaths: ["preview.png"], replaceableReadDirs: ["preview"], cacheAware: false, maxRequestImages: 20 }));
  assert.deepEqual(readTrimConfig(file), { ...defaultConfig, cacheAware: false, maxRequestImages: 20 });
  for (const value of [-1, 1.5, "10", true]) {
    await writeFile(file, JSON.stringify({ maxRequestImages: value }));
    assert.throws(() => readTrimConfig(file), /maxRequestImages must be a non-negative integer/);
    await writeFile(file, JSON.stringify({ maxRequestImageBytes: value }));
    assert.throws(() => readTrimConfig(file), /maxRequestImageBytes must be a non-negative integer/);
  }
  for (const value of [0, 1.5, "10"]) {
    await writeFile(file, JSON.stringify({ imageOffloadCountQuantum: value }));
    assert.throws(() => readTrimConfig(file), /imageOffloadCountQuantum must be a positive integer/);
    await writeFile(file, JSON.stringify({ imageOffloadByteQuantum: value }));
    assert.throws(() => readTrimConfig(file), /imageOffloadByteQuantum must be a positive integer/);
  }
  await writeFile(file, '{"maxRequestImages":20,"maxRequestImageBytes":10485760,"imageOffloadCountQuantum":4,"imageOffloadByteQuantum":2621440}');
  assert.deepEqual(readTrimConfig(file), { ...defaultConfig, maxRequestImages: 20, maxRequestImageBytes: 10485760, imageOffloadCountQuantum: 4, imageOffloadByteQuantum: 2621440 });
  await writeFile(file, '{"cacheAware":false,"compactionGuard":false,"cacheHorizonRequests":8,"maxDeferredBase64Bytes":0,"maxCumulativeDeferredBase64Bytes":0}');
  assert.deepEqual(readTrimConfig(file), { ...defaultConfig, cacheAware: false, compactionGuard: false, cacheHorizonRequests: 8, maxDeferredBase64Bytes: 0, maxCumulativeDeferredBase64Bytes: 0 });
});

test("a new attachment of a historical image remains visible without an explicit recall", async t => {
  const { session, bodies, entries } = await setup(t);
  await session.prompt("First inspection", { images: [image] });
  await session.prompt("Inspect the same original again", { images: [image] });
  assert.deepEqual(bodies.map(imageCount), [1, 1]);
  assert.equal(entries().at(-1)!.data.stats.imageBlocks, 2);
  assert.equal(entries().at(-1)!.data.stats.omittedImages, 1);
  assert.equal(entries().at(-1)!.data.stats.recallAttempts, 0);
  await session.prompt("Continue without images");
  assert.deepEqual(bodies.map(imageCount), [1, 1, 0]);
});


test("warm-cache deferral preserves a small historical image in the actual SDK request and reports economics", async t => {
  const { session, bodies, entries } = await setup(t, undefined, false, { warm: true });
  await session.prompt("Inspect this image and collect the long result", { images: [image] });
  assert.equal(bodies.length, 2);
  await session.prompt("Continue with the text result");
  assert.deepEqual(bodies.map(imageCount), [1, 1, 1]);
  const stats = entries().at(-1)!.data.stats;
  assert.equal(stats.cacheDeferrals, 1);
  assert.equal(stats.deferredBase64Bytes, image.data.length);
  assert.equal(stats.lastCacheDecision?.reason, "deferred");
  assert(stats.lastCacheDecision!.estimatedRewriteCost! > stats.lastCacheDecision!.estimatedReadSavings!);
  assert(stats.cacheReadTokens > 0);
  const theme = { bg: (_name: string, value: string) => value, fg: (_name: string, value: string) => value } as Theme;
  const rendered = renderStatistics(entries().at(-1)!, { expanded: true, keyHint: () => "", keyText: () => "" }, theme)!.render(110).join("\n");
  assert(rendered.includes("Latest cache decision: deferred"));
  assert(rendered.includes("Estimated rewrite cost:"));
  assert(rendered.includes("break-even:"));
  assert(rendered.includes("Reported cache-read ratio:"));
  assert(rendered.includes("Cache-deferred Base64:"));
  assert(rendered.includes("Cumulative deferred-byte budget:"));
});

test("bandwidth limit forces a trim despite a warm cache", async t => {
  const { session, bodies, entries } = await setup(t, { maxDeferredBase64Bytes: 0 }, false, { warm: true });
  await session.prompt("Inspect and collect the result", { images: [image] });
  await session.prompt("Continue");
  assert.deepEqual(bodies.map(imageCount), [1, 1, 0]);
  assert.equal(entries().at(-1)!.data.stats.lastCacheDecision?.reason, "bandwidth limit");
});

test("warm cache selectively trims a late historical image without invalidating the expensive early prefix", async t => {
  const retained = await setup(t, { enabled: false }, false, { warm: true, tailImage: true });
  const immediate = await setup(t, { cacheAware: false }, false, { warm: true, tailImage: true });
  const selective = await setup(t, undefined, false, { warm: true, tailImage: true });
  for (const trial of [retained, immediate, selective]) {
    await trial.session.prompt("Inspect this image and collect the long result and second image", { images: [image] });
  }
  const { bodies, entries } = selective;
  assert.deepEqual(bodies.map(imageCount), [1, 1, 1]);
  assert.deepEqual(bodies.map(tailImageCount), [0, 0, 1]);
  for (const trial of [retained, immediate, selective]) await trial.session.prompt("Continue with the text result");
  assert.equal(imageCount(bodies.at(-1)!), 1, "early image retained for the expensive cached suffix");
  assert.equal(tailImageCount(bodies.at(-1)!), 0, "late image was economical to replace");
  const stats = entries().at(-1)!.data.stats;
  assert.equal(stats.lastCacheDecision?.reason, "selective");
  assert.equal(stats.selectiveProjections, 1);
  assert.equal(stats.cacheDeferrals, 1);
  assert.equal(stats.deferredBase64Bytes, image.data.length);
  assert.equal(stats.omittedBase64Bytes, tailImage.data.length);

  for (const trial of [retained, immediate, selective]) {
    for (let i = 0; i < 3; i++) await trial.session.prompt(`Text follow-up ${i}`);
    assert.equal(trial.bodies.length, 7);
  }
  assert.deepEqual(retained.bodies.map(tailImageCount), [0, 0, 1, 1, 1, 1, 1]);
  assert.deepEqual(immediate.bodies.map(imageCount), [1, 1, 1, 0, 0, 0, 0]);
  assert.deepEqual(selective.bodies.map(imageCount), [1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(selective.bodies.map(tailImageCount), [0, 0, 1, 0, 0, 0, 0]);
  const cost = (trial: typeof selective) => trial.simulatedUsage.reduce((sum, usage) => sum + (2 * usage.input + 0.1 * usage.cached) / 1e6, 0);
  const bytes = (trial: typeof selective) => trial.bodies.reduce((sum, body) => sum + Buffer.byteLength(body), 0);
  assert(cost(selective) < cost(immediate));
  assert(bytes(selective) < bytes(retained));
  console.log(`Selective synthetic prefix-cache scenario: retained $${cost(retained).toFixed(6)} / ${bytes(retained)} B; immediate $${cost(immediate).toFixed(6)} / ${bytes(immediate)} B; selective $${cost(selective).toFixed(6)} / ${bytes(selective)} B (7 requests each, simulated input/cache cost, not billing).`);
});

test("long text preceding an image in the same user message remains identical when the image is trimmed", async t => {
  const { session, bodies, entries } = await setup(t, undefined, false, { warm: true });
  await session.prompt("Warm the text context");
  const text = "This user content precedes its attachment. ".repeat(700);
  await session.prompt(text, { images: [image] });
  await session.prompt("Continue");
  assert.deepEqual(bodies.map(imageCount), [0, 0, 1, 0]);
  const attachedUser = JSON.parse(bodies[2]).messages.find((message: { content: unknown }) => JSON.stringify(message.content).includes(image.data));
  const trimmedUser = JSON.parse(bodies[3]).messages.find((message: { content: unknown }) => JSON.stringify(message.content).includes(imageId(image)));
  assert.deepEqual(attachedUser.content[0], trimmedUser.content[0], "the actual serialized text block before the image is unchanged");
  assert.equal(entries().at(-1)!.data.stats.lastCacheDecision?.reason, "economic");
});

test("cumulative bandwidth budget counts issued deferred projections, forces a trim, and resets for a new deferral", async t => {
  const limit = image.data.length * 2 + 1;
  const { session, bodies, entries } = await setup(t, { maxCumulativeDeferredBase64Bytes: limit }, false, { warm: true, warmAgainAt: 6 });
  await session.prompt("Inspect and collect the result", { images: [image] });
  await session.prompt("Text-only follow-up one");
  assert.equal(entries().at(-1)!.data.stats.deferredBase64Bytes, image.data.length);
  const preview = await session.agent.transformContext?.(session.messages);
  assert(preview);
  assert.equal(bodies.length, 3, "a projection preview does not send a provider request");
  await session.prompt("/trimmer status");
  assert.equal(bodies.length, 3, "status must not consume the bandwidth budget");
  assert.equal(entries().at(-1)!.data.stats.deferredBase64Bytes, image.data.length);
  await session.prompt("Text-only follow-up two");
  assert.deepEqual(bodies.map(imageCount), [1, 1, 1, 1]);
  await session.prompt("Text-only follow-up three");
  assert.deepEqual(bodies.map(imageCount), [1, 1, 1, 1, 0]);
  assert.equal(entries().at(-1)!.data.stats.lastCacheDecision?.reason, "cumulative bandwidth limit");
  assert.equal(entries().at(-1)!.data.stats.cumulativeBandwidthForces, 1);
  await session.prompt("/trimmer status");
  assert.equal(entries().at(-1)!.data.stats.deferredBase64Bytes, 2 * image.data.length);
  assert.equal(entries().at(-1)!.data.stats.cumulativeBandwidthForces, 1);
  await session.prompt("Inspect the original and collect a new long result", { images: [image] });
  await session.prompt("Follow up on the new result");
  assert.equal(imageCount(bodies.at(-1)!), 1, "a new deferral after the prior force receives a fresh budget");
  assert.equal(entries().at(-1)!.data.stats.deferredBase64Bytes, image.data.length);
  await session.prompt("/trimmer status");
  assert.equal(entries().at(-1)!.data.stats.deferredBase64Bytes, 3 * image.data.length, "session statistics remain cumulative even when the budget resets");
});

test("zero cumulative budget immediately trims a warm-cache historical image", async t => {
  const { session, bodies, entries } = await setup(t, { maxCumulativeDeferredBase64Bytes: 0 }, false, { warm: true });
  await session.prompt("Inspect and collect the result", { images: [image] });
  await session.prompt("Continue");
  assert.deepEqual(bodies.map(imageCount), [1, 1, 0]);
  assert.equal(entries().at(-1)!.data.stats.cumulativeBandwidthForces, 1);
  assert.equal(entries().at(-1)!.data.stats.deferredBase64Bytes, 0);
});

test("a reattached warm historical image remains visible exactly once in the active request", async t => {
  const { session, bodies, entries } = await setup(t, undefined, false, { warm: true });
  await session.prompt("Inspect and collect the result", { images: [image] });
  await session.prompt("Continue without a new image");
  assert.equal(imageCount(bodies.at(-1)!), 1, "historical image was retained by the cache policy");
  await session.prompt("Inspect the original again", { images: [image] });
  assert.equal(imageCount(bodies.at(-1)!), 1, "only the active attachment remains a raw image");
  const payload = JSON.parse(bodies.at(-1)!);
  const latestUser = payload.messages.findLast((message: { role: string }) => message.role === "user");
  assert(JSON.stringify(latestUser).includes(image.data));
  const stats = entries().at(-1)!.data.stats;
  assert.equal(stats.omittedImages, 1);
  assert.equal(stats.recallAttempts, 0);
});

test("Pi threshold compaction is deferred when historical image trimming restores headroom; manual compaction remains available", async t => {
  const seed = Array.from({ length: 4 }, (_, i) => [
    { role: "user", timestamp: i * 2 + 1, content: [{ ...image }] },
    { ...fauxAssistantMessage("Done."), timestamp: i * 2 + 2, stopReason: "stop" },
  ]).flat() as Parameters<SessionManager["appendMessage"]>[0][];
  const withoutGuard = await setup(t, { compactionGuard: false }, false, { seed, contextWindow: 2400, reserveTokens: 500 });
  await withoutGuard.session.prompt("Continue without images");
  assert.equal(withoutGuard.bodies.length, 2, "native compaction makes one summary request and one normal request");
  assert(withoutGuard.session.sessionManager.getBranch().some(entry => entry.type === "compaction"));
  const { session, bodies, entries } = await setup(t, { compactionGuard: true }, false, { seed, contextWindow: 2400, reserveTokens: 500 });
  await session.prompt("Continue without images");
  assert.equal(bodies.length, 1, "no extra summary provider request");
  assert.equal(imageCount(bodies[0]), 0);
  assert.equal(session.sessionManager.getBranch().filter(entry => entry.type === "compaction").length, 0);
  await session.prompt("/trimmer status");
  assert(entries().at(-1)!.data.stats.deferredCompactions >= 1);
  await session.compact();
  assert.equal(session.sessionManager.getBranch().filter(entry => entry.type === "compaction").length, 1);
  await session.prompt("/trimmer status");
  assert.equal(entries().at(-1)!.data.stats.nativeCompactions, 1);
  assert.equal(entries().at(-1)!.data.stats.nativeCompactionUsageRecords, 1);
  assert(entries().at(-1)!.data.stats.nativeCompactionTokens > 0);
});


test("native threshold guard ignores usage invalidated by a persisted context edit", async t => {
  const usage = { input: 5000, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 5010, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const seed = Array.from({ length: 4 }, (_, i) => [
    { role: "user", timestamp: i * 2 + 1, content: [image] },
    { ...fauxAssistantMessage("Done."), timestamp: i * 2 + 2, stopReason: "stop", usage },
  ]).flat() as Parameters<SessionManager["appendMessage"]>[0][];
  const options = { seed, seedEdit: { index: 6, replacement: { content: [image, { type: "text" as const, text: "Updated context" }] } }, contextWindow: 2400, reserveTokens: 500 };
  const native = await setup(t, { compactionGuard: false }, false, options);
  const guarded = await setup(t, { compactionGuard: true }, false, options);
  await native.session.prompt("Continue without images");
  await guarded.session.prompt("Continue without images");
  assert.equal(native.bodies.length, 2);
  assert.equal(guarded.bodies.length, 1);
  assert.equal(imageCount(guarded.bodies[0]), 0);
  assert.equal(guarded.session.sessionManager.getBranch().filter(entry => entry.type === "compaction").length, 0);
  await guarded.session.prompt("/trimmer status");
  assert(guarded.entries().at(-1)!.data.stats.deferredCompactions > 0);
});


test("cache-aware policy reduces simulated prefix-rebuild cost at the expense of bounded small-image traffic", async t => {
  const balanced = await setup(t, undefined, false, { warm: true });
  const immediate = await setup(t, { cacheAware: false }, false, { warm: true });
  for (const trial of [balanced, immediate]) {
    await trial.session.prompt("Inspect and collect the result", { images: [image] });
    for (let i = 0; i < 3; i++) await trial.session.prompt(`Text-only follow-up ${i}`);
    assert.equal(trial.bodies.length, 5);
  }
  assert.deepEqual(balanced.bodies.map(imageCount), [1, 1, 1, 1, 1]);
  assert.deepEqual(immediate.bodies.map(imageCount), [1, 1, 0, 0, 0]);
  const cost = (trial: typeof balanced) => trial.simulatedUsage.reduce((sum, usage) => sum + (2 * usage.input + 0.1 * usage.cached) / 1e6, 0);
  const bytes = (trial: typeof balanced) => trial.bodies.reduce((sum, body) => sum + Buffer.byteLength(body), 0);
  assert(cost(balanced) < cost(immediate));
  assert(bytes(balanced) > bytes(immediate));
  console.log(`Synthetic prefix-cache scenario: immediate $${cost(immediate).toFixed(6)} / ${bytes(immediate)} B; balanced $${cost(balanced).toFixed(6)} / ${bytes(balanced)} B (simulated input/cache cost, not billing).`);
});

test("Pi SDK sends fewer intermediate image bytes across 55 tool calls and recalls the original from disk-backed history", async t => {
  const images = Array.from({ length: 60 }, (_, i): ImageContent => {
    const type = Buffer.from("tEXt"), data = Buffer.from(`Fixture\0${String(i).padStart(2, "0")}`);
    const chunk = Buffer.alloc(data.length + 12);
    chunk.writeUInt32BE(data.length);
    type.copy(chunk, 4); data.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(Buffer.concat([type, data])), 8 + data.length);
    return { type: "image", mimeType: "image/png", data: Buffer.concat([fixture.subarray(0, -12), chunk, fixture.subarray(-12)]).toString("base64") };
  });
  const references = images.slice(0, 5), previews = images.slice(5);
  const baseline = await setup(t, { display: "off" }, true, { previews });
  const optimized = await setup(t, {}, true, { previews, declaredPreviews: true });
  for (const trial of [baseline, optimized]) {
    await trial.session.prompt("Review the reference images and preview updates", { images: references });
    assert.equal(trial.bodies.length, 57);
    const persisted = SessionManager.open(trial.session.sessionManager.getSessionFile()!);
    const serialized = JSON.stringify(persisted.getBranch());
    for (const original of images) assert(serialized.includes(original.data), "the original image persists in the session file");
    assert(trial.bodies.at(-1)!.includes(previews[0].data), "the original first preview is available after recall");
  }
  const metrics = (bodies: string[]) => bodies.reduce((total, body) => {
    const blocks = [...body.matchAll(/data:image\/[^;"\s]+;base64,([A-Za-z0-9+/=]+)/g)];
    return { blocks: total.blocks + blocks.length, bytes: total.bytes + blocks.reduce((n, m) => n + m[1].length, 0), json: total.json + Buffer.byteLength(body) };
  }, { blocks: 0, bytes: 0, json: 0 });
  const untrimmed = metrics(baseline.bodies), trimmed = metrics(optimized.bodies);
  assert.equal(untrimmed.blocks, 1880);
  assert.equal(trimmed.blocks, 342);
  assert(trimmed.bytes < untrimmed.bytes * 0.2);
  for (let i = 1; i <= previews.length; i++) {
    const body = optimized.bodies[i];
    for (const reference of references) assert(body.includes(reference.data));
    assert(body.includes(previews[i - 1].data));
    if (i > 1) assert(!body.includes(previews[0].data));
  }
  const stats = optimized.entries().at(-1)!.data.stats;
  assert.equal(stats.successfulRecalls, 1);
  assert.equal(stats.groupedPreviewImages, 55);
  assert.equal(stats.ungroupedToolImages, 0, "user attachments and recalls are not preview observations");
  assert.equal(stats.previewGroups, 1);
  assert.equal(stats.replacedPreviewGroups, 1);
  const card = renderStatistics(optimized.entries().at(-1)!, { expanded: false, keyHint: () => "", keyText: () => "" }, { bg: (_name: string, value: string) => value, fg: (_name: string, value: string) => value } as Theme)!.render(100).join("\n");
  assert(card.includes("55 grouped / 0 ungrouped") && card.includes("1/1 with replacements"));
  await optimized.session.prompt("/trimmer status");
  assert.equal(optimized.bodies.length, 57);
  assert.equal(optimized.entries().at(-1)!.data.stats.groupedPreviewImages, 55);
  console.log(`SDK 60-image workload: ${untrimmed.blocks} → ${trimmed.blocks} blocks; ${untrimmed.bytes} → ${trimmed.bytes} Base64 bytes; ${untrimmed.json} → ${trimmed.json} serialized request bytes; 57 requests each (mock model).`);
});


test("request budget controls actual SDK payloads in batches and preserves recalled and attached images", async t => {
  const previews = (await previewFixtures()).slice(1, 7);
  const reference = image;
  const budget = { maxRequestImages: 3, imageOffloadCountQuantum: 2 };
  const baseline = await setup(t, undefined, true, { warm: true, previews });
  const candidate = await setup(t, budget, true, { warm: true, previews });
  for (const trial of [baseline, candidate]) await trial.session.prompt("Inspect successive images and recall the first one.", { images: [reference] });
  const visible = (body: string) => [reference, ...previews].flatMap((block, index) => body.includes(block.data) ? [index] : []);
  assert.deepEqual(candidate.bodies.map(visible), [[0], [0, 1], [0, 1, 2], [0, 3], [0, 3, 4], [0, 5], [0, 5, 6], [0, 1, 6]]);
  assert.equal(candidate.entries().at(-1)!.data.stats.successfulRecalls, 1);
  assert.equal(candidate.entries().at(-1)!.data.stats.budgetExceededProjections, 0);
  assert.equal(candidate.entries().at(-1)!.data.stats.ungroupedToolImages, 6);
  assert.equal(candidate.entries().at(-1)!.data.stats.replacedPreviewGroups, 0, "budget replacements are not group replacements");
  const persisted = await readFile(candidate.session.sessionManager.getSessionFile()!, "utf8");
  assert([reference, ...previews].every(block => persisted.includes(block.data)));
  const totals = (trial: typeof candidate) => trial.bodies.reduce((sum, body) => sum + [...body.matchAll(/data:image\/[^;"\s]+;base64,([A-Za-z0-9+/=]+)/g)].reduce((bytes, match) => bytes + match[1].length, 0), 0);
  assert(totals(candidate) < totals(baseline));
  console.log(`Request budget SDK workflow: ${totals(baseline)} → ${totals(candidate)} Base64 bytes (${candidate.bodies.length} requests each, simulated warm cache).`);
  await candidate.session.prompt("Finish the previous task.");
  for (const block of previews.slice(1, 5)) assert(!candidate.bodies.at(-1)!.includes(block.data), "deployed image references must not be restored to keep a stale prefix");
  const stats = candidate.entries().at(-1)!.data.stats;
  const actualDeferred = [reference, ...previews].filter(block => candidate.bodies.at(-1)!.includes(block.data)).reduce((sum, block) => sum + block.data.length, 0);
  assert.equal(stats.deferredBase64Bytes, actualDeferred);
});

test("request budget overrides an uneconomic lifecycle trim and records the actual warm-cache prefix", async t => {
  const { session, bodies, entries } = await setup(t, { maxRequestImages: 1, imageOffloadCountQuantum: 1 }, false, { warm: true });
  await session.prompt("Inspect and collect a long result", { images: [image] });
  await session.prompt("Inspect the new attachment", { images: [tailImage] });
  assert.deepEqual(bodies.map(imageCount), [1, 1, 0]);
  assert.equal(tailImageCount(bodies.at(-1)!), 1);
  const stats = entries().at(-1)!.data.stats;
  assert.equal(stats.budgetImages, 1);
  assert.equal(stats.deferredBase64Bytes, 0);
  assert.equal(stats.lastCacheDecision?.reason, "request image budget");
  assert.equal(stats.lastCacheDecision?.budgetApplied, true);
  await session.prompt("Continue without new images");
  assert.equal(imageCount(bodies.at(-1)!), 0, "the actual prior reference remains deployed");
  const finalStats = entries().at(-1)!.data.stats;
  assert.equal(finalStats.deferredBase64Bytes, tailImageCount(bodies.at(-1)!) * tailImage.data.length);
});

test("an infeasible budget keeps all new attachments and reports the unmet target", async t => {
  const { session, bodies, entries } = await setup(t, { cacheAware: false, maxRequestImages: 1 });
  await session.prompt("Compare both attachments", { images: [image, tailImage] });
  assert.equal(imageCount(bodies[0]), 1);
  assert.equal(tailImageCount(bodies[0]), 1);
  assert.equal(entries()[0].data.stats.budgetExceededProjections, 1);
  assert.equal(entries()[0].data.stats.budgetImages, 0);
});


test("byte-only request target limits actual SDK Base64 while retaining the newest tool result", async t => {
  const previews = (await previewFixtures()).slice(1, 6);
  const limit = image.data.length + Math.max(...previews.map(block => block.data.length));
  const { session, bodies, entries } = await setup(t, { maxRequestImageBytes: limit, imageOffloadByteQuantum: 1 }, false, { previews });
  await session.prompt("Inspect these tool images.", { images: [image] });
  for (const [index, body] of bodies.entries()) {
    const bytes = [...body.matchAll(/data:image\/[^;"\s]+;base64,([A-Za-z0-9+/=]+)/g)].reduce((sum, match) => sum + match[1].length, 0);
    assert(bytes <= limit && body.includes(image.data));
    if (index) assert(body.includes(previews[index - 1].data));
  }
  assert(entries().at(-1)!.data.stats.budgetBytes > 0);
  assert.equal(entries().at(-1)!.data.stats.budgetExceededProjections, 0);
});
