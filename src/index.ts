// src/index.ts

import { Elysia, type UnwrapSchema } from "elysia";
import type { shape, ApiResponse, RedeemVoucher } from "./type";
import { ApiError, JsonParseError, NetworkError, ValidationError } from "./error.class";
import {
  getValidVoucherCode,
  isValidThaiPhoneNumber,
  makeApiRequest,
  parseApiResponse
} from "./utils";

// --- Main redeemVoucher Function ---
async function redeemVoucher({
  phoneNumber,
  voucherCode
}: Readonly<RedeemVoucher>): Promise<ApiResponse> {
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

  const url = `https://gift.truemoney.com/campaign/vouchers/${validVoucherCode}/redeem`;
  const body = {
    mobile: cleanedPhoneNumber,
    voucher_hash: validVoucherCode
  } satisfies UnwrapSchema<typeof shape>;

  try {
    const response = await makeApiRequest(url, body);
    return await parseApiResponse(response);
  } catch (error) {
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
export const TWAngpao = <const Name extends string = "TWA">(name: Name = "TWA" as Name) => {
  return new Elysia({ name: "tw-angpao", seed: name }).decorate(name, {
    async redeem(phoneNumber: string, voucherCode: string) {
      return redeemVoucher({
        phoneNumber,
        voucherCode
      });
    }
  });
};

export default TWAngpao;
