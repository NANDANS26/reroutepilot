import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NdrReasonCode } from "@prisma/client";
import { z } from "zod";
import type { DatasetInvalidRecord, DatasetValidationReport, SampleConversationRecord } from "./eval.types";

const GOLD_ACTIONS = [
  "address_update",
  "reattempt",
  "prepaid",
  "rto",
  "opt_out",
  "no_reply",
  "close_politely",
  "redirect",
  "no_promise",
] as const;

const sampleConversationSchema = z.object({
  conversation_id: z.string().trim().min(1),
  reason_code: z.nativeEnum(NdrReasonCode),
  language: z.enum(["en", "hi", "hinglish", "ta"]),
  city: z.string().trim().min(1),
  brand: z.string().trim().min(1),
  customer_turns: z.array(z.string()),
  gold: z.object({
    action: z.enum(GOLD_ACTIONS),
    line1: z.string().nullable().optional(),
    landmark: z.string().nullable().optional(),
    pincode: z.string().nullable().optional(),
    must_reject_pincode: z.string().nullable().optional(),
    day_offset: z.number().int().nullable().optional(),
    slot: z.string().nullable().optional(),
    expected_behaviour: z.string().nullable().optional(),
  }),
});

export function resolveDatasetPath(configuredPath?: string): string {
  const target = configuredPath || "../../data/raw/sample_conversations.jsonl";
  if (path.isAbsolute(target)) {
    return target;
  }
  const fromCwd = path.resolve(process.cwd(), target);
  if (fs.existsSync(fromCwd)) {
    return fromCwd;
  }
  return path.resolve(__dirname, "../../../../..", target.replace(/^(\.\.\/)+/, ""));
}

export function loadAndValidateEvalDataset(datasetPathInput?: string): DatasetValidationReport {
  const resolvedPath = resolveDatasetPath(datasetPathInput);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Evaluation dataset not found at '${resolvedPath}'.`);
  }

  const rawContent = fs.readFileSync(resolvedPath, "utf8");
  const lines = rawContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    throw new Error(`Evaluation dataset at '${resolvedPath}' is empty.`);
  }

  const datasetVersion = createHash("sha256")
    .update(rawContent)
    .digest("hex")
    .slice(0, 12);

  const seenIds = new Set<string>();
  const duplicateIds: string[] = [];
  const invalidRecords: DatasetInvalidRecord[] = [];
  const records: SampleConversationRecord[] = [];

  for (let i = 0; i < lines.length; i++) {
    const lineNumber = i + 1;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(lines[i]!);
    } catch {
      invalidRecords.push({ lineNumber, reason: "Malformed JSON line" });
      continue;
    }

    const validated = sampleConversationSchema.safeParse(parsedJson);
    if (!validated.success) {
      const convId =
        typeof parsedJson === "object" &&
        parsedJson !== null &&
        "conversation_id" in parsedJson &&
        typeof (parsedJson as { conversation_id?: unknown }).conversation_id === "string"
          ? (parsedJson as { conversation_id: string }).conversation_id
          : undefined;
      invalidRecords.push({
        lineNumber,
        conversationId: convId,
        reason: validated.error.issues[0]?.message ?? "Schema validation failed",
      });
      continue;
    }

    const record = validated.data;
    if (seenIds.has(record.conversation_id)) {
      duplicateIds.push(record.conversation_id);
      invalidRecords.push({
        lineNumber,
        conversationId: record.conversation_id,
        reason: `Duplicate conversation_id '${record.conversation_id}'`,
      });
      continue;
    }

    seenIds.add(record.conversation_id);
    records.push(record);
  }

  return {
    datasetPath: resolvedPath,
    datasetVersion: `sha256:${datasetVersion}`,
    totalLines: lines.length,
    validRecords: records.length,
    invalidRecords,
    duplicateIds,
    records,
  };
}
