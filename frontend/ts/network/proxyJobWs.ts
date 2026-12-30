import { z } from "zod";

export type ProxyJobWsEvent =
  | { type: "job_accepted"; jobId: string }
  | {
      type: "upstream_headers";
      status: number;
      headers: Record<string, string>;
    }
  | { type: "chunk"; dataBase64: string }
  | { type: "error"; status?: number; message: string }
  | { type: "done" }
  | { type: "ping"; ts: number };

const proxyJobWsEventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("job_accepted"), jobId: z.string() }),
  z.strictObject({
    type: z.literal("upstream_headers"),
    status: z.number(),
    headers: z.record(z.string(), z.string()),
  }),
  z.strictObject({ type: z.literal("chunk"), dataBase64: z.string() }),
  z.strictObject({
    type: z.literal("error"),
    status: z.optional(z.number()),
    message: z.string(),
  }),
  z.strictObject({ type: z.literal("done") }),
  z.strictObject({ type: z.literal("ping"), ts: z.number() }),
]);

export function parseProxyJobWsEvent(raw: string): ProxyJobWsEvent | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = proxyJobWsEventSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function decodeProxyJobWsChunk(dataBase64: string): Uint8Array {
  return Buffer.from(dataBase64, "base64");
}

export function formatProxyStreamErrorMessage(
  status: number | undefined,
  message: string,
): string {
  const text = message;
  if (
    status === 504 ||
    status === 524 ||
    text.includes("Cloudflare") ||
    text.includes("Gateway time-out") ||
    text.includes("A timeout occurred")
  ) {
    return `Cloudflare/origin timeout (${status ?? "unknown"}). The origin server did not start sending response in time.`;
  }

  return text || `Proxy stream failed (${status ?? "unknown"})`;
}
