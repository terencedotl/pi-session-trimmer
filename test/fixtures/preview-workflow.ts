import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ImageContent, Model } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { PREVIEW_GROUP_DETAIL, READ_PREVIEW_DIR_DETAIL } from "../../src/image-context.ts";
import { STATS_ENTRY, type StatsEntryData } from "../../src/statistics.ts";

type Extension = (pi: ExtensionAPI, options: { configPath: string; previewBaseDir?: string }) => void;
const input = (n: number) => `input-${n}.png`;
export async function previewFixtures(): Promise<ImageContent[]> {
  return Promise.all(Array.from({ length: 11 }, async (_, n) => ({
    type: "image" as const, mimeType: "image/png", data: (await readFile(new URL(`./preview-images/${n}.png`, import.meta.url))).toString("base64"),
  })));
}

export async function runPreviewWorkflow(extension: Extension | undefined, config: object, images: readonly ImageContent[], cacheMode: "cold" | "warm" = "cold", strict = false, nativeOnly = false, expectWorkspace = strict, forcePrompt = false, overrideRoot = false, layout: "current" | "previous" | "legacy" = "current") {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "pi-preview-groups-")));
  const agentDir = join(cwd, "agent");
  await mkdir(agentDir);
  const previewBaseDir = overrideRoot ? join(cwd, "workspace") : join(agentDir, layout === "legacy" ? "image-context-trimmer" : "session-trimmer", ...(layout === "current" ? [] : ["sessions"]));
  const manager = SessionManager.create(cwd, join(agentDir, "sessions"));
  const root = join(previewBaseDir, manager.getSessionId(), ...(layout === "previous" ? ["workspace", "previews"] : ["previews"]));
  const configPath = join(agentDir, layout === "legacy" ? "image-context-trimmer.json" : "session-trimmer.json");
  await writeFile(configPath, JSON.stringify({ display: "off", ...config }));
  for (const [n, image] of images.entries()) await writeFile(join(cwd, input(n)), Buffer.from(image.data, "base64"));

  const read = (path: string, image: number, group?: string) => ({ name: "read", args: { path }, image, group });
  const copy = (n: number, path: string) => ({ name: "bash", args: { command: `mkdir -p ${JSON.stringify(dirname(path))} && cp ${input(n)} ${JSON.stringify(path)}` }, image: undefined, group: undefined });
  const capture = (n: number, group: string) => ({ name: "capture_preview", args: { n, group }, image: n, group: "tool:" + group });
  const desktop = (n: number) => join(root, "desktop", `${n}.png`);
  const mobile = (n: number) => join(root, "mobile", `${n}.png`);
  const steps = [
    copy(1, desktop(1)), read(desktop(1), 1, "read:desktop"), read(input(2), 2),
    copy(3, mobile(1)), read(mobile(1), 3, "read:mobile"),
    capture(4, "desktop"), capture(5, "mobile"),
    copy(6, desktop(2)), read(desktop(2), 6, "read:desktop"),
    capture(7, "desktop"), read(input(8), 8),
    copy(9, mobile(2)), read(mobile(2), 9, "read:mobile"), capture(10, "mobile"),
  ].filter(step => !nativeOnly || step.name !== "capture_preview");
  const originalIndices = [0, ...steps.flatMap(step => step.image === undefined ? [] : [step.image])];
  const required = new Set([0]);
  const latest = new Map<string, number>();
  const requests: { jsonBytes: number; base64Bytes: number; blocks: number; visible: number[]; required: number[]; cacheRead: number }[] = [];
  let prefix: { key: string; tokens: number }[] = [];
  let serverError: unknown;
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString("utf8"), payload = JSON.parse(body);
      const index = requests.length;
      if (expectWorkspace && index === 0) {
        assert(existsSync(root), "Trimmer must create its workspace before the first tool call");
        assert(body.includes(root) && body.includes("image_context_trimmer"), "The actual model request must include workspace guidance");
      }
      const previous = steps[index - 1];
      if (previous?.image !== undefined) {
        if (previous.group) latest.set(previous.group, previous.image);
        else required.add(previous.image);
      }
      const wanted = [...required, ...latest.values()].sort((a, b) => a - b);
      const blocks = [...body.matchAll(/data:image\/[^;"\s]+;base64,([A-Za-z0-9+/=]+)/g)].map(match => match[1]);
      const visible = blocks.map(data => images.findIndex(image => image.data === data)).sort((a, b) => a - b);
      assert(!visible.includes(-1), "Unexpected encoded image");
      assert(wanted.every(n => visible.includes(n)), `Required images missing in request ${index + 1}: ${wanted} vs ${visible}`);
      if (strict) assert.deepEqual(visible, wanted);
      const keys = [payload.tools ?? [], ...payload.messages].map(message => {
        const key = JSON.stringify(message);
        let imageCount = 0;
        const text = key.replace(/data:image\/[^;"\s]+;base64,[A-Za-z0-9+/=]+/g, () => { imageCount++; return "[image]"; });
        return { key, tokens: Math.ceil(text.length / 4) + imageCount * 1200 };
      });
      let shared = 0;
      while (shared < prefix.length && shared < keys.length && prefix[shared].key === keys[shared].key) shared++;
      const totalInput = keys.reduce((sum, key) => sum + key.tokens, 0);
      const cacheRead = cacheMode === "warm" ? keys.slice(0, shared).reduce((sum, key) => sum + key.tokens, 0) : 0;
      prefix = keys;
      requests.push({ jsonBytes: Buffer.byteLength(body), base64Bytes: blocks.reduce((sum, data) => sum + data.length, 0), blocks: blocks.length, visible, required: wanted, cacheRead });
      const step = steps[index];
      const delta = step ? { role: "assistant", tool_calls: [{ index: 0, id: `call-${index}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } : { role: "assistant", content: "Completed." };
      const frame = (choices: object[], usage?: object) => `data: ${JSON.stringify({ id: `preview-${index}`, object: "chat.completion.chunk", created: 1, model: "fixture", choices, usage })}\n\n`;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(frame([{ index: 0, delta, finish_reason: null }]) + frame([{ index: 0, delta: {}, finish_reason: step ? "tool_calls" : "stop" }]) +
        frame([], { prompt_tokens: totalInput, prompt_tokens_details: { cached_tokens: cacheRead }, completion_tokens: 2, total_tokens: totalInput + 2 }) + "data: [DONE]\n\n");
    } catch (error) { serverError = error; res.writeHead(500); res.end("Local workflow assertion failed."); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const model: Model<"openai-completions"> = { id: "fixture", name: "Fixture", provider: "preview-workflow", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, api: "openai-completions", reasoning: false, input: ["text", "image"], cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }, contextWindow: 128000, maxTokens: 4096 };
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: "off" });
  const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true, extensionFactories: [
    pi => pi.registerProvider(model.provider, { baseUrl: model.baseUrl, api: model.api, apiKey: "local-fixture", models: [model] }),
    ...(!nativeOnly ? [(pi: ExtensionAPI) => pi.registerTool({ name: "capture_preview", label: "Capture preview", description: "Return a preview image in the specified view group.", parameters: Type.Object({ n: Type.Integer(), group: Type.String() }), async execute(_id, args) {
      return { content: [images[args.n]], details: { [PREVIEW_GROUP_DETAIL]: args.group } };
    } })] : []),
    ...(forcePrompt ? [(pi: ExtensionAPI) => pi.on("before_agent_start", () => ({ systemPrompt: "Custom prompt." }))] : []),
    ...(extension ? [(pi: ExtensionAPI) => extension(pi, { configPath, ...(overrideRoot ? { previewBaseDir } : {}) })] : []),
  ] });
  try {
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, []);
    const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, modelsStorePath: join(agentDir, "models-cache.json"), refreshOnCreate: false });
    const { session } = await createAgentSession({ cwd, agentDir, modelRuntime: runtime, model, resourceLoader: loader, settingsManager, sessionManager: manager });
    const errors: string[] = [];
    try {
      await session.bindExtensions({ onError: error => errors.push(error.error) });
      await session.prompt("Review iterative previews while preserving separate reference images.", { images: [images[0]] });
      if (serverError) throw serverError;
      assert.equal(requests.length, steps.length + 1);
      assert.deepEqual(errors, []);
      const results = manager.getBranch().flatMap(entry => entry.type === "message" && entry.message.role === "toolResult" ? [entry.message] : []);
      assert.equal(results.length, steps.length);
      assert(results.every(result => !result.isError));
      const imageResults = results.flatMap(result => result.content.filter(block => block.type === "image"));
      assert.equal(imageResults.length, originalIndices.length - 1);
      assert.deepEqual(imageResults.map(block => block.data), steps.flatMap(step => step.image === undefined ? [] : [images[step.image].data]));
      const markers = results.filter(result => result.toolName === "read" && (result.details as Record<string, unknown> | undefined)?.[READ_PREVIEW_DIR_DETAIL]);
      if (expectWorkspace) assert.equal(markers.length, 4);
      const persisted = await readFile(manager.getSessionFile()!, "utf8");
      for (const n of originalIndices) assert(persisted.includes(images[n].data), "Original image missing from session JSONL");
      const reloaded = SessionManager.open(manager.getSessionFile()!);
      const loadedResults = reloaded.getBranch().flatMap(entry => entry.type === "message" && entry.message.role === "toolResult" ? [entry.message] : []);
      assert.deepEqual(loadedResults.map(result => result.details), results.map(result => result.details));
      const sum = (key: "jsonBytes" | "base64Bytes" | "blocks" | "cacheRead") => requests.reduce((n, request) => n + request[key], 0);
      const statistics = manager.getBranch().flatMap(entry => entry.type === "custom" && entry.customType === STATS_ENTRY ? [(entry.data as StatsEntryData).stats] : []).at(-1);
      return { requests, statistics, summary: { requests: requests.length, jsonBytes: sum("jsonBytes"), base64Bytes: sum("base64Bytes"), blocks: sum("blocks"), cacheRead: sum("cacheRead"), requiredImages: requests.reduce((n, request) => n + request.required.length, 0), originals: originalIndices.length, nativeReadMarkers: markers.length } };
    } finally { session.dispose(); await runtime.settleCredentialWrites(); }
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(cwd, { recursive: true, force: true });
  }
}
