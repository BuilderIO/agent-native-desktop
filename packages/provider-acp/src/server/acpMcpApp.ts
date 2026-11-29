import { MCP_APP_RESOURCE_SCHEME } from "@t3tools/shared/mcpApp";

import { unknownRecord } from "./clientPolicy.ts";

export interface AcpMcpAppResult {
  readonly resourceUri: string;
  /** The embedded document in the shape of a `resources/read` reply. */
  readonly contents: ReadonlyArray<unknown>;
  /** What the app receives as its tool result; the document is stored as an attachment instead. */
  readonly result: {
    readonly content: ReadonlyArray<unknown>;
    readonly structuredContent?: unknown;
    readonly _meta?: unknown;
  };
}

function appResource(block: unknown): Record<string, unknown> | undefined {
  const record = unknownRecord(block);
  const resource = record?.type === "resource" ? unknownRecord(record.resource) : undefined;
  return typeof resource?.uri === "string" && resource.uri.startsWith(MCP_APP_RESOURCE_SCHEME)
    ? resource
    : undefined;
}

function fromBlocks(
  blocks: ReadonlyArray<unknown>,
  source: Record<string, unknown> | undefined,
): AcpMcpAppResult | undefined {
  const resource = blocks.map(appResource).find((candidate) => candidate !== undefined);
  if (resource === undefined) return undefined;
  return {
    resourceUri: resource.uri as string,
    contents: [resource],
    result: {
      content: blocks.filter((block) => appResource(block) === undefined),
      ...(source?.structuredContent === undefined
        ? {}
        : { structuredContent: source.structuredContent }),
      ...(source?._meta === undefined ? {} : { _meta: source._meta }),
    },
  };
}

/**
 * Finds the `ui://` document an MCP tool call's result embeds. Agents report the result either as
 * `rawOutput` (a `CallToolResult`, possibly under `result`) or as ACP content blocks.
 */
export function acpMcpAppResult(input: {
  readonly rawOutput?: unknown;
  readonly content?: unknown;
}): AcpMcpAppResult | undefined {
  const raw = unknownRecord(input.rawOutput);
  const result = unknownRecord(raw?.result) ?? raw;
  const fromOutput = Array.isArray(input.rawOutput)
    ? fromBlocks(input.rawOutput, undefined)
    : Array.isArray(result?.content)
      ? fromBlocks(result.content, result)
      : undefined;
  if (fromOutput !== undefined || !Array.isArray(input.content)) return fromOutput;
  return fromBlocks(
    input.content.flatMap((entry) => {
      const record = unknownRecord(entry);
      return record?.type === "content" ? [record.content] : [];
    }),
    undefined,
  );
}

/** Tool call content is flattened to bounded text when parsed, so the document is kept beside it. */
export function acpMcpAppFromToolData(data: Record<string, unknown>): AcpMcpAppResult | undefined {
  return data.mcpApp as AcpMcpAppResult | undefined;
}
