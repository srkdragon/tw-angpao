// test/bridge.test.ts
//
// Drives the real curl_cffi bridge (Python + curl_cffi) against a raw local
// HTTP server, so the request bytes are seen exactly as sent: a fetch-based
// server would hand back headers re-sorted. Needs TWA_PYTHON pointing at a
// Python with requirements.txt installed; CI always sets it.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createServer, type Server } from "node:net";
import {
  CURL_CFFI_VERSION,
  CurlCffiTransport,
  IMPERSONATE,
  TransportUnavailableError,
  fetchJsonPostHeaders,
  type BrowserStep
} from "../src/browser";

type Captured = { head: string; body: string };

const python = process.env.TWA_PYTHON;

describe.skipIf(!python)("curl_cffi bridge", () => {
  const captured: Captured[] = [];
  let server: Server;
  let origin = "";

  beforeAll(async () => {
    server = createServer((socket) => {
      let buffer = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        const end = buffer.indexOf("\r\n\r\n");
        if (end < 0) return;
        const head = buffer.subarray(0, end).toString("latin1");
        const length = Number(/\r\ncontent-length: (\d+)/i.exec(head)?.[1] ?? 0);
        if (buffer.length < end + 4 + length) return;
        const body = buffer.subarray(end + 4, end + 4 + length).toString("utf8");
        buffer = buffer.subarray(end + 4 + length);
        captured.push({ head, body });
        const path = head.split(" ")[1];
        const extra =
          path === "/page"
            ? "set-cookie: visit=abc; Path=/\r\n"
            : path === "/challenged"
              ? "cf-mitigated: challenge\r\n"
              : "";
        const payload = '{"status":{"code":"SUCCESS","message":"ok"}}';
        socket.write(
          `HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n${extra}content-length: ${payload.length}\r\n\r\n${payload}`
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no server address");
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterAll(() => {
    server.close();
  });

  const transport = () => new CurlCffiTransport({ python, timeoutMs: 15_000 });

  it("reports the pinned curl_cffi and target without sending anything", async () => {
    const before = captured.length;
    const check = await transport().check();
    expect(check.curlCffi).toBe(CURL_CFFI_VERSION);
    expect(check.impersonate).toBe(IMPERSONATE);
    expect(captured.length).toBe(before);
  });

  it("sends each profile byte for byte, with the visit's cookie in Chrome's slot", async () => {
    captured.length = 0;
    const body = '{"mobile":"0812345678"}';
    const steps: BrowserStep[] = [
      {
        method: "GET",
        url: `${origin}/page`,
        headers: [
          ["accept", "*/*"],
          ["cookie", null]
        ]
      },
      {
        method: "POST",
        url: `${origin}/redeem`,
        headers: fetchJsonPostHeaders(`${origin}/page`, body),
        body
      }
    ];

    const responses = await transport().run(steps);

    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect((await responses[1].json()).status.code).toBe("SUCCESS");
    // No cookie yet on the first request, so its slot is dropped.
    expect(captured[0].head.toLowerCase()).not.toContain("cookie:");
    const sent = captured[1].head
      .split("\r\n")
      .slice(1)
      .map((line) => {
        const colon = line.indexOf(":");
        return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
      });
    // Chrome sends `priority` only over HTTP/2+, and curl-impersonate mirrors
    // that on this HTTP/1.1 server; the live HTTPS test covers it.
    const expected = fetchJsonPostHeaders(`${origin}/page`, body)
      .filter(([name]) => name !== "priority")
      .map(([name, value]) => [name, value ?? "visit=abc"]);
    // host, and curl's h2c upgrade offer, exist only because this test server
    // is plain HTTP/1.1; over HTTPS, ALPN negotiates HTTP/2 like Chrome does.
    const transportOnly = new Set(["host", "upgrade", "http2-settings", "connection"]);
    expect(sent.filter(([name]) => !transportOnly.has(name))).toEqual(expected);
    expect(captured[1].body).toBe(body);
  });

  it("ends the visit at a challenged step so later steps are never sent", async () => {
    captured.length = 0;
    const steps: BrowserStep[] = [
      { method: "GET", url: `${origin}/challenged`, headers: [], haltOnHeader: "cf-mitigated" },
      { method: "POST", url: `${origin}/redeem`, headers: [], body: "{}" }
    ];

    const responses = await transport().run(steps);

    expect(responses).toHaveLength(1);
    expect(captured).toHaveLength(1);
  });

  it("classifies a missing interpreter as unavailable, not as a sent request", async () => {
    const missing = new CurlCffiTransport({ python: "twa-no-such-python", timeoutMs: 5_000 });
    expect(missing.run([])).rejects.toBeInstanceOf(TransportUnavailableError);
  });
});
