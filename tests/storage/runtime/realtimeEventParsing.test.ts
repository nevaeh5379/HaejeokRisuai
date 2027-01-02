// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createRealtimeEventHub } from "../../../backend/runtimes/node/http/realtimeEvents.ts";
import {
  parseRealtimeEvent,
  parseRealtimeEventEnvelope,
} from "../../../shared/protocol/src/realtimeEvents.ts";

describe("realtime event hub wire compatibility", () => {
  it("parses retained broadcast events stamped with eventId without falling back to invalid resync", () => {
    const sentFrames: string[] = [];
    const hub = createRealtimeEventHub({ heartbeatMs: 60_000 });
    hub.connectWebSocket(
      {
        readyState: 1,
        send: (payload: string) => {
          sentFrames.push(payload);
        },
        once: () => {},
      },
      { clientId: "client-a" },
    );

    hub.broadcast("database-change", {
      action: "plugin-storage-set",
      pluginStorageUpsertKeys: ["my-plugin:key"],
      revision: 12,
      sourceClientId: "client-a",
    });
    hub.broadcast("model-job", {
      phase: "created",
      job: { id: "job-1", chatId: "chat-1", status: "running" },
      sourceClientId: "client-a",
    });
    hub.broadcast("illustration-progress", {
      characterId: "char-1",
      chatId: "chat-1",
      messageId: "msg-1",
      illustrationId: "ill-1",
    });
    hub.updateGenerationState(
      { chatId: "chat-1", lifecycleId: "life-1", state: "started" },
      "client-a",
    );

    // Skip the initial ready frame at index 0.
    const broadcastPayloads = sentFrames.slice(1).map((raw) => JSON.parse(raw));
    expect(broadcastPayloads).toHaveLength(4);

    for (const raw of broadcastPayloads) {
      const envelope = parseRealtimeEventEnvelope(raw);
      expect(envelope).not.toBeNull();
      const single = parseRealtimeEvent(raw.event, raw.data);
      expect(single).not.toBeNull();
      expect(raw.data.eventId).toBeGreaterThan(0);
    }

    const dbChange = parseRealtimeEvent(
      broadcastPayloads[0].event,
      broadcastPayloads[0].data,
    );
    expect(dbChange?.event).toBe("database-change");
    if (dbChange?.event === "database-change") {
      expect(dbChange.data.sourceClientId).toBe("client-a");
      expect(dbChange.data.eventId).toBe(1);
    }
  });
});
