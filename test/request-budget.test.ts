import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { applyImageBudget, imageBudgetPrefix, imageId } from "../src/image-context.ts";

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
});

test("images that cannot be identified or recalled keep their bytes", () => {
  const messages = [user([text("do it")]), assistant(2), toolResult(1), assistant(3), toolResult(2), assistant(4), toolResult(3)];
  const unknown = applyImageBudget(messages, () => true, () => undefined, { maxImages: 1 });
  assert.equal(unknown.budgetImages, 0);
  const unrecoverable = applyImageBudget(messages, () => false, imageId, { maxImages: 1 });
  assert.equal(unrecoverable.budgetImages, 0);
  assert.equal(visible(unrecoverable.messages).length, 3);
});

test("budget trimming runs on the projected request and stacks with preview replacement", async () => {
  const { projectImages } = await import("../src/image-context.ts");
  const messages = [user([text("do it")]), ...[1, 2, 3, 4, 5, 6].flatMap(n => [assistant(n * 2), toolResult(n)])];
  const projected = projectImages(messages, () => true);
  assert.equal(projected.omittedImages, 0, "no preview grouping configured");
  const result = applyImageBudget(projected.messages, () => true, imageId, { maxImages: 3, countQuantum: 2 });
  assert.equal(result.budgetImages, 4, "excess 3 rounds up to a 2-step quantum twice");
  assert.equal(visible(result.messages).length, 2);
});