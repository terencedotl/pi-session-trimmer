import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createEventBus, SessionManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isWithinDir, matchPreviewDir, READ_PREVIEW_DIR_DETAIL, RECALL_TOOL } from "../src/image-context.ts";
import imageContext from "../src/index.ts";
import { previewFixtures, runPreviewWorkflow } from "./fixtures/preview-workflow.ts";

test("actual Pi SDK directory previews and grouped custom tool results preserve independent images", async () => {
  const images = await previewFixtures();
  const baseline = await runPreviewWorkflow(undefined, {}, images);
  const candidate = await runPreviewWorkflow(imageContext, { cacheAware: false, display: "summary" }, images, "cold", true);
  assert(candidate.summary.base64Bytes < baseline.summary.base64Bytes);
  assert.equal(candidate.summary.originals, baseline.summary.originals);
  assert.equal(candidate.requests.at(-1)!.visible.length, 7);
  assert.equal(baseline.requests.at(-1)!.visible.length, 11);
  assert.equal(candidate.statistics?.groupedPreviewImages, 8);
  assert.equal(candidate.statistics?.ungroupedToolImages, 2);
  assert.equal(candidate.statistics?.previewGroups, 4);
  assert.equal(candidate.statistics?.replacedPreviewGroups, 4);
  console.log("Directory preview workflow:", JSON.stringify({ baseline: baseline.summary, candidate: candidate.summary }));
});

test("native reads below automatic session directories support preview replacement without a screenshot extension", async () => {
  const result = await runPreviewWorkflow(imageContext, { cacheAware: false, display: "summary" },
    await previewFixtures(), "cold", true, true);
  assert.equal(result.summary.nativeReadMarkers, 4);
  assert.equal(result.summary.originals, 7);
  assert.equal(result.requests.at(-1)!.visible.length, 5);
  assert.equal(result.statistics?.groupedPreviewImages, 4);
  assert.equal(result.statistics?.ungroupedToolImages, 2);
  assert.equal(result.statistics?.previewGroups, 2);
  assert.equal(result.statistics?.replacedPreviewGroups, 2);
});

test("native directory matching uses the first-level view and rejects unrelated or aliased paths", async t => {
  const root = await mkdtemp(join(tmpdir(), "preview-dir-match-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const group = join(root, "previews"), nested = join(group, "desktop"), unrelated = join(root, "previews-extra");
  await Promise.all([mkdir(nested, { recursive: true }), mkdir(unrelated)]);
  const file = join(nested, "..preview.png"), outside = join(unrelated, "outside.png");
  await Promise.all([writeFile(file, "preview"), writeFile(outside, "reference")]);
  assert.equal(isWithinDir(group, file), true);
  assert.equal(isWithinDir(group, group), false);
  assert.equal(isWithinDir(group, outside), false);
  assert.equal(matchPreviewDir(group, file), nested);
  assert.equal(matchPreviewDir(nested, file), undefined, "root-level images are not grouped");
  assert.equal(matchPreviewDir(group, outside), undefined);
  assert.equal(matchPreviewDir(group, join(nested, "unavailable.png")), undefined);
  const link = join(nested, "link.png");
  try { await symlink(outside, link); } catch (error) {
    if (process.platform === "win32" && typeof error === "object" && error !== null && "code" in error && error.code === "EPERM") return;
    throw error;
  }
  assert.equal(matchPreviewDir(group, link), undefined);
  const alias = join(group, "alias");
  await symlink(nested, alias);
  assert.equal(matchPreviewDir(group, join(alias, "..preview.png")), undefined);
  const deeper = join(nested, "sub");
  await mkdir(deeper);
  const nestedFile = join(deeper, "preview.png");
  await writeFile(nestedFile, "preview");
  assert.equal(matchPreviewDir(group, nestedFile), nested);
});

// A preceding prompt replacement must not hide the workspace convention.
test("preview guidance survives an earlier full prompt override", async () => {
  const result = await runPreviewWorkflow(imageContext, { cacheAware: false }, await previewFixtures(), "cold", true, true, true, true, true);
  assert.equal(result.summary.nativeReadMarkers, 4);
});

test("session changes isolate preview roots and a failed workspace leaves reads ungrouped", async t => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "session-preview-")));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const base = join(cwd, "workspaces"), configPath = join(cwd, "config.json");
  const hooks = new Map<string, Array<(event: any, ctx: ExtensionContext) => any>>();
  const pi = {
    events: createEventBus(), on(name: string, handler: (event: any, ctx: ExtensionContext) => any) { hooks.set(name, [...hooks.get(name) ?? [], handler]); },
    registerEntryRenderer() {}, registerTool() {}, registerCommand() {}, getActiveTools: () => ["read", RECALL_TOOL],
  } as unknown as ExtensionAPI;
  imageContext(pi, { configPath, previewBaseDir: base });
  const warnings: string[] = [];
  const ctx = (manager: SessionManager) => ({ cwd, sessionManager: manager, model: { input: ["image"], api: "openai-completions", baseUrl: "http://localhost" }, ui: { notify: (message: string) => warnings.push(message) } }) as unknown as ExtensionContext;
  const fire = (name: string, event: object, context: ExtensionContext) => (hooks.get(name) ?? []).map(handler => handler(event, context));
  const start = (manager: SessionManager, reason: string) => {
    const context = ctx(manager);
    fire("session_start", { reason }, context);
    const prompt = { systemPromptOptions: { sections: {} as Record<string, string> } };
    fire("before_agent_start", prompt, context);
    const root = join(base, manager.getSessionId(), "workspace", "previews");
    return { context, root, guidance: prompt.systemPromptOptions.sections.image_context_trimmer };
  };
  const image = (await previewFixtures())[0];
  const read = (path: string, context: ExtensionContext) => fire("tool_result", { toolName: "read", input: { path }, content: [image], isError: false }, context).find(result => result?.details?.[READ_PREVIEW_DIR_DETAIL])?.details?.[READ_PREVIEW_DIR_DETAIL];
  const first = SessionManager.inMemory(cwd), second = SessionManager.inMemory(cwd);
  const a = start(first, "startup");
  assert(a.guidance.includes(a.root));
  assert(a.guidance.includes("dashboard-desktop/v1.png, dashboard-desktop/v2.png"));
  assert(a.guidance.includes("never in new first-level groups"));
  assert(a.guidance.includes("independent evidence, comparisons, and deliverables outside disposable groups"));
  const group = join(a.root, "desktop"), file = join(group, "preview.png");
  await mkdir(group); await writeFile(file, Buffer.from(image.data, "base64"));
  assert.equal(read(file, a.context), group);
  const b = start(second, "fork");
  assert(b.guidance.includes(b.root));
  assert.notEqual(a.root, b.root);
  assert.equal(read(file, b.context), undefined);
  const resumed = start(first, "resume");
  assert.equal(resumed.root, a.root);
  assert.equal(read(file, resumed.context), group);
  assert(existsSync(file), "session changes never delete prior workspaces");
  const blocked = SessionManager.inMemory(cwd), outside = join(cwd, "outside");
  await mkdir(outside);
  await symlink(outside, join(base, blocked.getSessionId()));
  const failed = start(blocked, "new");
  assert.equal(failed.guidance, undefined);
  assert.equal(read(file, failed.context), undefined);
  assert.equal(existsSync(join(outside, "workspace")), false);
  assert.equal(warnings.length, 1);
});
