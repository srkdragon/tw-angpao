// src/browser.ts
//
// Browser-accurate identity for every request to TrueMoney. Requests leave
// through curl_cffi pinned to one Chrome target, so the TLS ClientHello
// (JA3/JA4) and HTTP/2 fingerprint are Chrome's own; the header profiles below
// are the ones that same Chrome build sends, in its order, so the headers never
// contradict the fingerprint. The redeem itself is replayed as the gift page
// performs it: a navigation to the campaign page, the page's own fetch() calls
// on load, then its redeem fetch().

import { spawn } from "node:child_process";
import type { UnwrapSchema } from "elysia";
import type { shape } from "./type";
import bridgeSource from "../bridge/curl_cffi_bridge.py" with { type: "text" };

/** curl_cffi release whose `chrome146` target this module's profiles match. */
export const CURL_CFFI_VERSION = "0.17.0";
/** The one impersonation target every request uses. */
export const IMPERSONATE = "chrome146";

export const GIFT_ORIGIN = "https://gift.truemoney.com";

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";
const SEC_CH_UA = '"Chromium";v="146", "Not-A.Brand";v="24", "Google Chrome";v="146"';
const SEC_CH_UA_PLATFORM = '"macOS"';
const ACCEPT_ENCODING = "gzip, deflate, br, zstd";
const ACCEPT_LANGUAGE = "en-US,en;q=0.9";

/**
 * An ordered header list. A `null` value marks the `cookie` slot: the bridge
 * fills it with the visit's cookies, or drops it while there are none.
 */
export type HeaderProfile = ReadonlyArray<readonly [name: string, value: string | null]>;

/** Chrome 146 top-level navigation (address bar or opened link). */
export function navigationHeaders(): HeaderProfile {
  return [
    ["sec-ch-ua", SEC_CH_UA],
    ["sec-ch-ua-mobile", "?0"],
    ["sec-ch-ua-platform", SEC_CH_UA_PLATFORM],
    ["upgrade-insecure-requests", "1"],
    ["user-agent", USER_AGENT],
    [
      "accept",
      "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7"
    ],
    ["sec-fetch-site", "none"],
    ["sec-fetch-mode", "navigate"],
    ["sec-fetch-user", "?1"],
    ["sec-fetch-dest", "document"],
    ["accept-encoding", ACCEPT_ENCODING],
    ["accept-language", ACCEPT_LANGUAGE],
    ["cookie", null],
    ["priority", "u=0, i"]
  ];
}

/** Chrome 146 same-origin `fetch()` GET with no custom headers. */
export function fetchGetHeaders(referer: string): HeaderProfile {
  return [
    ["sec-ch-ua-platform", SEC_CH_UA_PLATFORM],
    ["user-agent", USER_AGENT],
    ["sec-ch-ua", SEC_CH_UA],
    ["sec-ch-ua-mobile", "?0"],
    ["accept", "*/*"],
    ["sec-fetch-site", "same-origin"],
    ["sec-fetch-mode", "cors"],
    ["sec-fetch-dest", "empty"],
    ["referer", referer],
    ["accept-encoding", ACCEPT_ENCODING],
    ["accept-language", ACCEPT_LANGUAGE],
    ["cookie", null],
    ["priority", "u=1, i"]
  ];
}

/**
 * Chrome 146 same-origin `fetch()` POST carrying the gift page's own headers
 * (`Accept: application/json`, `Content-Type: application/json`).
 */
export function fetchJsonPostHeaders(referer: string, body: string): HeaderProfile {
  return [
    ["content-length", String(new TextEncoder().encode(body).byteLength)],
    ["sec-ch-ua-platform", SEC_CH_UA_PLATFORM],
    ["user-agent", USER_AGENT],
    ["sec-ch-ua", SEC_CH_UA],
    ["content-type", "application/json"],
    ["sec-ch-ua-mobile", "?0"],
    ["accept", "application/json"],
    ["origin", GIFT_ORIGIN],
    ["sec-fetch-site", "same-origin"],
    ["sec-fetch-mode", "cors"],
    ["sec-fetch-dest", "empty"],
    ["referer", referer],
    ["accept-encoding", ACCEPT_ENCODING],
    ["accept-language", ACCEPT_LANGUAGE],
    ["cookie", null],
    ["priority", "u=1, i"]
  ];
}

export interface BrowserStep {
  method: "GET" | "POST";
  url: string;
  headers: HeaderProfile;
  body?: string;
  /** End the visit after this step when its response carries this header. */
  haltOnHeader?: string;
}

/** Cloudflare marks a challenge it served in place of the origin's response. */
export const CHALLENGE_HEADER = "cf-mitigated";

/**
 * The requests a Chrome visit to a gift link makes, ending with its redeem.
 * The page sends only the mobile digits; the voucher travels in the path.
 */
export function redeemVisit(voucherCode: string, mobile: string): BrowserStep[] {
  const voucher = encodeURIComponent(voucherCode);
  const page = `${GIFT_ORIGIN}/campaign/?v=${voucher}`;
  const body = JSON.stringify({
    mobile: mobile.replace(/[^0-9]/g, "")
  } satisfies UnwrapSchema<typeof shape>);
  const steps: BrowserStep[] = [
    { method: "GET", url: page, headers: navigationHeaders() },
    {
      method: "GET",
      url: `${GIFT_ORIGIN}/campaign/vouchers/configuration`,
      headers: fetchGetHeaders(page)
    },
    {
      method: "GET",
      url: `${GIFT_ORIGIN}/campaign/vouchers/${voucher}/verify?mobile=`,
      headers: fetchGetHeaders(page)
    },
    {
      method: "POST",
      url: `${GIFT_ORIGIN}/campaign/vouchers/${voucher}/redeem`,
      headers: fetchJsonPostHeaders(page, body),
      body
    }
  ];
  return steps.map((step) => ({ ...step, haltOnHeader: CHALLENGE_HEADER }));
}

/** Runs browser steps in one session and resolves one Response per step. */
export interface BrowserTransport {
  run(steps: BrowserStep[]): Promise<Response[]>;
}

/** Nothing was sent: the bridge could not start (Python, curl_cffi, target). */
export class TransportUnavailableError extends Error {
  readonly code = "TRANSPORT_UNAVAILABLE";
  constructor(message: string) {
    super(message);
    this.name = "TransportUnavailableError";
  }
}

/** Requests may have been sent before this failure. */
export class TransportRequestError extends Error {
  readonly code = "NETWORK_ERROR";
  constructor(
    message: string,
    readonly step?: number
  ) {
    super(message);
    this.name = "TransportRequestError";
  }
}

export interface CurlCffiTransportOptions {
  /**
   * Python 3.10+ with `curl_cffi==${CURL_CFFI_VERSION}` installed. Defaults
   * to the `TWA_PYTHON` environment variable, then `python3` (`python` on
   * Windows).
   */
  python?: string;
  /** Budget for a whole visit, including Python startup. */
  timeoutMs?: number;
}

type BridgeResult =
  | {
      ok: true;
      responses?: Array<{
        status: number;
        reason: string;
        headers: Array<[string, string]>;
        body: string;
      }>;
      check?: BrowserTransportCheck;
    }
  | { ok: false; stage: "setup" | "request"; step: number | null; error: string };

export interface BrowserTransportCheck {
  python: string;
  curlCffi: string;
  impersonate: string;
}

// Statuses a Response body may not carry.
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

function defaultPython(): string {
  return process.env.TWA_PYTHON || (process.platform === "win32" ? "python" : "python3");
}

/** Spawns the curl_cffi bridge once per visit, like a fresh browser tab. */
export class CurlCffiTransport implements BrowserTransport {
  readonly python: string;
  readonly timeoutMs: number;

  constructor(options: CurlCffiTransportOptions = {}) {
    this.python = options.python ?? defaultPython();
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  async run(steps: BrowserStep[]): Promise<Response[]> {
    const result = await this.exchange({
      timeoutSeconds: this.timeoutMs / 1000,
      steps: steps.map((step) => ({
        ...step,
        body: step.body ?? null,
        haltOnHeader: step.haltOnHeader ?? null
      }))
    });
    if (!result.ok) throw this.failure(result);
    return (result.responses ?? []).map(
      (response) =>
        new Response(
          NULL_BODY_STATUSES.has(response.status) ? null : Buffer.from(response.body, "base64"),
          { status: response.status, statusText: response.reason, headers: response.headers }
        )
    );
  }

  /** Confirms Python, the pinned curl_cffi, and the target without any request. */
  async check(): Promise<BrowserTransportCheck> {
    const result = await this.exchange({ check: true });
    if (!result.ok || !result.check) {
      throw new TransportUnavailableError(result.ok ? "bridge returned no check" : result.error);
    }
    return result.check;
  }

  private failure(result: Extract<BridgeResult, { ok: false }>): Error {
    return result.stage === "setup"
      ? new TransportUnavailableError(result.error)
      : new TransportRequestError(result.error, result.step ?? undefined);
  }

  private exchange(job: Record<string, unknown>): Promise<BridgeResult> {
    const payload = JSON.stringify({
      curlCffiVersion: CURL_CFFI_VERSION,
      impersonate: IMPERSONATE,
      ...job
    });
    return new Promise((resolve, reject) => {
      let started = false;
      let settled = false;
      const settle = (action: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        action();
      };
      // -I: isolated mode, so no environment variable or user site can
      // change what the bridge imports.
      const child = spawn(this.python, ["-I", "-c", bridgeSource], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true
      });
      const timer = setTimeout(() => {
        child.kill();
        settle(() => reject(new TransportRequestError("browser visit timed out")));
      }, this.timeoutMs + 5_000);
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
      child.on("spawn", () => {
        started = true;
      });
      child.on("error", (error) =>
        settle(() =>
          reject(
            started
              ? new TransportRequestError(error.message)
              : new TransportUnavailableError(`cannot start ${this.python}: ${error.message}`)
          )
        )
      );
      child.on("close", (code) =>
        settle(() => {
          const text = Buffer.concat(stdout).toString("utf8");
          try {
            resolve(JSON.parse(text) as BridgeResult);
          } catch {
            const detail = Buffer.concat(stderr).toString("utf8").trim().slice(-500);
            reject(
              new TransportRequestError(
                `bridge exited with code ${code} without a result${detail ? `: ${detail}` : ""}`
              )
            );
          }
        })
      );
      child.stdin.on("error", () => {
        // The close handler reports the outcome; a closed pipe is not a second error.
      });
      child.stdin.end(payload);
    });
  }
}
