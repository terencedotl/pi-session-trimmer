import assert from "node:assert/strict";
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, type AssistantMessage, type ImageContent, type UserMessage, type ToolResultMessage } from "@earendil-works/pi-ai";
import { findImage, imageId, indexSourceImages, projectImages, PREVIEW_GROUP_DETAIL, READ_PREVIEW_DIR_DETAIL, RECALL_TOOL, supportsProjection } from "../src/image-context.ts";
import { emptyStatistics, recordPreviewUsage } from "../src/statistics.ts";

const image: ImageContent = { type: "image", mimeType: "image/png", data: Buffer.alloc(1024).toString("base64") };
const user = (content: UserMessage["content"]): UserMessage => ({ role: "user", content, timestamp: 1 });
const assistant = (stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage => ({ ...fauxAssistantMessage("ok"), stopReason } as AssistantMessage);
const toolResult: ToolResultMessage = { role: "toolResult", toolCallId: "call", toolName: "read_image", content: [image], isError: false, timestamp: 3 };
const countImages = (messages: readonly AgentMessage[], target = image) => JSON.stringify(messages).split(target.data).length - 1;
const secondImage = { ...image, data: Buffer.alloc(1024, 1).toString("base64") };
const thirdImage = { ...image, data: Buffer.alloc(1024, 2).toString("base64") };
const result = (target: ImageContent, id: string, toolName = toolResult.toolName): ToolResultMessage => ({ ...toolResult, toolCallId: id, toolName, content: [target] });

test("image-free conversation projections preserve every original message", () => {
  const history: AgentMessage[] = [
    user("Read a text result"),
    assistant("toolUse"),
    { ...toolResult, content: [{ type: "text", text: "Evidence" }], details: { [PREVIEW_GROUP_DETAIL]: "view" } },
    assistant(),
    user("Continue"),
  ];
  const projected = projectImages(history, () => true);
  assert.deepEqual(projected.messages, history);
  assert.notEqual(projected.messages, history);
  assert(projected.messages.every((message, index) => message === history[index]));
  assert.equal(projected.omittedImages, 0);
  assert.equal(projected.omittedBase64Bytes, 0);
  assert.deepEqual(projected.previewUsage, { results: [], replacedGroups: new Set() });
});

test("current-task images remain visible across successful tool calls without mutating the session", () => {
  const original = [user([{ type: "text", text: "inspect" }, image])];
  const history = [...original, assistant("toolUse")];
  assert.equal(countImages(projectImages(original, () => true).messages), 1);
  const active = projectImages(history, () => true);
  assert.equal(active.omittedImages, 0);
  assert.equal(countImages(active.messages), 1);
  const next = projectImages([...history, assistant(), user("next")], () => true);
  assert.equal(next.omittedImages, 1);
  assert.equal(next.omittedBase64Bytes, image.data.length);
  assert.equal(countImages(next.messages), 0);
  assert.equal(countImages(history), 1);
  assert.match(JSON.stringify(next.messages), new RegExp(imageId(image)));
  assert.equal(findImage(history, imageId(image)), image);
  assert.equal(findImage(history, "unknown"), undefined);
});

test("linked retrieval retains distinct images for comparison throughout the same user task", () => {
  const history = [user("audit"), assistant("toolUse"), result(image, "a"), assistant("toolUse"), result(secondImage, "b"), assistant("toolUse"), result(thirdImage, "c")];
  const active = projectImages(history, () => true);
  assert.equal(active.omittedImages, 0);
  for (const target of [image, secondImage, thirdImage]) assert.equal(countImages(active.messages, target), 1);
  assert.deepEqual(projectImages([...history, assistant()], () => true).messages.slice(0, history.length), active.messages);
  const next = projectImages([...history, assistant(), user("next task")], () => true);
  assert.equal(next.omittedImages, 3);
  for (const target of [image, secondImage, thirdImage]) assert.equal(countImages(next.messages, target), 0);
});

test("recalls of active images are deduplicated, preserving the first visible copy", () => {
  const initial = [user([image, secondImage, thirdImage])];
  const history = [...initial, assistant("toolUse"), result(image, "recall-a", RECALL_TOOL), result(secondImage, "recall-b", RECALL_TOOL), result(image, "repeat-a", RECALL_TOOL)];
  const projected = projectImages(history, () => true);
  for (const target of [image, secondImage, thirdImage]) assert.equal(countImages(projected.messages, target), 1);
  assert.equal(projected.omittedImages, 3);
  assert.deepEqual(projected.messages[0], initial[0]);
  const next = projectImages([...history, assistant(), user("next")], () => true);
  for (const target of [image, secondImage, thirdImage]) assert.equal(countImages(next.messages, target), 0);
});

test("errors, aborts, output limits and steering retain all active visual evidence", () => {
  for (const reason of ["error", "aborted", "length"] as const) {
    const history = [user([image]), assistant("toolUse"), result(secondImage, "b"), assistant(reason), user("retry with this"), result(thirdImage, "c")];
    const projected = projectImages(history, () => true);
    assert.equal(projected.omittedImages, 0);
    for (const target of [image, secondImage, thirdImage]) assert.equal(countImages(projected.messages, target), 1);
    assert.deepEqual(projectImages(history, () => true), projected);
  }
  assert.equal(projectImages([user([image]), user("additional instructions")], () => true).omittedImages, 0);
});

test("repeated tool reads deduplicate active images; fresh reads and attachments restore historical images", () => {
  const history = [user("read"), assistant("toolUse"), result(image, "first"), assistant("toolUse"), result(image, "repeat")];
  const repeated = projectImages(history, () => true);
  assert.equal(countImages(repeated.messages), 1);
  assert.equal(repeated.omittedImages, 1);
  assert.deepEqual(repeated.messages.slice(0, 3), history.slice(0, 3));
  const completed = [...history, assistant(), user("inspect again")];
  assert.equal(countImages(projectImages(completed, () => true).messages), 0);
  for (const fresh of [user([image]), result(image, "read-again"), result(image, "recall", RECALL_TOOL)]) {
    const active = [...completed, fresh, assistant("toolUse")];
    const projected = projectImages(active, () => true);
    assert.equal(countImages(projected.messages), 1);
    assert.deepEqual(projected.messages.at(-2), fresh);
    assert.equal(projected.omittedImages, 2);
  }
});

test("a failed response, unavailable source, small image and unsupported transport are not trimmed", () => {
  const history = [user([image]), assistant("error"), user("retry")];
  assert.equal(countImages(projectImages(history, () => true).messages), 1);
  assert.equal(countImages(projectImages([user([image]), assistant(), user("next")], () => false).messages), 1);
  assert.equal(projectImages([user([{ ...image, data: "aA==" }]), assistant(), user("next")], () => true).omittedImages, 0);
  const codex = { api: "openai-codex-responses", baseUrl: "https://example.test" };
  assert.equal(supportsProjection(codex), false);
  assert.equal(supportsProjection(codex, "sse"), true);
  assert.equal(supportsProjection({ api: "google-generative-ai", baseUrl: "https://example.test" }), false);
});

test("duplicate fresh blocks are transmitted once", () => {
  const projected = projectImages([user([image, image])], () => true);
  assert.equal(projected.omittedImages, 1);
  assert.equal(countImages(projected.messages), 1);
});

for (const duplicateCount of [0, 10]) {
  test(`60 image blocks with ${duplicateCount} duplicates preserve original session data`, () => {
    const distinct = Array.from({ length: 60 - duplicateCount }, (_, index) => ({
      ...image, data: Buffer.alloc(1024, index).toString("base64"),
    }));
    const duplicates = distinct.slice(0, duplicateCount).map(block => ({ ...block }));
    const manager = SessionManager.inMemory(process.cwd());
    manager.appendMessage(user([...distinct, ...duplicates]));
    const originalBranch = structuredClone(manager.getBranch());
    const messages = manager.buildSessionProjection().messages;
    const originalMessages = structuredClone(messages);

    const projected = projectImages(messages, () => true, indexSourceImages(messages));
    const message = projected.messages[0];
    assert(message.role === "user" && Array.isArray(message.content));
    assert.deepEqual(message.content.filter(block => block.type === "image"), distinct);
    assert.equal(message.content.length, 60);
    assert.equal(projected.omittedImages, duplicateCount);
    assert.equal(projected.omittedBase64Bytes, duplicates.reduce((sum, block) => sum + block.data.length, 0));
    assert.deepEqual(messages, originalMessages);
    assert.deepEqual(manager.getBranch(), originalBranch);
    assert.deepEqual(manager.buildSessionProjection().messages, originalMessages);
  });
}

test("stateless Messages APIs are supported but native incremental threads are bypassed", () => {
  const gateway = { api: "anthropic-messages", baseUrl: "https://example.test/v1" };
  const native = { ...gateway, baseUrl: "https://api.anthropic.com" };
  assert.equal(supportsProjection(gateway), true);
  assert.equal(supportsProjection(native), false);
  assert.equal(supportsProjection({ ...gateway, compat: { supportsMessageThreads: true } }), false);
  assert.equal(supportsProjection({ ...native, compat: { supportsMessageThreads: false } }), true);
});

test("duplicate pending tool images do not rewrite the first visible copy", () => {
  const history = [user("read"), assistant("toolUse"), result(image, "first")];
  const previous = projectImages(history, () => true).messages;
  const projected = projectImages([...history, result(image, "repeat")], () => true);
  assert.deepEqual(projected.messages.slice(0, history.length), previous);
  assert.equal(countImages(projected.messages), 1);
  assert.match(JSON.stringify(projected.messages.at(-1)), /only if not visible/i);
});

test("image IDs reuse digests without returning stale hashes for changed content", t => {
  const create = t.mock.method(crypto, "createHash");
  syncBuiltinESMExports();
  try {
    const mutable = { ...image };
    const before = imageId(mutable);
    assert.equal(imageId(mutable), before);
    assert.equal(create.mock.callCount(), 1);
    mutable.data = secondImage.data;
    assert.notEqual(imageId(mutable), before);
    assert.equal(create.mock.callCount(), 2);
    assert.equal(imageId(mutable), imageId(secondImage));
  } finally {
    create.mock.restore();
    syncBuiltinESMExports();
  }
});


test("sequential recalls accumulate visual evidence across tool calls and release it after task completion", () => {
  const history = [user([image, secondImage, thirdImage]), assistant(), user("compare again"), assistant("toolUse"), result(image, "recall-a", RECALL_TOOL), assistant("toolUse"), result(secondImage, "recall-b", RECALL_TOOL), assistant("toolUse"), result(thirdImage, "recall-c", RECALL_TOOL)];
  const projected = projectImages(history, () => true);
  for (const target of [image, secondImage, thirdImage]) assert.equal(countImages(projected.messages, target), 1);
  const continued = projectImages([...history, assistant("toolUse")], () => true);
  for (const target of [image, secondImage, thirdImage]) assert.equal(countImages(continued.messages, target), 1);
  const next = projectImages([...history, assistant(), user("next task")], () => true);
  for (const target of [image, secondImage, thirdImage]) assert.equal(countImages(next.messages, target), 0);
});


test("source lookup reuses hashes across Pi context clones and rejects changed or off-branch images", t => {
  const create = t.mock.method(crypto, "createHash");
  syncBuiltinESMExports();
  try {
    const source = { ...image, data: Buffer.alloc(65536, 7).toString("base64") };
    const history = [user([source]), assistant(), user("next")];
    for (let i = 0; i < 5; i++) {
      const lookup = indexSourceImages(history);
      const projected = projectImages(structuredClone(history), () => true, lookup);
      assert.equal(projected.omittedImages, 1);
      assert.equal(create.mock.callCount(), 1, "only hash the original stable image object");
      assert.equal(lookup({ ...source, mimeType: "image/jpeg" }), undefined);
      assert.equal(lookup({ ...source, data: secondImage.data }), undefined);
    }
    const offBranch = projectImages(structuredClone(history), () => true, indexSourceImages([]));
    assert.equal(offBranch.omittedImages, 0);
    assert.deepEqual(offBranch.messages, history);
  } finally {
    create.mock.restore();
    syncBuiltinESMExports();
  }
});

test("explicitly declared intermediate previews reduce cumulative payload while retaining original attachments and session data", () => {
  const images = Array.from({ length: 60 }, (_, i) => ({ ...image, data: Buffer.alloc(2048, i).toString("base64") }));
  const history: AgentMessage[] = [user(images.slice(0, 5))];
  let baselineBlocks = 0, trimmedBlocks = 0, baselineBytes = 0, trimmedBytes = 0;
  for (let i = 5; i < images.length; i++) {
    history.push(assistant("toolUse"), { ...result(images[i], `preview-${i}`, "preview"), details: { [PREVIEW_GROUP_DETAIL]: "view" } });
    const original = structuredClone(history);
    const baseline = projectImages(history.map(message => message.role === "toolResult" ? { ...message, details: undefined } : message), () => true);
    const projected = projectImages(history, () => true);
    const sent = (messages: AgentMessage[]) => messages.flatMap(message => message.role === "user" || message.role === "toolResult" ? Array.isArray(message.content) ? message.content.filter(block => block.type === "image") : [] : []);
    const before = sent(baseline.messages), after = sent(projected.messages);
    assert.deepEqual(after, [...images.slice(0, 5), images[i]]);
    assert.deepEqual(history, original);
    assert.equal(findImage(history, imageId(images[5])), images[5]);
    baselineBlocks += before.length;
    trimmedBlocks += after.length;
    baselineBytes += before.reduce((n, block) => n + block.data.length, 0);
    trimmedBytes += after.reduce((n, block) => n + block.data.length, 0);
  }
  assert.equal(baselineBlocks, 1815);
  assert.equal(trimmedBlocks, 330);
  assert(trimmedBytes < baselineBytes * 0.2);
  console.log(`60-image lifecycle: ${baselineBlocks} → ${trimmedBlocks} blocks; ${baselineBytes} → ${trimmedBytes} Base64 bytes across 55 projections.`);
});

test("only explicitly declared, successfully processed earlier preview batches may become references", () => {
  const preview = (block: ImageContent, id: string) => ({ ...result(block, id, "preview"), details: { [PREVIEW_GROUP_DETAIL]: "view" } });
  const a = preview(image, "a"), b = preview(secondImage, "b"), c = preview(thirdImage, "c");
  const project = (messages: AgentMessage[], recoverable = () => true) => projectImages(messages, recoverable);
  const base = [user("inspect"), assistant("toolUse"), a];
  for (const reason of ["error", "aborted", "length"] as const) {
    assert.equal(project([...base, assistant(reason), b]).omittedImages, 0);
  }
  assert.equal(project([...base, b]).omittedImages, 0, "parallel results must all remain in the same batch");
  assert.equal(project([...base, assistant("toolUse"), { ...b, isError: true }]).omittedImages, 0);
  assert.equal(project([...base, assistant("toolUse"), result(secondImage, "read", "read_image")]).omittedImages, 0);
  assert.equal(project([...base, assistant("toolUse"), b, c]).omittedImages, 1);
  assert.equal(project([...base, assistant("toolUse"), b], () => false).omittedImages, 0);
  const unbacked = projectImages([...base, assistant("toolUse"), b], () => true, block => block === secondImage ? undefined : imageId(block));
  assert.equal(unbacked.omittedImages, 0);
  const duplicate = project([...base, assistant("toolUse"), preview(image, "again")]);
  assert.deepEqual(duplicate.messages[2], a, "exact duplicates keep the first visible copy");
  const recalled = [...base, assistant("toolUse"), b, assistant("toolUse"), result(image, "recall", RECALL_TOOL), assistant("toolUse"), c];
  const trimmed = project(recalled);
  assert.equal(countImages(trimmed.messages, image), 1);
  assert.deepEqual(trimmed.messages[6], recalled[6], "an explicitly recalled image remains visible");
  assert.equal(countImages(trimmed.messages, secondImage), 0);
  assert.equal(countImages(trimmed.messages, thirdImage), 1);
});

test("native read directories and explicit third-party preview groups isolate replacement", () => {
  const desktop = "/workspace/desktop", mobile = "/workspace/mobile";
  const imageFor = (n: number) => ({ ...image, data: Buffer.alloc(1024, n).toString("base64") });
  const read = (n: number, dir?: string) => ({ ...result(imageFor(n), "read-" + n, "read"), details: dir ? { [READ_PREVIEW_DIR_DETAIL]: dir } : undefined });
  const capture = (n: number, group?: string, tool = "preview") => ({ ...result(imageFor(n), "preview-" + n, tool), details: group === undefined ? undefined : { [PREVIEW_GROUP_DETAIL]: group } });
  const messages = [user([imageFor(9)]), ...[read(1, desktop), read(2, mobile), read(3), read(4, "/outside"),
    capture(5, "desktop"), capture(6, "mobile"), capture(7, "desktop", "other"), read(10, desktop), capture(11, "desktop"),
    capture(12, "", "preview"), read(13, desktop), capture(14), capture(15), { ...capture(16), details: { imageContextTrimmerPreviewGroup: "desktop" } }, read(17, "/workspace"), read(18, "/workspace/desktop/nested"), read(19, "/other-session/desktop")].flatMap(message => [assistant("toolUse"), message])];
  const projected = projectImages(messages, () => true, imageId, undefined, "/workspace");
  for (const n of [1, 5, 10]) assert.equal(countImages(projected.messages, imageFor(n)), 0, "retired " + n);
  for (const n of [2, 3, 4, 6, 7, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19]) assert.equal(countImages(projected.messages, imageFor(n)), 1, "protected " + n);
  assert.equal(projected.omittedImages, 3);
  assert.equal(projectImages(messages, () => true).omittedImages, 1, "only explicit tool declarations work without a native preview root");
  const recalled = [...messages, assistant("toolUse"), result(imageFor(1), "recall", RECALL_TOOL)];
  assert.equal(countImages(projectImages(recalled, () => true, imageId, undefined, "/workspace").messages, imageFor(1)), 1);
});

test("disabling preview rotation keeps replaced previews visible and leaves them unprotected", () => {
  const root = "/workspace/previews", view = `${root}/dashboard`;
  const capture = (n: number) => ({ ...result({ ...image, data: Buffer.alloc(1024, n).toString("base64") }, "preview-" + n, "preview"), details: { [PREVIEW_GROUP_DETAIL]: view } });
  const messages = [user("Render it"), ...[1, 2, 3].flatMap(n => [assistant("toolUse"), capture(n)])];
  const rotated = projectImages(messages, () => true, imageId, undefined, root);
  assert.equal(countImages(rotated.messages, { ...image, data: Buffer.alloc(1024, 1).toString("base64") }), 0, "rotation replaces the first preview");
  assert.equal(rotated.omittedImages, 2);
  assert.equal(rotated.previewUsage.replacedGroups.size, 1);

  const frozen = projectImages(messages, () => true, imageId, undefined, root, false);
  assert.notEqual(frozen.messages, messages, "historical copies still become references");
  for (const n of [1, 2, 3]) assert.equal(countImages(frozen.messages, { ...image, data: Buffer.alloc(1024, n).toString("base64") }), 1, "kept " + n);
  assert.equal(frozen.omittedImages, 0);
  assert.equal(frozen.previewUsage.replacedGroups.size, 0, "no replacement is reported while rotation is off");
  assert.equal(frozen.previewUsage.results.length, 3, "preview usage is still observed");
});

test("disabling preview rotation still collapses images from completed tasks", () => {
  const root = "/workspace/previews", view = `${root}/dashboard`;
  const capture = (n: number) => ({ ...result({ ...image, data: Buffer.alloc(1024, n).toString("base64") }, "preview-" + n, "preview"), details: { [PREVIEW_GROUP_DETAIL]: view } });
  const messages = [user("Render it"), assistant("toolUse"), capture(1), assistant("toolUse"), capture(2), assistant(), user("Next")];
  const frozen = projectImages(messages, () => true, imageId, undefined, root, false);
  assert.equal(countImages(frozen.messages, { ...image, data: Buffer.alloc(1024, 1).toString("base64") }), 0, "finished-task evidence becomes a reference");
  assert.equal(countImages(frozen.messages, { ...image, data: Buffer.alloc(1024, 2).toString("base64") }), 0);
});

test("preview usage distinguishes reused, split, and ungrouped directories without counting repeated requests", () => {
  const root = "/workspace/previews", view = `${root}/dashboard`;
  for (const [dirs, expected] of [
    [[view, view, view], [3, 0, 1, 1]],
    [[`${root}/v1`, `${root}/v2`, `${root}/v3`], [3, 0, 3, 0]],
    [[undefined, undefined, undefined], [0, 3, 0, 0]],
  ] as const) {
    const history = [user("Inspect"), ...[image, secondImage, thirdImage].flatMap((block, i) => [assistant("toolUse"), {
      ...result(block, `read-${i}`, "read"), details: dirs[i] ? { [READ_PREVIEW_DIR_DETAIL]: dirs[i] } : undefined,
    }])];
    const stats = emptyStatistics();
    for (const messages of [history.slice(0, 3), history, history, [...history, assistant(), user("Next task")]]) {
      recordPreviewUsage(stats, projectImages(messages, () => true, imageId, undefined, root).previewUsage);
    }
    assert.deepEqual([stats.groupedPreviewImages, stats.ungroupedToolImages, stats.previewGroups, stats.replacedPreviewGroups], expected);
  }
});
