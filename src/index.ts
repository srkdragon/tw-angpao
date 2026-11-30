// src/index.ts

import { Elysia } from "elysia";
import type { ApiResponse, RedeemVoucher } from "./type";
import { ApiError, JsonParseError, NetworkError, ValidationError } from "./error.class";
import {
  CHALLENGE_HEADER,
  CurlCffiTransport,
  TransportRequestError,
  TransportUnavailableError,
  redeemVisit,
  type BrowserTransport,
  type CurlCffiTransportOptions
} from "./browser";
import {
  getValidVoucherCode,
  isValidThaiPhoneNumber,
  localMobileNumber,
  parseApiResponse
} from "./utils";

export {
  CHALLENGE_HEADER,
  CURL_CFFI_VERSION,
  CurlCffiTransport,
  IMPERSONATE,
  TransportRequestError,
  TransportUnavailableError,
  redeemVisit,
  type BrowserStep,
  type BrowserTransport,
  type BrowserTransportCheck,
  type CurlCffiTransportOptions,
  type HeaderProfile
} from "./browser";
export type { ApiResponse, ApiResponseError, ApiResponseSuccess } from "./type";

export interface TWAngpaoOptions extends CurlCffiTransportOptions {
  /** Replaces the curl_cffi browser transport (tests, custom bridges). */
  transport?: BrowserTransport;
}

/** Starts the bridge once without sending any request; use it as a readiness check. */
export function checkBrowserTransport(options: CurlCffiTransportOptions = {}) {
  return new CurlCffiTransport(options).check();
}

// --- Main redeemVoucher Function ---
async function redeemVoucher(
  { phoneNumber, voucherCode }: Readonly<RedeemVoucher>,
  transport: BrowserTransport
): Promise<ApiResponse> {
  const cleanedPhoneNumber = phoneNumber?.trim() || "";
  const validVoucherCode = voucherCode ? getValidVoucherCode(voucherCode) : "";

  if (!isValidThaiPhoneNumber(cleanedPhoneNumber))
    return {
      status: {
        code: "INVALID_PHONE_NUMBER",
        message: "Invalid Thai Phone Number."
      },
      data: null
    };

  if (!validVoucherCode)
    return {
      status: {
        code: "INVALID_VOUCHER_CODE",
        message: "Invalid Voucher Code."
      },
      data: null
    };

  const steps = redeemVisit(validVoucherCode, localMobileNumber(cleanedPhoneNumber));

  try {
    const responses = await transport.run(steps);
    // A challenge served in place of the origin ends the visit before the
    // redeem leaves, so the voucher is untouched.
    if (responses.some((response) => response.headers.has(CHALLENGE_HEADER)))
      return {
        status: {
          code: "BOT_CHALLENGED",
          message: "TrueMoney served a bot challenge; the voucher was not redeemed."
        },
        data: null
      };
    if (responses.length !== steps.length)
      throw new TransportRequestError("browser visit ended early", responses.length);
    return await parseApiResponse(responses[responses.length - 1]);
  } catch (error) {
    if (error instanceof TransportUnavailableError)
      return { status: { code: error.code, message: error.message }, data: null };

    if (error instanceof TransportRequestError)
      return {
        status: { code: error.code, message: error.message, error: { step: error.step } },
        data: null
      };

    if (error instanceof ValidationError || error instanceof ApiError)
      return {
        status: { code: error.code, message: error.message },
        data: null
      };

    if (error instanceof NetworkError || error instanceof JsonParseError)
      return {
        status: {
          code: error.code,
          message: error.message,
          error: error.cause
        },
        data: null
      };

    // Handle unexpected errors
    // should not happen, but for safety. The thrown error carries the message
    // and cause, so a library has no reason to also write to the caller's console.
    throw new NetworkError(
      "NETWORK_ERROR",
      error instanceof Error ? error.message : "Unexpected error"
    );
  }
}

// `const Name` keeps the decorator name literal, so `.use(TWAngpao("TWA"))`
// types `TWA` in every handler instead of an anonymous string index.
export const TWAngpao = <const Name extends string = "TWA">(
  name: Name = "TWA" as Name,
  options: TWAngpaoOptions = {}
) => {
  const { transport = new CurlCffiTransport(options) } = options;
  return new Elysia({ name: "tw-angpao", seed: name }).decorate(name, {
    async redeem(phoneNumber: string, voucherCode: string) {
      return redeemVoucher({ phoneNumber, voucherCode }, transport);
    }
  });
};

export default TWAngpao;
