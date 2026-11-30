// test/live-fingerprint.test.ts
//
// Opt-in (TWA_LIVE=1, plus TWA_PYTHON): sends a navigation and a fetch() POST
// through the real bridge to a public fingerprint echo, and checks what left
// the wire: Chrome 146's TLS (JA4) and HTTP/2 (Akamai) fingerprints, and HEADERS
// frames identical to this package's profiles. The navigation profile is also
// compared with curl_cffi's own built-in chrome146 defaults, so a profile can
// never drift from the target it claims to match.
import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  CurlCffiTransport,
  IMPERSONATE,
  fetchJsonPostHeaders,
  navigationHeaders,
  type HeaderProfile
} from "../src/browser";

const ECHO = "https://tls.peet.ws/api/all";
// Chrome 146 as curl_cffi 0.17.0 builds it, on a fresh (non-resumed) connection.
const CHROME_146_JA4 = "t13d1516h2_8daaf6152771_d8a2da3f94cd";
const CHROME_146_AKAMAI = "1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p";

type Echo = {
  http_version: string;
  tls: { ja4: string };
  http2: {
    akamai_fingerprint: string;
    sent_frames: Array<{ frame_type: string; headers?: string[] }>;
  };
};

const python = process.env.TWA_PYTHON;
const live = process.env.TWA_LIVE === "1" && Boolean(python);

function sentHeaders(echo: Echo): Array<[string, string]> {
  const frame = echo.http2.sent_frames.find((sent) => sent.frame_type === "HEADERS");
  return (frame?.headers ?? [])
    .filter((line) => !line.startsWith(":"))
    .map((line) => {
      const colon = line.indexOf(":", 1);
      return [line.slice(0, colon), line.slice(colon + 2)];
    });
}

// No cookies reach the echo, so the profile's cookie slot is dropped.
const withoutCookieSlot = (profile: HeaderProfile): Array<[string, string]> =>
  profile.flatMap(([name, value]) => (value === null ? [] : [[name, value] as [string, string]]));

describe.skipIf(!live)("live Chrome 146 fingerprint", () => {
  it("sends Chrome's TLS, HTTP/2 and header bytes for both profiles", async () => {
    const body = '{"mobile":"0812345678"}';
    const responses = await new CurlCffiTransport({ python, timeoutMs: 30_000 }).run([
      { method: "GET", url: ECHO, headers: navigationHeaders() },
      { method: "POST", url: ECHO, headers: fetchJsonPostHeaders(ECHO, body), body }
    ]);
    const [navigation, xhr] = (await Promise.all(
      responses.map((response) => response.json())
    )) as Echo[];

    expect(navigation.http_version).toBe("h2");
    expect(navigation.tls.ja4).toBe(CHROME_146_JA4);
    expect(navigation.http2.akamai_fingerprint).toBe(CHROME_146_AKAMAI);
    expect(xhr.http2.akamai_fingerprint).toBe(CHROME_146_AKAMAI);
    expect(sentHeaders(navigation)).toEqual(withoutCookieSlot(navigationHeaders()));
    expect(sentHeaders(xhr)).toEqual(withoutCookieSlot(fetchJsonPostHeaders(ECHO, body)));
  });

  it("keeps the navigation profile identical to curl_cffi's chrome146 defaults", () => {
    const script = [
      "import json",
      "from curl_cffi import requests",
      `echo = requests.get("${ECHO}", impersonate="${IMPERSONATE}", timeout=30).json()`,
      "print(json.dumps(echo))"
    ].join("\n");
    const result = spawnSync(python!, ["-I", "-c", script], { encoding: "utf8" });
    expect(result.status).toBe(0);
    const defaults = JSON.parse(result.stdout) as Echo;
    expect(withoutCookieSlot(navigationHeaders())).toEqual(sentHeaders(defaults));
  });
});
