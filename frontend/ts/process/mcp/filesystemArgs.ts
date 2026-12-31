import { z } from "zod";
import type { JsonRpcPayload } from "./mcpParsing.ts";
import type { RPCToolCallContent } from "./mcplib";

const fileSystemArgsSchema = z.strictObject({
  path: z.string().optional(),
  content: z.string().optional(),
  pattern: z.string().optional(),
  source: z.string().optional(),
  destination: z.string().optional(),
  maxDepth: z.number().optional(),
  caseSensitive: z.boolean().optional(),
  byContent: z.boolean().optional(),
  showHidden: z.boolean().optional(),
});

export type FileSystemArgs = z.infer<typeof fileSystemArgsSchema>;

export type SearchFilesArgs = {
  pattern?: string;
  content?: string;
  path: string;
  maxDepth: number;
  caseSensitive: boolean;
};

export function parseFileSystemArgs(
  args: JsonRpcPayload | undefined,
): FileSystemArgs {
  if (args === undefined || args === null) {
    return fileSystemArgsSchema.parse({});
  }
  return fileSystemArgsSchema.parse(args);
}

export function toSearchFilesArgs(args: FileSystemArgs): SearchFilesArgs {
  return {
    pattern: args.pattern,
    content: args.content,
    path: args.path ?? "",
    maxDepth: args.maxDepth ?? 10,
    caseSensitive: args.caseSensitive ?? false,
  };
}

export function noDirectoryResult(): RPCToolCallContent[] {
  return [
    {
      type: "text",
      text: "No directory available. Directory selection may have been cancelled or failed.",
    },
  ];
}
