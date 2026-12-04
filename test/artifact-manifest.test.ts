import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { createAgentSession, createEventBus, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ImageContent, Model } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import imageContext from "../src/index.ts";
import { ARTIFACT_REGISTER_EVENT, ARTIFACT_TOOL_DETAILS, parseArtifactConfig, trackArtifacts, type ArtifactManifest, type ArtifactRegistration } from "../src/artifact-manifest.ts";
import { imageId, PREVIEW_GROUP_DETAIL } from "../src/image-context.ts";

const sha = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex");
const png = await readFile(new URL("./fixture.png", import.meta.url));
function preview(tag: string): ImageContent {
  const bytes = Buffer.from("Fixture\0" + tag);
  const type = Buffer.from("tEXt");
  const chunk = Buffer.alloc(bytes.length + 12);
  chunk.writeUInt32BE(bytes.length);
  type.copy(chunk, 4);
  bytes.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([type, bytes])), 8 + bytes.length);
  return { type: "image", mimeType: "image/png", data: Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]).toString("base64") };
}
const images = [preview("first"), preview("second")];

test("artifact configuration is opt-in and rejects invalid roots and tool lists", () => {
  assert.equal(parseArtifactConfig(undefined), undefined);
  assert.equal(parseArtifactConfig(false), undefined);
  assert.throws(() => parseArtifactConfig({ root: ".", directory: "/tmp" }));
  assert.throws(() => parseArtifactConfig({ root: "/tmp", directory: "/tmp/manifest", tools: [""] }));
});

for (const budgetOnly of [false, true]) test(`real Pi SDK: ${budgetOnly ? "budget-only omission keeps registered files" : "explicit registration, trimmed preview, upload and unchanged disk files"}`, async t => {
  const root = await mkdtemp(join(tmpdir(), "artifact-sdk-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "work"), agentDir = join(root, "agent"), directory = join(root, "manifests");
  await Promise.all([mkdir(cwd), mkdir(agentDir)]);
  const external = { "reference.png": png, "report.txt": Buffer.from("report"), "obsolete.txt": Buffer.from("obsolete"), "changed.txt": Buffer.from("old") };
  for (const [name, bytes] of Object.entries(external)) await writeFile(join(cwd, name), bytes);
  let count = 0;
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push(Buffer.concat(chunks).toString("utf8"));
    const call = count++ < images.length;
    const delta = call ? { role: "assistant", tool_calls: [{ index: 0, id: "capture-" + count, type: "function", function: { name: "preview", arguments: "{}" } }] } : { role: "assistant", content: "Done." };
    const frame = (value: object, finish: string | null) => `data: ${JSON.stringify({ id: "run-" + count, object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(frame(delta, null) + frame({}, call ? "tool_calls" : "stop") + "data: [DONE]\n\n");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const configPath = join(agentDir, "session-trimmer.json");
  await writeFile(configPath, JSON.stringify({ display: "off", cacheAware: false, ...(budgetOnly ? { maxRequestImages: 2, imageOffloadCountQuantum: 1 } : {}), artifactManifest: { root: cwd, directory, tools: ["preview"] } }));
  const eventBus = createEventBus();
  const model: Model<"openai-completions"> = { id: "fixture", name: "Fixture", api: "openai-completions", provider: "artifact-fixture", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, reasoning: false, input: ["text", "image"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 };
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: "off" });
  let next = 0;
  const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, eventBus, noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
    extensionFactories: [
      pi => pi.registerProvider(model.provider, { baseUrl: model.baseUrl, api: model.api, apiKey: "local-fixture", models: [model] }),
      pi => pi.registerTool({ name: "preview", label: "Preview", description: "Capture a disposable preview.", parameters: Type.Object({}), async execute() {
        const image = images[next];
        const path = `preview-${++next}.png`;
        await writeFile(join(cwd, path), Buffer.from(image.data, "base64"));
        return { content: [image], details: { ...(!budgetOnly ? { [PREVIEW_GROUP_DETAIL]: "view" } : {}), [ARTIFACT_TOOL_DETAILS]: [{ path, imageIds: [imageId(image)], deleteWhenTrimmed: true }] } };
      } }),
      pi => imageContext(pi, { configPath }),
    ] });
  await loader.reload();
  const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, modelsStorePath: join(agentDir, "models-cache.json"), refreshOnCreate: false });
  const manager = SessionManager.create(cwd, join(agentDir, "sessions"));
  const { session } = await createAgentSession({ cwd, agentDir, modelRuntime: runtime, model, resourceLoader: loader, settingsManager, sessionManager: manager, noTools: "builtin" });
  t.after(() => session.dispose());
  const errors: string[] = [];
  await session.bindExtensions({ onError: error => errors.push(error.error) });
  const sessionId = manager.getSessionId();
  const path = join(directory, sessionId + ".json");
  const manifest = async (): Promise<ArtifactManifest> => JSON.parse(await readFile(path, "utf8"));
  const register = (registration: ArtifactRegistration) => eventBus.emit(ARTIFACT_REGISTER_EVENT, { sessionId, ...registration });
  register({ path: "reference.png" });
  register({ path: "report.txt", status: "upload" });
  register({ path: "obsolete.txt", status: "delete" });
  register({ path: "changed.txt", status: "delete" });
  await writeFile(join(cwd, "changed.txt"), "new");
  assert.equal((await manifest()).ready, false);
  await session.prompt("Capture and review two previews.", { images: [{ type: "image", mimeType: "image/png", data: png.toString("base64") }] });
  const snapshot = await manifest();
  assert.equal(snapshot.ready, true);
  assert.equal(snapshot.sessionId, sessionId);
  assert.equal(snapshot.schemaVersion, 1);
  const files = Object.fromEntries(snapshot.files.map(file => [file.path, file]));
  assert.equal(files["reference.png"].status, "archive");
  assert.equal(files["report.txt"].status, "upload");
  assert.equal(files["obsolete.txt"].status, "delete");
  assert.equal(files["changed.txt"].status, "archive");
  assert.equal(files["changed.txt"].reason, "file-changed");
  assert.equal(files["preview-1.png"].status, budgetOnly ? "archive" : "delete");
  assert.equal(files["preview-1.png"].contextTrimmed, !budgetOnly);
  assert.equal(files["preview-2.png"].status, "archive");
  assert.equal(files["preview-2.png"].contextTrimmed, false);
  assert(!requests.at(-1)!.includes(images[0].data));
  assert(requests.at(-1)!.includes(images[1].data));
  for (const [name, file] of Object.entries(files)) assert.equal(sha(await readFile(join(cwd, name))), file.sha256);
  for (const [name, bytes] of Object.entries(external)) {
    assert.deepEqual(await readFile(join(cwd, name)), name === "changed.txt" ? Buffer.from("new") : bytes);
  }
  for (const [index, image] of images.entries()) {
    assert.deepEqual(await readFile(join(cwd, `preview-${index + 1}.png`)), Buffer.from(image.data, "base64"));
  }
  assert.deepEqual(await readdir(directory), [sessionId + ".json"]);
  assert.deepEqual(errors, []);
  const persisted = SessionManager.open(manager.getSessionFile()!);
  assert(persisted.getBranch().some(entry => entry.type === "message" && entry.message.role === "toolResult" && JSON.stringify(entry.message.content).includes(images[0].data)));
  // Explicit new intent invalidates the previous snapshot before the next prompt.
  register({ path: "obsolete.txt", status: "archive" });
  assert.equal((await manifest()).ready, false);
  await session.prompt("Finish without more previews.");
  const second = await manifest();
  assert(second.revision > snapshot.revision);
  assert.equal(second.files.find(file => file.path === "obsolete.txt")?.status, "archive");
  assert.equal(second.ready, true);
});

test("per-session snapshots, branch retention, unsafe files, aborted runs and conflicting writers", async t => {
  const root = await mkdtemp(join(tmpdir(), "artifact-unit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "work"), directory = join(root, "manifests");
  await mkdir(cwd);
  await writeFile(join(cwd, "temp.txt"), "temp");
  await writeFile(join(cwd, "incomplete.txt"), "incomplete");
  await writeFile(join(root, "outside.txt"), "outside");
  await symlink(join(root, "outside.txt"), join(cwd, "escape.txt"));
  const make = (manager: SessionManager) => {
    const events = createEventBus();
    const handlers = new Map<string, Function[]>();
    const warnings: string[] = [];
    const pi = { events, on: (name: string, fn: Function) => { handlers.set(name, [...handlers.get(name) ?? [], fn]); }, appendEntry: (name: string, data: unknown) => manager.appendCustomEntry(name, data) } as unknown as ExtensionAPI;
    const ctx = { sessionManager: manager, ui: { notify: (message: string) => warnings.push(message) } } as unknown as ExtensionContext;
    trackArtifacts(pi, () => ({ root: cwd, directory, tools: ["trusted"] }));
    const fire = (name: string, event: object = {}) => { for (const handler of handlers.get(name) ?? []) handler(event, ctx); };
    fire("session_start");
    const sessionId = manager.getSessionId();
    const path = join(directory, sessionId + ".json");
    const read = async (): Promise<ArtifactManifest> => JSON.parse(await readFile(path, "utf8"));
    const register = (registration: object) => events.emit(ARTIFACT_REGISTER_EVENT, { sessionId, ...registration });
    const settle = (aborted = false) => {
      fire("turn_end", { message: { role: "assistant", stopReason: aborted ? "aborted" : "stop" } });
      fire("agent_before_settle", { outcome: aborted ? "aborted" : "completed" });
      fire("agent_settled", { aborted });
    };
    return { fire, register, settle, read, warnings, path };
  };
  const manager = SessionManager.inMemory(cwd);
  const base = manager.appendMessage({ role: "user", content: "Start", timestamp: 1 });
  const a = make(manager);
  a.fire("agent_start");
  a.register({ path: "temp.txt", status: "delete" });
  a.register({ path: "../outside.txt", status: "delete" });
  a.register({ path: "escape.txt", status: "delete" });
  a.register({ path: "temp.txt", status: "invalid" });
  a.fire("tool_result", { toolName: "untrusted", details: { [PREVIEW_GROUP_DETAIL]: "view", [ARTIFACT_TOOL_DETAILS]: [{ path: "temp.txt", status: "upload" }] } });
  a.settle();
  assert.deepEqual((await a.read()).files.map(f => [f.path, f.status]), [["temp.txt", "delete"]]);
  assert.equal(a.warnings.length, 3);
  a.fire("agent_start");
  a.register({ path: "incomplete.txt", status: "delete" });
  a.settle(true);
  assert.equal((await a.read()).ready, false);
  assert.equal((await a.read()).files[0].status, "archive");
  a.fire("agent_start");
  a.settle();
  assert.equal((await a.read()).files.find(f => f.path === "incomplete.txt")?.status, "archive");
  assert.equal((await a.read()).files.find(f => f.path === "incomplete.txt")?.reason, "unconfirmed-registration");
  // Returning to an earlier branch must retain files from the abandoned branch.
  manager.branch(base);
  a.fire("session_tree");
  a.fire("agent_start");
  a.settle();
  assert.equal((await a.read()).files[0].reason, "inactive-branch");
  const forkOrigin = SessionManager.inMemory(cwd);
  const parent = make(forkOrigin);
  parent.register({ path: "temp.txt", status: "delete" });
  parent.settle();
  const forkPoint = forkOrigin.getLeafId()!;
  forkOrigin.createBranchedSession(forkPoint);
  const fork = make(forkOrigin);
  fork.settle();
  assert.notEqual(parent.path, fork.path);
  assert.equal((await fork.read()).files[0].reason, "inherited");
  assert.equal((await fork.read()).files[0].status, "archive");
  fork.register({ path: "temp.txt", status: "delete" });
  fork.settle();
  assert.equal((await fork.read()).files[0].status, "delete");
  const diskManager = SessionManager.create(cwd, join(root, "sessions"), { id: "task.v1" });
  diskManager.appendMessage({ role: "user", content: "Persist", timestamp: 1 });
  const disk = make(diskManager);
  disk.register({ path: "temp.txt", status: "delete" });
  disk.settle();
  disk.register({ path: "incomplete.txt", status: "upload" });
  const resumed = make(SessionManager.open(diskManager.getSessionFile()!));
  assert.equal((await resumed.read()).ready, false);
  resumed.settle();
  assert.equal((await resumed.read()).files.find(f => f.path === "temp.txt")?.status, "delete");
  assert.equal((await resumed.read()).files.find(f => f.path === "incomplete.txt")?.reason, "unconfirmed-registration");
  resumed.fire("tool_result", { toolName: "trusted", content: [], isError: true, details: { [ARTIFACT_TOOL_DETAILS]: [{ path: "temp.txt", status: "delete" }] } });
  resumed.settle();
  assert.equal((await resumed.read()).files.find(f => f.path === "temp.txt")?.status, "archive");
  const b = make(SessionManager.inMemory(cwd));
  b.register({ path: "temp.txt", status: "archive" });
  b.settle();
  assert.notEqual(a.path, b.path);
  assert.equal((await b.read()).files[0].status, "archive");
  // A new writer invalidates the previous revision; the older instance cannot overwrite it.
  const next = make(manager);
  const newer = await next.read();
  a.fire("agent_start");
  assert.equal((await next.read()).revision, newer.revision);
  assert(a.warnings.some(w => w.includes("another writer")));
  await writeFile(next.path, "{broken");
  next.fire("agent_start");
  assert.equal(await readFile(next.path, "utf8"), "{broken");
  assert.equal(await readFile(join(cwd, "temp.txt"), "utf8"), "temp");
  assert.equal(await readFile(join(root, "outside.txt"), "utf8"), "outside");
});
