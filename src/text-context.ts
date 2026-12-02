import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { TextContent } from "@earendil-works/pi-ai";
import { isWithinDir } from "./image-context.ts";

export const RECALL_TEXT_TOOL = "trimmer_recall_context_result";
export const TEXT_GROUP_DETAIL = "imageContextTrimmerReplaceableTextGroup";
export const READ_TEXT_GROUP_DETAIL = "imageContextTrimmerReadTextGroup";

type TextResult = Omit<Extract<AgentMessage, { role: "toolResult" }>, "content"> & { content: TextContent[] };

function textResult(message: AgentMessage): message is TextResult {
  return message.role === "toolResult" && !message.isError && message.toolName !== RECALL_TEXT_TOOL &&
    Array.isArray(message.content) && message.content.length > 0 && message.content.every(block => block.type === "text");
}

function groupOf(message: TextResult, root?: string): string | undefined {
  const details = message.details as Record<string, unknown> | undefined;
  if (message.toolName === "read") {
    const dir = details?.[READ_TEXT_GROUP_DETAIL];
    return root && typeof dir === "string" && isWithinDir(root, dir) && dir === join(root, basename(dir)) ? JSON.stringify(["read", dir]) : undefined;
  }
  const group = details?.[TEXT_GROUP_DETAIL];
  return typeof group === "string" && group && group.trim() === group ? JSON.stringify([message.toolName, group]) : undefined;
}

export function textResultId(message: TextResult): string {
  return createHash("sha256").update(JSON.stringify([message.toolCallId, message.toolName, message.content.map(block => block.text)])).digest("hex");
}

export function findTextResult(messages: readonly AgentMessage[], id: string): TextContent[] | undefined {
  for (const message of messages) {
    if (textResult(message) && textResultId(message) === id) return message.content;
  }
}

export function projectTextResults(messages: AgentMessage[], sources: readonly AgentMessage[], options: { root?: string; allowNew: boolean; previous?: ReadonlySet<string> }) {
  const sourcesByCall = new Map<string, { message: TextResult; generation: number } | null>();
  let generation = 0;
  for (const source of sources) {
    if (source.role === "assistant" && (source.stopReason === "stop" || source.stopReason === "toolUse")) generation++;
    if (textResult(source)) sourcesByCall.set(source.toolCallId, sourcesByCall.has(source.toolCallId) ? null : { message: source, generation });
  }
  const candidates: Array<{ index: number; generation: number; group: string; message: TextResult }> = [];
  const latest = new Map<string, number>();
  // Only recognize complete, unchanged session results; earlier context transformers retain ownership of their edits.
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (!textResult(message)) continue;
    const group = groupOf(message, options.root);
    const original = sourcesByCall.get(message.toolCallId);
    const source = original?.message;
    if (!group || !original || !source || source.toolName !== message.toolName || groupOf(source, options.root) !== group || source.content.length !== message.content.length ||
        !source.content.every((block, index) => block.text === message.content[index].text)) continue;
    candidates.push({ index: i, generation: original.generation, group, message });
    latest.set(group, Math.max(latest.get(group) ?? 0, original.generation));
  }
  const result = messages.slice();
  const omitted = new Set<string>();
  let omittedResults = 0, omittedBytes = 0;
  for (const candidate of candidates) {
    if (candidate.generation >= latest.get(candidate.group)!) continue;
    const { message, index } = candidate;
    const id = textResultId(message);
    if (!options.allowNew && !options.previous?.has(id)) continue;
    const text = `[Context result reference ${id}. Use ${RECALL_TEXT_TOOL} if exact historical text is needed.]`;
    const saved = message.content.reduce((sum, block) => sum + Buffer.byteLength(block.text), 0) - Buffer.byteLength(text);
    if (saved <= 0) continue;
    result[index] = { ...message, content: [{ type: "text", text }] };
    omitted.add(id);
    omittedResults++;
    omittedBytes += saved;
  }
  return { messages: result, omitted, omittedResults, omittedBytes };
}
