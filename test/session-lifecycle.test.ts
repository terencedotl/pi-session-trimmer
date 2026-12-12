import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { test, type TestContext } from "node:test";
import { createAgentSession, createCodemodeExtension, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, type Model } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { imageId, PREVIEW_GROUP_DETAIL, RECALL_TOOL } from "../src/image-context.ts";
import imageContext, { resolveTrimmerPaths } from "../src/index.ts";
import { PATH_TOOL, createWorkspace, inspectPath, trackWorkspace, type PathManifest } from "../src/session-workspace.ts";
import { RECALL_TEXT_TOOL, READ_TEXT_GROUP_DETAIL, TEXT_GROUP_DETAIL, projectTextResults } from "../src/text-context.ts";
import { previewFixtures } from "./fixtures/preview-workflow.ts";
import { STATS_ENTRY, type StatsEntryData } from "../src/statistics.ts";

type Step = {name: string; args: object} | ((request: string) => {name: string; args: object});
async function fixture(t: TestContext, config: object = {}, before?: (pi: ExtensionAPI) => void, after?: (pi: ExtensionAPI) => void, externalEntry?: string, vision = false, factory: typeof imageContext | null = imageContext, layout: "current" | "previous" = "current") {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "trimmer-lifecycle-")));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const agentDir = join(cwd, "agent"), configPath = join(agentDir, "config.json");
  await mkdir(agentDir);
  const {sandboxMode, workspaceBaseDir} = config as {sandboxMode?: boolean; workspaceBaseDir?: string};
  const base = workspaceBaseDir ?? (sandboxMode ? join(cwd, "sandbox") : join(agentDir, "session-trimmer", ...(layout === "previous" ? ["sessions"] : [])));
  await writeFile(configPath, JSON.stringify({ display: "off", cacheAware: false, ...config, ...(sandboxMode && !workspaceBaseDir ? {workspaceBaseDir: base} : {}) }));
  const manager = SessionManager.create(cwd, join(agentDir, "sessions"));
  const workspace = sandboxMode ? base : join(base, manager.getSessionId(), ...(layout === "previous" ? ["workspace"] : []));
  const intermediates = sandboxMode ? join(workspace, ".trimmer") : workspace;
  const manifestPath = sandboxMode ? join(intermediates, "artifacts.json") : join(workspace, "artifacts.json");
  const bodies: string[] = [];
  const queue: Step[] = [];
  let serverError: unknown;
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString("utf8");
      bodies.push(body);
      const next = queue.shift();
      const step = typeof next === "function" ? next(body) : next;
      const delta = step ? {role: "assistant", tool_calls: [{index: 0, id: "call-" + bodies.length, type: "function", function: {name: step.name, arguments: JSON.stringify(step.args)}}]} : {role: "assistant", content: "Done."};
      const frame = (value: object, finish: string | null) => `data: ${JSON.stringify({id: "fixture-" + bodies.length, object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{index: 0, delta: value, finish_reason: finish}]})}\n\n`;
      res.writeHead(200, {"content-type": "text/event-stream"});
      res.end(frame(delta, null) + frame({}, step ? "tool_calls" : "stop") + "data: [DONE]\n\n");
    } catch (error) { serverError = error; res.writeHead(500); res.end("Fixture error"); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const model: Model<"openai-completions"> = { id: "fixture", name: "Fixture", provider: "lifecycle-fixture", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, api: "openai-completions", input: vision ? ["text", "image"] : ["text"], reasoning: false, cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}, contextWindow: 128000, maxTokens: 4096 };
  const settingsManager = SettingsManager.inMemory({compaction: {enabled: false}, retry: {enabled: false}, cacheWarming: "off"});
  const loader = new DefaultResourceLoader({cwd, agentDir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, additionalExtensionPaths: externalEntry ? [externalEntry] : [], extensionFactories: [
    pi => pi.registerProvider(model.provider, {baseUrl: model.baseUrl, api: model.api, apiKey: "local-fixture", models: [model]}),
    ...(before ? [before] : []), ...(factory ? [(pi: ExtensionAPI) => factory(pi, {configPath})] : []), ...(after ? [after] : []),
  ]});
  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, []);
  if (externalEntry) {
    const expected = await realpath(externalEntry);
    const actual = await Promise.all(loader.getExtensions().extensions.filter(ext => !ext.path.startsWith("<")).map(ext => realpath(ext.path)));
    assert(actual.includes(expected), "The requested external extension must actually be loaded.");
  }
  const runtime = await ModelRuntime.create({authPath: join(agentDir, "auth.json"), modelsPath: null, modelsStorePath: join(agentDir, "models-cache.json"), refreshOnCreate: false});
  const {session} = await createAgentSession({cwd, agentDir, modelRuntime: runtime, model, resourceLoader: loader, settingsManager, sessionManager: manager});
  t.after(async () => { session.dispose(); await runtime.settleCredentialWrites(); });
  const errors: string[] = [];
  await session.bindExtensions({onError: error => errors.push(error.error)});
  t.after(() => assert.deepEqual(errors, []));
  return {cwd, workspace, intermediates, manager, bodies, session, manifest: async (): Promise<PathManifest> => JSON.parse(await readFile(manifestPath, "utf8")), async run(...steps: Step[]) {
    queue.push(...steps);
    await session.prompt("Complete the fixed task.");
    if (serverError) throw serverError;
    assert.equal(queue.length, 0);
    return bodies.at(-1)!;
  }};
}

const paths = (args: object) => ({ name: PATH_TOOL, args });

test("image recall stays directly available when codemode hides script-callable tools", async t => {
  const f = await fixture(t, {}, createCodemodeExtension({mode: "only"}), undefined, undefined, true);
  f.session.setActiveToolsByName([...f.session.getActiveToolNames(), "codemode"]);
  const [image] = await previewFixtures();
  const id = imageId(image);
  await f.session.prompt("Inspect the image.", {images: [image]});
  await f.run({name: RECALL_TOOL, args: {id}});
  const request = f.bodies[1];
  const names = JSON.parse(request).tools.map((tool: {function: {name: string}}) => tool.function.name);
  assert(names.includes("codemode") && !names.includes("read"));
  assert(names.includes(RECALL_TOOL));
  assert(!f.session.getCallableToolNames().includes(RECALL_TOOL));
  assert(request.includes(`[Image reference ${id}.`));
  assert.deepEqual(f.bodies.map(body => body.split(image.data).length - 1), [1, 0, 1]);
});

test("rotation commands preserve issued image-budget references and reset on reload", async t => {
  const captures = (await previewFixtures()).slice(0, 4);
  const f = await fixture(t, { trimPreviewImages: false, maxRequestImages: 3, imageOffloadCountQuantum: 2 }, pi => {
    pi.registerTool({
      name: "capture_preview", label: "Capture preview", description: "Return a fixture image or finish the capture sequence.",
      parameters: Type.Object({ index: Type.Integer() }),
      async execute(_id, { index }) {
        const image = captures[index];
        return {
          content: image ? [image] : [{ type: "text", text: "Capture sequence complete." }],
          details: index < 2 ? { [PREVIEW_GROUP_DETAIL]: "dashboard" } : {},
        };
      },
    });
  }, pi => {
    pi.on("turn_end", async ({ turnIndex }): Promise<void> => {
      if (turnIndex === 4) await f.session.prompt("/trimmer rotation on");
    });
  }, undefined, true);

  const final = await f.run(...Array.from({ length: 5 }, (_, index) => ({ name: "capture_preview", args: { index } })));
  const budgeted = f.bodies[4];
  const visible = (body: string) => captures.flatMap((image, index) => body.includes(image.data) ? [index] : []);
  assert.deepEqual(visible(budgeted), [1, 3]);
  assert(budgeted.includes(imageId(captures[2])), "the budget issued a reference to the third image");
  assert.deepEqual(visible(final), [1, 3], "enabling rotation preserves the previously issued budget reference");
  assert(final.includes(imageId(captures[2])));

  const rotationStatus = async () => {
    await f.session.prompt("/trimmer status");
    return f.manager.getBranch().flatMap(entry => entry.type === "custom" && entry.customType === STATS_ENTRY
      ? [(entry.data as StatsEntryData).config.trimPreviewImages] : []).at(-1);
  };
  assert.equal(await rotationStatus(), true);
  await f.session.reload();
  assert.equal(await rotationStatus(), false, "reload restores the config file setting");
});

test("sandbox path settlement and opt-in request diagnostics remain independent", async t => {
  const f = await fixture(t, { enabled: false, sandboxMode: true, measureRequestBytes: true, display: "summary" });
  await writeFile(join(f.workspace, "report.txt"), "Final report.");
  await f.run(paths({ persist: { add: ["report.txt"] }, upload: { add: ["report.txt"] }, confirm: true }));
  const manifest = await f.manifest();
  assert.equal(manifest.ready, true);
  assert.deepEqual(manifest.persistPaths, ["report.txt"]);
  assert.deepEqual(manifest.uploadPaths, ["report.txt"]);
  const card = f.manager.getBranch().flatMap(entry => entry.type === "custom" && entry.customType === STATS_ENTRY ? [entry.data as StatsEntryData] : []).at(-1);
  assert(card);
  assert.equal(card.stats.runtime.providerRequests, f.bodies.length);
  assert.equal(card.stats.runtime.payloadBytes, f.bodies.reduce((sum, body) => sum + Buffer.byteLength(body), 0));
  assert.equal(card.stats.runtime.toolResults, 1);
  assert.equal(card.stats.runtime.toolErrors, 0);
  assert.equal(card.stats.omittedImages, 0);
});

test("Pi SDK: native files, recursive persistence, independent upload, explicit settlement and simulated restoration", async t => {
  const f = await fixture(t, { enabled: false, sandboxMode: true });
  const bash = {name: "bash", args: {command: `cd ${JSON.stringify(f.workspace)} && mkdir -p scripts output drafts reports && printf source > scripts/build.py && printf slides > output/final.pptx && printf draft > drafts/v1.pptx && printf report > reports/check.txt`}};
  const final = await f.run(bash,
    paths({persist: {add: ["scripts", "drafts/"]}}),
    paths({persist: {add: ["output/"], remove: ["drafts"]}, upload: {add: ["output/final.pptx", "reports/"]}, confirm: true}));
  assert(final.includes("update_artifact_paths"));
  const snapshot = await f.manifest();
  assert.equal(snapshot.schemaVersion, 2);
  assert.equal(snapshot.ready, true);
  assert.deepEqual(snapshot.persistPaths, ["output/", "scripts/"]);
  assert.deepEqual(snapshot.uploadPaths, ["output/final.pptx", "reports/"]);
  const restored = join(f.cwd, "restored");
  await mkdir(restored);
  for (const path of snapshot.persistPaths) await cp(join(f.workspace, path), join(restored, path), {recursive: true});
  assert.equal(await readFile(join(restored, "scripts/build.py"), "utf8"), "source");
  assert.equal(await readFile(join(restored, "output/final.pptx"), "utf8"), "slides");
  await assert.rejects(readFile(join(restored, "drafts/v1.pptx")));
  assert.equal(await readFile(join(f.workspace, "drafts/v1.pptx"), "utf8"), "draft");
  assert.equal(await readFile(join(f.workspace, "reports/check.txt"), "utf8"), "report", "pending upload has not been physically discarded");
  await f.run();
  assert.equal((await f.manifest()).ready, false, "a new unconfirmed task invalidates the settled whitelist");
  await f.run(paths({confirm: true}), {name: "bash", args: {command: "true"}});
  assert.equal((await f.manifest()).ready, false, "later tools invalidate confirmation");
  await f.run(paths({confirm: true}));
  assert.equal((await f.manifest()).ready, true);
  assert((await f.manifest()).revision > snapshot.revision);
  await f.run(paths({persist: {add: ["../outside"]}, confirm: true}));
  assert.equal((await f.manifest()).ready, false);
});

test("ordinary session defaults to intermediate-only guidance and leaves final output in the project", async t => {
  const f = await fixture(t);
  await f.run({name: "write", args: {path: join(f.cwd, "docs/report.md"), content: "final"}});
  assert.equal(await readFile(join(f.cwd, "docs/report.md"), "utf8"), "final");
  assert(!f.session.getActiveToolNames().includes(PATH_TOOL));
  assert(f.bodies[0].includes("not user-facing deliverables"));
  assert(f.bodies[0].includes(f.intermediates));
  await assert.rejects(f.manifest());
  await assert.rejects(lstat(join(f.workspace, "workspace")));
});

test("path management can be independently disabled without exposing its model tool", async t => {
  const f = await fixture(t, {sandboxMode: true, artifactPaths: false});
  const final = await f.run();
  assert(!f.session.getActiveToolNames().includes(PATH_TOOL));
  assert(!f.session.getActiveToolNames().includes(RECALL_TEXT_TOOL));
  assert(!final.includes(PATH_TOOL));
  await assert.rejects(f.manifest());
});

test("empty whitelist requires confirmation; aliases and changed types are rejected", async t => {
  const f = await fixture(t, {sandboxMode: true});
  await f.run();
  assert.equal((await f.manifest()).ready, false);
  await f.run(paths({confirm: true}));
  assert.equal((await f.manifest()).ready, true);
  assert.deepEqual((await f.manifest()).persistPaths, []);
  await writeFile(join(f.cwd, "outside.txt"), "outside");
  await symlink(join(f.cwd, "outside.txt"), join(f.workspace, "alias.txt"));
  assert.throws(() => inspectPath(f.workspace, "alias.txt"));
  assert.throws(() => inspectPath(f.workspace, "/etc"));
  assert.throws(() => inspectPath(f.workspace, ".trimmer/artifacts.json"), /metadata/);
  assert.throws(() => inspectPath(f.workspace, ".trimmer/"), /metadata/);
  assert.throws(() => inspectPath(f.workspace, "previews/../previews"));
  await f.run(paths({upload: {add: ["alias.txt"]}, confirm: true}));
  assert.equal((await f.manifest()).ready, false);
});

const oldText = "old-private-version-evidence ".repeat(100);
const newText = "new-current-version-evidence ".repeat(100);
const independentText = "independent-evidence ".repeat(100);
async function textWorkflow(t: TestContext, config: object, before?: (pi: ExtensionAPI) => void, after?: (pi: ExtensionAPI) => void) {
  const f = await fixture(t, config, before, after);
  const group = join(f.intermediates, "previews", "document");
  await mkdir(group);
  await writeFile(join(group, "old.txt"), oldText);
  await writeFile(join(group, "new.txt"), newText);
  await writeFile(join(f.workspace, "reference.txt"), independentText);
  await f.run({name: "read", args: {path: join(group, "old.txt")}}, {name: "read", args: {path: join(f.workspace, "reference.txt")}},
    {name: "read", args: {path: join(group, "new.txt")}});
  return f;
}

test("text-only Pi model: old full read is replaced, independent/latest results preserved, exact historical read recalled", async t => {
  const f = await textWorkflow(t, {trimTextResults: true});
  const final = f.bodies.at(-1)!;
  assert(!final.includes(oldText));
  assert(final.includes(newText));
  assert(final.includes(independentText));
  const id = final.match(/Context result reference ([a-f0-9]{64})/)?.[1];
  assert(id);
  await writeFile(join(f.intermediates, "previews/document/old.txt"), "overwritten");
  const after = await f.run({name: RECALL_TEXT_TOOL, args: {id}});
  assert(after.includes(oldText), "recall must use historical session result, not current disk content");
  assert((await readFile(f.manager.getSessionFile()!, "utf8")).includes(oldText));
  assert(f.manager.getBranch().some(entry => entry.type === "message" && entry.message.role === "toolResult" && (entry.message.details as Record<string, unknown> | undefined)?.[READ_TEXT_GROUP_DETAIL]));
});

test("native partial reads are not treated as replaceable full text results", async t => {
  const f = await fixture(t, {trimTextResults: true});
  const group = join(f.intermediates, "previews", "document");
  await mkdir(group);
  await writeFile(join(group, "old.txt"), oldText + "\nsecond line");
  await writeFile(join(group, "new.txt"), newText);
  const final = await f.run(
    {name: "read", args: {path: join(group, "old.txt"), limit: 1}},
    {name: "read", args: {path: join(group, "new.txt")}},
  );
  assert(final.includes(oldText) && final.includes(newText));
  assert(!final.includes("Context result reference"));
});

test("artifact-only mode does not replace text or images, even if text trimming was configured", async t => {
  const f = await textWorkflow(t, {enabled: false, trimTextResults: true, sandboxMode: true});
  assert(f.bodies.at(-1)!.includes(oldText));
  assert(!f.bodies.at(-1)!.includes("Context result reference"));
  await f.run(paths({persist: {add: ["reference.txt"]}, confirm: true}));
  assert.equal((await f.manifest()).ready, true);
});

for (const order of ["before", "after"] as const) test(`Pi context hook compatibility: ${order} transformer retains its own edits`, async t => {
  const other = (pi: ExtensionAPI) => pi.on("context_with_system", event => ({
    messages: event.messages.map(message => message.role === "toolResult" && message.content.some(block => block.type === "text" && block.text.includes(oldText))
      ? {...message, content: [{type: "text", text: "other-transformer-reference"}]} : message),
  }));
  const f = await textWorkflow(t, {trimTextResults: true}, order === "before" ? other : undefined, order === "after" ? other : undefined);
  const final = f.bodies.at(-1)!;
  assert(!final.includes(oldText));
  assert(final.includes(newText) && final.includes(independentText));
  assert(final.includes(order === "before" ? "other-transformer-reference" : "Context result reference"));
  if (order === "before") assert(!final.includes("Context result reference"));
});

test("text generations: parallel batches, errors, mixed groups and warm deferral are conservative", () => {
  const r = (id: string, text: string, group = "view", isError = false): AgentMessage => ({role: "toolResult", toolName: "result", toolCallId: id, content: [{type: "text", text}], isError, timestamp: 0, details: {[TEXT_GROUP_DETAIL]: group}});
  const step: AgentMessage = {...fauxAssistantMessage("Next"), stopReason: "toolUse"};
  const first = r("one", oldText), parallel = r("two", independentText), newest = r("three", newText);
  const failed = r("four", "error".repeat(100), "view", true), other = r("five", independentText, "independent");
  const raw = [step, first, parallel, step, newest, other, step, failed];
  const cold = projectTextResults(raw, raw, {allowNew: true});
  assert.equal(cold.omittedResults, 2);
  assert.equal(cold.messages[4], newest);
  assert.equal(cold.messages[5], other);
  assert.equal(cold.messages[7], failed);
  assert.equal(projectTextResults(raw, raw, {allowNew: false}).omittedResults, 0);
  assert.equal(projectTextResults(raw, raw, {allowNew: false, previous: cold.omitted}).omittedResults, 2);
  assert.equal(projectTextResults([step, first, parallel], raw, {allowNew: true}).omittedResults, 0);
});

test("sandbox path state survives restart and protects branches", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "trimmer-path-state-")));
  t.after(() => rm(root, {recursive: true, force: true}));
  const baseDir = join(root, "managed");
  const make = (manager: SessionManager) => {
    const warnings: string[] = [];
    const hooks = new Map<string, Function[]>();
    let tool: any;
    const pi = {on: (name: string, fn: Function) => hooks.set(name, [...hooks.get(name) ?? [], fn]), registerTool: (value: any) => { tool = value; }, appendEntry: (type: string, data: unknown) => manager.appendCustomEntry(type, data), getActiveTools: () => [PATH_TOOL]} as unknown as ExtensionAPI;
    const ctx = {sessionManager: manager, ui: {notify: (message: string) => warnings.push(message)}} as unknown as ExtensionContext;
    const tracker = trackWorkspace(pi, () => ({base: baseDir, sandboxMode: true}), () => true, () => true);
    const fire = (name: string, event: object = {}) => { for (const fn of hooks.get(name) ?? []) fn(event, ctx); };
    fire("session_start");
    const workspace = tracker.workspace;
    const settle = () => { fire("turn_end", {message: {role: "assistant", stopReason: "stop"}}); fire("agent_before_settle", {outcome: "completed"}); fire("agent_settled", {aborted: false}); };
    return {workspace, warnings, settle, fire, update: (args: object) => tool.execute("test", args, undefined, undefined, ctx), manifest: async (): Promise<PathManifest> => JSON.parse(await readFile(join(workspace!.directory, "artifacts.json"), "utf8"))};
  };
  const manager = SessionManager.create(root, join(root, "pi-sessions"), {id: "task.v1"});
  const base = manager.appendMessage({role: "user", content: "Task", timestamp: 1});
  const a = make(manager);
  assert(a.workspace);
  await writeFile(join(a.workspace.root, "keep.txt"), "keep");
  a.fire("agent_start");
  await a.update({persist: {add: ["keep.txt"]}, confirm: true}); a.settle();
  assert.equal((await a.manifest()).ready, true);
  const resumed = make(SessionManager.open(manager.getSessionFile()!));
  assert.equal((await resumed.manifest()).ready, false);
  resumed.fire("agent_start"); await resumed.update({confirm: true}); resumed.settle();
  assert.deepEqual((await resumed.manifest()).persistPaths, ["keep.txt"]);
  manager.branch(base);
  // Branch isolation is checked after replacing the writer.
  const branch = make(manager);
  branch.fire("agent_start"); await branch.update({confirm: true}); branch.settle();
  assert.deepEqual((await branch.manifest()).persistPaths, ["keep.txt"]);
  for (const writer of [a, resumed, branch]) assert.deepEqual(writer.warnings, []);
  const priorManifest = await branch.manifest();
  manager.createBranchedSession(manager.getLeafId()!);
  const b = make(manager);
  assert.equal(b.workspace, undefined);
  assert.equal(b.warnings.length, 1);
  await assert.rejects(b.update({confirm: true}), /unavailable/);
  assert.deepEqual(await branch.manifest(), priorManifest);
});

// An explicit local, pinned package path lets maintainers repeat the co-loading check without adding a runtime dependency.
if (process.env.TRIMMER_COMPAT_ENTRY) test("external extension co-load in artifact-only mode", async t => {
  const f = await fixture(t, {enabled: false, sandboxMode: true}, undefined, undefined, process.env.TRIMMER_COMPAT_ENTRY);
  const expectedTools = (process.env.TRIMMER_COMPAT_EXPECT_TOOLS ?? "").split(",").filter(Boolean);
  for (const tool of expectedTools) assert(f.session.getAllTools().some(info => info.name === tool), `External tool missing: ${tool}`);
  await writeFile(join(f.workspace, "deliverable.txt"), "deliverable");
  await f.run(paths({persist: {add: ["deliverable.txt"]}, upload: {add: ["deliverable.txt"]}, confirm: true}));
  assert(f.bodies[0].includes(f.workspace), "workspace instructions must reach the actual request");
  const snapshot = await f.manifest();
  assert.equal(snapshot.ready, true);
  assert.deepEqual(snapshot.persistPaths, ["deliverable.txt"]);
  assert.deepEqual(snapshot.uploadPaths, ["deliverable.txt"]);
  assert(!f.bodies.at(-1)!.includes("Context result reference"));
});

if (process.env.TRIMMER_COMPAT_ENTRY) test("external extension co-load with image trimming", async t => {
  const images = (await previewFixtures()).slice(0, 2);
  const f = await fixture(t, {compactionGuard: false, sandboxMode: true}, undefined, undefined, process.env.TRIMMER_COMPAT_ENTRY, true);
  const group = join(f.intermediates, "previews", "slide");
  await mkdir(group);
  for (const [i, image] of images.entries()) await writeFile(join(group, `${i}.png`), Buffer.from(image.data, "base64"));
  const final = await f.run({name: "read", args: {path: join(group, "0.png")}}, {name: "read", args: {path: join(group, "1.png")}});
  assert(final.includes(images[1].data), "The latest image must reach the model.");
  assert(!final.includes(images[0].data), "The processed image must be replaced.");
  const original = await readFile(f.manager.getSessionFile()!, "utf8");
  for (const image of images) assert(original.includes(image.data));
});

test("session directories use the current configuration and do not migrate old files", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "session-trimmer-rename-")));
  t.after(() => rm(root, {recursive: true, force: true}));
  const preferred = join(root, "session-trimmer.json"), legacy = join(root, "image-context-trimmer.json");
  const legacyBase = join(root, "image-context-trimmer", "sessions");
  assert.deepEqual(resolveTrimmerPaths(root), {configPath: preferred, previewBaseDir: join(root, "session-trimmer")});
  await writeFile(legacy, '{"artifactPaths":false}');
  await mkdir(legacyBase, {recursive: true});
  await writeFile(join(legacyBase, "keep.txt"), "existing");
  assert.deepEqual(resolveTrimmerPaths(root), {configPath: preferred, previewBaseDir: join(root, "session-trimmer")});
  await writeFile(preferred, '{}');
  assert.deepEqual(resolveTrimmerPaths(root), {configPath: preferred, previewBaseDir: join(root, "session-trimmer")});
  assert.equal(await readFile(join(legacyBase, "keep.txt"), "utf8"), "existing");
  assert.deepEqual(resolveTrimmerPaths(root, {configPath: join(root, "custom.json"), previewBaseDir: join(root, "custom")}), {configPath: join(root, "custom.json"), previewBaseDir: join(root, "custom")});
});

if (process.env.TRIMMER_TEXT_BENCHMARK_PREVIOUS) test("release text benchmark", async t => {
  const previousEntry = pathToFileURL(process.env.TRIMMER_TEXT_BENCHMARK_PREVIOUS!);
  const previous = (await import(previousEntry.href)).default as typeof imageContext;
  const previousVersion: string = JSON.parse(await readFile(new URL("../package.json", previousEntry), "utf8")).version;
  const candidateVersion: string = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version;
  const previousLayout = /^(0\.|1\.0\.)/.test(previousVersion) ? "previous" : "current";
  const versions = [1, 2, 3].map(n => `version-${n}-historical-document-evidence `.repeat(400));
  const reference = "independent-document-reference ".repeat(400);
  const trials = [];
  for (const [arm, name, factory] of [["baseline", "no-extension", null], ["previous", previousVersion, previous], ["candidate", candidateVersion, imageContext]] as const) {
    const f = await fixture(t, {trimTextResults: true}, undefined, undefined, undefined, false, factory, arm === "previous" ? previousLayout : "current");
    const group = join(f.intermediates, "previews", "document");
    await mkdir(group, {recursive: true});
    for (const [i, text] of versions.entries()) await writeFile(join(group, `version-${i+1}.txt`), text);
    await writeFile(join(f.workspace, "reference.txt"), reference);
    const final = await f.run(
      {name: "read", args: {path: join(group, "version-1.txt")}},
      {name: "read", args: {path: join(f.workspace, "reference.txt")}},
      {name: "read", args: {path: join(group, "version-2.txt")}},
      {name: "read", args: {path: join(group, "version-3.txt")}},
    );
    assert(final.includes(versions[2]) && final.includes(reference));
    const trims = name !== "no-extension" && name !== "0.7.0";
    assert.equal(final.includes(versions[0]), !trims);
    assert.equal(final.includes(versions[1]), !trims);
    const original = await readFile(f.manager.getSessionFile()!, "utf8");
    for (const text of [...versions, reference]) assert(original.includes(text));
    const required = f.bodies.every((body, i) => (i < 2 || body.includes(reference)) && (i === 0 || body.includes(versions[i >= 4 ? 2 : i >= 3 ? 1 : 0])));
    assert(required);
    trials.push({arm, name, requests: f.bodies.length, jsonBytes: f.bodies.reduce((n, b) => n + Buffer.byteLength(b), 0), finalJsonBytes: Buffer.byteLength(final), requiredEvidenceChecks: true, originals: 4});
  }
  const results = {date: new Date().toISOString(), scope: "Fixed native read workflow with three explicitly replaceable full text versions and one separate reference; text-only deterministic HTTP/SSE mock, cache awareness disabled. Text trimming opt-in on versions that support it.", trials};
  console.log(JSON.stringify(results));
  if (process.env.TRIMMER_TEXT_BENCHMARK_OUTPUT) await writeFile(process.env.TRIMMER_TEXT_BENCHMARK_OUTPUT, JSON.stringify(results, null, 2) + "\n");
});

for (const mode of [
  {name: "configured local", sdk: false, sandbox: false},
  {name: "configured sandbox", sdk: false, sandbox: true},
  {name: "SDK local", sdk: true, sandbox: false},
  {name: "SDK sandbox", sdk: true, sandbox: true},
]) test(`custom workspace: ${mode.name}`, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "trimmer-custom-base-")));
  t.after(() => rm(root, {recursive: true, force: true}));
  const configuredBase = join(root, "configured"), sdkBase = join(root, "sdk");
  const factory: typeof imageContext = mode.sdk ? (pi, options) => imageContext(pi, {...options, previewBaseDir: sdkBase, sandboxMode: mode.sandbox}) : imageContext;
  const config = {workspaceBaseDir: configuredBase, sandboxMode: mode.sdk ? !mode.sandbox : mode.sandbox};
  const f = await fixture(t, config, undefined, undefined, undefined, true, factory);
  const base = mode.sdk ? sdkBase : configuredBase;
  const workspace = mode.sandbox ? base : join(base, f.manager.getSessionId());
  const intermediates = mode.sandbox ? join(workspace, ".trimmer") : workspace;
  const previewDir = join(intermediates, "previews");
  assert.equal((await lstat(previewDir)).isDirectory(), true);
  const output = join(mode.sandbox ? workspace : f.cwd, "docs", "deliverable.txt");
  const draft = join(intermediates, "scripts", "build.txt");
  const steps = [{name: "write", args: {path: output, content: "deliverable"}}, {name: "write", args: {path: draft, content: "draft"}}];
  if (mode.sandbox) {
    const request = await f.run(...steps, paths({persist: {add: [".trimmer/scripts/", "docs/"]}, upload: {add: ["docs/deliverable.txt"]}, confirm: true}));
    assert(request.includes(workspace));
    const manifest: PathManifest = JSON.parse(await readFile(join(intermediates, "artifacts.json"), "utf8"));
    assert.equal(manifest.ready, true);
    assert.equal(manifest.sessionId, f.manager.getSessionId());
    assert.deepEqual(manifest.persistPaths, [".trimmer/scripts/", "docs/"]);
    assert.deepEqual(manifest.uploadPaths, ["docs/deliverable.txt"]);
    await assert.rejects(lstat(join(base, f.manager.getSessionId())));
    await f.run(paths({upload: {add: [".trimmer/"]}, confirm: true}));
    assert.equal(JSON.parse(await readFile(join(intermediates, "artifacts.json"), "utf8")).ready, false);
  } else {
    const request = await f.run(...steps);
    assert(request.includes(intermediates));
    assert(request.includes("not user-facing deliverables"));
    assert(!request.includes(PATH_TOOL));
    assert(!f.session.getActiveToolNames().includes(PATH_TOOL));
    await assert.rejects(lstat(join(intermediates, "artifacts.json")));
  }
  assert.equal(await readFile(output, "utf8"), "deliverable");
  assert.equal(await readFile(draft, "utf8"), "draft");
  if (mode.sdk) await assert.rejects(lstat(configuredBase));
});

test("configured base supports both layouts and resolves an existing directory alias", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "trimmer-flat-base-")));
  t.after(() => rm(root, {recursive: true, force: true}));
  const configuredBase = join(root, "workspace");
  await mkdir(configuredBase);
  const alias = join(root, "alias");
  await symlink(configuredBase, alias, process.platform === "win32" ? "junction" : "dir");
  const configured = createWorkspace(alias, "session-a", true);
  assert.equal(configured.root, configuredBase);
  assert.equal(configured.directory, join(configuredBase, ".trimmer"));
  assert.equal(configured.previews, join(configuredBase, ".trimmer", "previews"));
  assert.equal((await lstat(configured.previews)).isDirectory(), true);
  await writeFile(join(configured.root, "result.txt"), "result");
  assert.equal(inspectPath(configured.root, "result.txt"), "result.txt");
  const nested = createWorkspace(alias, "session-b");
  assert.equal(nested.root, join(configuredBase, "session-b"));
  assert.equal(nested.directory, join(configuredBase, "session-b"));
  assert.equal(nested.previews, join(nested.root, "previews"));
});

test("Pi session IDs with dots remain distinct and invalid IDs cannot create workspaces", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "trimmer-session-id-")));
  t.after(() => rm(root, {recursive: true, force: true}));
  const base = join(root, "managed");
  for (const id of ["A", "task.v1", "task-v1", "task_v1"]) {
    assert.equal(SessionManager.inMemory(root, {id}).getSessionId(), id);
    const workspace = createWorkspace(base, id);
    assert.equal(workspace.root, join(base, id));
    assert.equal(workspace.sessionId, id);
  }
  assert.equal(createWorkspace(join(root, "direct"), "task.v1", true).sessionId, "task.v1");
  const blocked = join(root, "blocked");
  for (const id of ["", ".", "..", "task/next", "task\\next", ".task", "task.", "-task", "task_", "task\n"]) {
    assert.throws(() => createWorkspace(blocked, id), /Invalid session ID/);
    assert.throws(() => createWorkspace(blocked, id, true), /Invalid session ID/);
  }
  await assert.rejects(lstat(blocked));
});

test("SDK sandbox requires an explicit absolute base", () => {
  const pi = {} as ExtensionAPI;
  assert.throws(() => imageContext(pi, {sandboxMode: true}), /requires previewBaseDir/);
  assert.throws(() => imageContext(pi, {previewBaseDir: ".", sandboxMode: true}), /must be an absolute directory path/);
});
