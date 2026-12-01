import assert from "node:assert/strict";
import { test } from "node:test";
import imageContext from "../src/index.ts";
import { previewFixtures, runPreviewWorkflow } from "./fixtures/preview-workflow.ts";

test("actual Pi SDK directory previews and grouped custom tool results preserve independent images", async () => {
  const images = await previewFixtures();
  const baseline = await runPreviewWorkflow(imageContext, { cacheAware: false }, images);
  const candidate = await runPreviewWorkflow(imageContext, {
    cacheAware: false, replaceableImageTools: ["capture_preview"],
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