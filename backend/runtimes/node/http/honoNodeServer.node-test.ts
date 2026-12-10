"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { Hono } from "hono";
import { getRequestListener } from "@hono/node-server";
import { createHonoRateLimiter } from "./honoRateLimit.ts";
import { createRequestBodyLimitMiddleware } from "./requestBodyLimit.ts";

async function startServer(app: Hono) {
  const server = http.createServer(getRequestListener(app.fetch));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("Hono Node listener serves Web responses without a compatibility bridge", async () => {
  const app = new Hono();
  app.get("/api/echo", (c) =>
    c.json({ path: c.req.path, query: c.req.query("q") }),
  );
  const server = await startServer(app);
  try {
    const response = await fetch(`${server.baseUrl}/api/echo?q=hello`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      path: "/api/echo",
      query: "hello",
    });
  } finally {
    await server.close();
  }
});

test("Hono rate limiter uses the Node socket address", async () => {
  const app = new Hono();
  app.use(
    "*",
    createHonoRateLimiter({
      windowMs: 60_000,
      max: 2,
      message: { error: "Too many requests" },
    }),
  );
  app.get("/limited", (c) => c.json({ ok: true }));
  const server = await startServer(app);
  try {
    assert.equal((await fetch(`${server.baseUrl}/limited`)).status, 200);
    assert.equal((await fetch(`${server.baseUrl}/limited`)).status, 200);
    const limited = await fetch(`${server.baseUrl}/limited`);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("ratelimit-limit"), "2");
    assert.deepEqual(await limited.json(), { error: "Too many requests" });
  } finally {
    await server.close();
  }
});

test("body limit rejects oversized JSON before the route reads it", async () => {
  const app = new Hono();
  app.use("*", createRequestBodyLimitMiddleware());
  app.post("/upload", async (c) => c.json(await c.req.json()));
  const response = await app.fetch(
    new Request("http://localhost/upload", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": String(101 * 1024 * 1024),
      },
      body: "{}",
    }),
  );
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), {
    error: "Request payload exceeds the configured 100mb limit",
    code: "payload_too_large",
  });
});
