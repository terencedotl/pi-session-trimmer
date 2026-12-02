import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { isWithinDir, matchPreviewDir } from "../src/image-context.ts";
import imageContext from "../src/index.ts";
import { previewFixtures, runPreviewWorkflow } from "./fixtures/preview-workflow.ts";

test("actual Pi SDK directory previews and grouped custom tool results preserve independent images", async () => {
  const images = await previewFixtures();
  const baseline = await runPreviewWorkflow(imageContext, { cacheAware: false, replaceableImageTools: ["read"] }, images);
  const candidate = await runPreviewWorkflow(imageContext, {
    cacheAware: false, replaceableImageTools: ["capture_preview", "read"],
    replaceableReadDirs: ["previews/desktop", "previews/mobile"],
  }, images, "cold", true);
  assert(candidate.summary.base64Bytes < baseline.summary.base64Bytes);
  assert.equal(candidate.summary.originals, baseline.summary.originals);
  assert.equal(candidate.requests.at(-1)!.visible.length, 7);
  assert.equal(baseline.requests.at(-1)!.visible.length, 11);
  console.log("Directory preview workflow:", JSON.stringify({ baseline: baseline.summary, candidate: candidate.summary }));
});

test("native reads below configured directories support preview replacement without a screenshot extension", async () => {
  const result = await runPreviewWorkflow(imageContext, { cacheAware: false, replaceableReadDirs: ["previews/desktop", "previews/mobile"] },
    await previewFixtures(), "cold", true, true);
  assert.equal(result.summary.nativeReadMarkers, 4);
  assert.equal(result.summary.originals, 7);
  assert.equal(result.requests.at(-1)!.visible.length, 5);
});

test("native directory matching selects the most specific real directory and rejects unrelated paths", async t => {
  const root = await mkdtemp(join(tmpdir(), "preview-dir-match-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const group = join(root, "previews"), nested = join(group, "desktop"), unrelated = join(root, "previews-extra");
  await Promise.all([mkdir(nested, { recursive: true }), mkdir(unrelated)]);
  const file = join(nested, "..preview.png"), outside = join(unrelated, "outside.png");
  await Promise.all([writeFile(file, "preview"), writeFile(outside, "reference")]);
  assert.equal(isWithinDir(group, file), true);
  assert.equal(isWithinDir(group, group), false);
  assert.equal(isWithinDir(group, outside), false);
  assert.equal(matchPreviewDir([group, nested], file), nested);
  assert.equal(matchPreviewDir([nested, group], file), nested);
  assert.equal(matchPreviewDir([group], outside), undefined);
  assert.equal(matchPreviewDir([group], join(group, "unavailable.png")), undefined);
  const link = join(group, "link.png");
  try { await symlink(outside, link); } catch (error) {
    if (process.platform === "win32" && typeof error === "object" && error !== null && "code" in error && error.code === "EPERM") return;
    throw error;
  }
  assert.equal(matchPreviewDir([group], link), undefined);
});
