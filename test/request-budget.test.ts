import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { applyImageBudget, imageBudgetPrefix, imageId, projectImages, PREVIEW_GROUP_DETAIL, RECALL_TOOL } from "../src/image-context.ts";

const asMessage = (message: object) => message as unknown as AgentMessage;
const image = (n: number) => ({ type: "image" as const, mimeType: "image/png", data: Buffer.alloc(1200, n).toString("base64") });
const text = (value: string) => ({ type: "text" as const, text: value });
const user = (content: object[]) => asMessage({ role: "user", content, timestamp: 1 });
const toolResult = (n: number, block = image(n)) => asMessage({ role: "toolResult", toolCallId: `c${n}`, toolName: "read", content: [text("file"), block], isError: false, timestamp: n });
const assistant = (timestamp: number) => asMessage({ role: "assistant", content: [text("ok")], stopReason: "toolUse", timestamp });

const visible = (messages: readonly AgentMessage[]) => messages.flatMap(message => {
  const content = (message as { content?: unknown }).content;
  return Array.isArray(content) ? (content as { type: string; data?: string }[]).filter(block => block.type === "image").map(block => block.data ?? "") : [];
});
const base64Bytes = (messages: readonly AgentMessage[]) => visible(messages).reduce((sum, data) => sum + data.length, 0);

test("prefix count is oldest-first, honours both bounds and rounds up to the quanta", () => {
  assert.equal(imageBudgetPrefix([100, 100, 100], {}), 0);
  assert.equal(imageBudgetPrefix([100, 100, 100], { maxImages: 0, maxBytes: 0 }), 0);
  assert.equal(imageBudgetPrefix([100, 100, 100], { maxImages: 3 }), 0);
  assert.equal(imageBudgetPrefix([100, 100, 100], { maxImages: 2 }), 1);
  assert.equal(imageBudgetPrefix([100, 100, 100], { maxBytes: 250 }), 1);
  assert.equal(imageBudgetPrefix([100, 100, 100], { maxBytes: 150 }), 2);
  assert.equal(imageBudgetPrefix([100, 100, 100], { maxImages: 2, countQuantum: 4 }), 3);
  assert.equal(imageBudgetPrefix([100, 100, 100], { maxBytes: 250, byteQuantum: 512 }), 3);
  assert.equal(imageBudgetPrefix([40, 300, 40], { maxBytes: 320 }), 2);
});

test("a disabled budget leaves the request untouched", () => {
  const messages = [user([text("do it")]), assistant(2), toolResult(1), assistant(3), toolResult(2), assistant(4), toolResult(3)];
  const result = applyImageBudget(messages, () => true, imageId, { maxImages: 0, maxBytes: 0 });
  assert.equal(result.messages, messages);
  assert.equal(result.budgetImages, 0);
});

test("an image-count cap replaces the oldest images and keeps the newest", () => {
  const messages = [user([text("do it")]), ...[1, 2, 3, 4, 5].flatMap(n => [assistant(n * 2), toolResult(n)])];
  const result = applyImageBudget(messages, () => true, imageId, { maxImages: 2, countQuantum: 1 });
  assert.equal(result.budgetImages, 3);
  assert.equal(visible(result.messages).length, 2);
  const [first, second] = visible(result.messages).map(data => Number(Buffer.from(data, "base64")[0]));
  assert.deepEqual([first, second], [4, 5], "newest two images survive");
  const referenced = result.messages.flatMap(message => {
    const content = (message as { content?: unknown }).content;
    return Array.isArray(content) ? (content as { type: string; text?: string }[]) : [];
  }).filter(block => block.type === "text" && (block.text ?? "").startsWith("[Image reference"));
  assert.equal(referenced.length, 3);
  assert.match(referenced[0].text ?? "", /recall_context_image/);
});

test("a byte cap trims until the payload fits", () => {
  const big = Buffer.alloc(9000, 7).toString("base64");
  const messages = [user([text("do it")]), assistant(2), toolResult(1, { type: "image" as const, mimeType: "image/png", data: big }), assistant(3), toolResult(2, { type: "image" as const, mimeType: "image/png", data: big }), assistant(4), toolResult(3)];
  const result = applyImageBudget(messages, () => true, imageId, { maxBytes: 14_000, byteQuantum: 1 });
  assert.equal(result.budgetImages, 1);
  assert.ok(base64Bytes(result.messages) <= 14_000);
  assert.equal(visible(result.messages).length, 2);
});

test("the newest image is never stripped, even when one image alone exceeds the cap", () => {
  const huge = Buffer.alloc(50_000, 3).toString("base64");
  const messages = [user([text("do it")]), assistant(2), toolResult(1, { type: "image" as const, mimeType: "image/png", data: huge })];
  const result = applyImageBudget(messages, () => true, imageId, { maxImages: 0, maxBytes: 1000 });
  assert.equal(result.budgetImages, 0);
  assert.equal(visible(result.messages).length, 1);
  assert.equal(result.budgetExceeded, true);
});

test("images that cannot be identified or recalled keep their bytes", () => {
  const messages = [user([text("do it")]), assistant(2), toolResult(1), assistant(3), toolResult(2), assistant(4), toolResult(3)];
  const unknown = applyImageBudget(messages, () => true, () => undefined, { maxImages: 1 });
  assert.equal(unknown.budgetImages, 0);
  const unrecoverable = applyImageBudget(messages, () => false, imageId, { maxImages: 1 });
  assert.equal(unrecoverable.budgetImages, 0);
  assert.equal(visible(unrecoverable.messages).length, 3);
});

test("budget trimming runs on the projected request and stacks with actual preview replacement", () => {
  const preview = (n: number, group: string) => ({ ...toolResult(n), toolName: "preview", details: { [PREVIEW_GROUP_DETAIL]: group } }) as AgentMessage;
  const messages = [user([text("do it")]), ...[preview(1, "desktop"), toolResult(2), preview(3, "mobile"), toolResult(4), preview(5, "desktop"), toolResult(6)].flatMap((message, n) => [assistant(n * 2), message])];
  const projected = projectImages(messages, () => true);
  assert.equal(projected.omittedImages, 1);
  const result = applyImageBudget(projected.messages, () => true, imageId, { maxImages: 3, countQuantum: 2 }, { raw: messages });
  assert.equal(result.budgetImages, 2);
  assert.deepEqual(visible(result.messages), [image(3).data, image(5).data, image(6).data]);
});

test("with preview rotation off the budget can still reclaim the older previews it keeps visible", () => {
  const root = "/workspace/previews", view = `${root}/dashboard`;
  const preview = (n: number) => ({ ...toolResult(n), toolName: "preview", details: { [PREVIEW_GROUP_DETAIL]: view } }) as AgentMessage;
  const messages = [user([text("do it")]), ...[1, 2, 3, 4, 5].flatMap(n => [assistant(n * 2), preview(n)])];
  const projected = projectImages(messages, () => true, imageId, undefined, root, false);
  assert.equal(projected.omittedImages, 0, "rotation is off: every preview stays visible");
  assert.equal(visible(projected.messages).length, 5);
  const result = applyImageBudget(projected.messages, () => true, imageId, { maxImages: 2, countQuantum: 1 }, { raw: messages, readPreviewRoot: root });
  assert.equal(result.budgetImages, 3, "the budget, not rotation, removes the older previews");
  assert.deepEqual(visible(result.messages), [image(4).data, image(5).data]);
});

test("active user attachments, recalls, and the complete pending batch take priority over the target", () => {
  const recalled = { ...toolResult(3), toolName: RECALL_TOOL } as AgentMessage;
  const raw = [user([image(1), image(2)]), assistant(2), toolResult(3), assistant(4), recalled, assistant(6), toolResult(4), assistant(8), toolResult(5), toolResult(6)];
  const projected = projectImages(raw, () => true);
  const result = applyImageBudget(projected.messages, () => true, imageId, { maxImages: 1 }, { raw });
  assert.deepEqual(visible(result.messages), [1, 2, 3, 5, 6].map(n => image(n).data));
  assert.equal(result.budgetImages, 1);
  assert.equal(result.budgetExceeded, true);
  assert.equal(visible(raw).length, 7, "original history is never modified");
});

test("unrecoverable or tiny older images do not prevent eligible later images meeting the target", () => {
  const tiny = { ...image(9), data: "A".repeat(16) };
  const raw = [user([text("inspect")]), assistant(2), toolResult(1), assistant(3), toolResult(9, tiny), assistant(4), toolResult(2), assistant(5), toolResult(3), assistant(6), toolResult(4)];
  const result = applyImageBudget(raw, id => id !== imageId(image(1)), imageId, { maxImages: 4 });
  assert.deepEqual(visible(result.messages), [image(1).data, tiny.data, image(3).data, image(4).data]);
  assert.equal(result.budgetExceeded, false);
});

test("issued offloads remain stable below the target and an explicit recall restores the original", () => {
  const raw = [user([text("inspect")]), ...[1, 2, 3, 4].flatMap(n => [assistant(n * 2), toolResult(n)])];
  const budget = { maxImages: 3, countQuantum: 2 };
  const first = applyImageBudget(raw, () => true, imageId, budget);
  assert.equal(first.budgetImages, 2);
  // A lifecycle projection independently removes the second image, lowering pressure without restoring the first.
  const projection = raw.map((message, i) => i === 4 ? { ...message, content: [text("retired")] } as AgentMessage : message);
  const next = applyImageBudget(projection, () => true, imageId, budget, { raw, previous: first.offloaded });
  assert.deepEqual(visible(next.messages), [3, 4].map(n => image(n).data));
  const recalled = [...raw, assistant(10), { ...toolResult(1), toolName: RECALL_TOOL } as AgentMessage];
  const normal = projectImages(recalled, () => true);
  const restored = applyImageBudget(normal.messages, () => true, imageId, budget, { raw: recalled, previous: first.offloaded });
  assert(visible(restored.messages).includes(image(1).data));
  assert.equal(restored.offloaded.has("2:1"), false);
});
