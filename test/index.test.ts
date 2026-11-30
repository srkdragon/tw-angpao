// test/index.test.ts
import { Elysia, t } from "elysia";
import { TWAngpao } from "../src";
import {
  CHALLENGE_HEADER,
  TransportRequestError,
  TransportUnavailableError,
  type BrowserStep,
  type BrowserTransport
} from "../src/browser";
import { getValidVoucherCode, isValidThaiPhoneNumber } from "../src/utils";
import { describe, expect, it, beforeEach, afterEach, spyOn } from "bun:test";

// --- Fake browser transport ---
// Every request must leave through the browser transport; fetch is watched
// only to prove it is never called.
const fetchSpy = spyOn(globalThis, "fetch");

class FakeTransport implements BrowserTransport {
  calls: BrowserStep[][] = [];
  reply: (steps: BrowserStep[]) => Promise<Response[]> = async (steps) =>
    steps.map(() => new Response("{}", { status: 200 }));
  async run(steps: BrowserStep[]): Promise<Response[]> {
    this.calls.push(steps);
    return this.reply(steps);
  }
  /** The page loads fine and the redeem fetch answers with `redeem`. */
  redeemAnswers(redeem: () => Response) {
    this.reply = async (steps) =>
      steps.map((_, index) =>
        index === steps.length - 1 ? redeem() : new Response("{}", { status: 200 })
      );
  }
  fails(error: Error) {
    this.reply = async () => {
      throw error;
    };
  }
  get redeemStep(): BrowserStep {
    const steps = this.calls[0];
    return steps[steps.length - 1];
  }
}

const transport = new FakeTransport();

const successBody = {
  status: {
    code: "SUCCESS",
    message: "OK",
    data: { voucher: { amount_baht: "10.00" } }
  }
};

const post = (path: string, body = {}) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });

const createApp = () =>
  new Elysia().use(TWAngpao("TWA", { transport })).post(
    "/redeem",
    {
      body: t.Object({
        phoneNumber: t.String(),
        voucherCode: t.String()
      })
    },
    async ({ body, TWA, set }) => {
      try {
        const response = await TWA.redeem(body.phoneNumber, body.voucherCode);

        if (response.status.code === "SUCCESS") {
          set.status = 200;
        } else if (
          (response.status.code as string).startsWith("HTTP_ERROR_") ||
          (response.status.code as string).startsWith("NETWORK_ERROR") ||
          (response.status.code as string).length === 0 ||
          response.status.code === "INVALID_JSON_RESPONSE"
        ) {
          set.status = 500;
        } else {
          set.status = 400; // Bad Request
        }

        return response;
      } catch (error: any) {
        set.status = 500; // Handle custom errors
        return {
          status: {
            code: error.code ?? "INTERNAL_SERVER_ERROR",
            message: error.message ?? "An unexpected error occurred.",
            ...(error.cause && { error: error.cause })
          }
        };
      }
    }
  );

describe("TW Angpao Plugin", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    transport.calls = [];
    fetchSpy.mockClear();
    app = createApp();
  });

  afterEach(() => {
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("should return an error for an invalid phone number", async () => {
    const phoneNumber = "INVALID_PHONENUMBER"; // Invalid
    const voucherCode = "VALID_CODE";

    const response = await app.handle(post("/redeem", { phoneNumber, voucherCode }));
    const result = await response.json(); //parse as JSON

    expect(response.status).toBe(400);
    expect(result.status.code).toBe("INVALID_PHONE_NUMBER");
    expect(transport.calls).toHaveLength(0);
  });

  it("should return an error for an invalid voucher code", async () => {
    const phoneNumber = "0643456789";
    const voucherCode = ""; // Invalid

    const response = await app.handle(post("/redeem", { phoneNumber, voucherCode }));
    const result = await response.json(); //parse as JSON

    expect(response.status).toBe(400);
    expect(result.status.code).toBe("INVALID_VOUCHER_CODE");
    expect(transport.calls).toHaveLength(0);
  });

  it("should handle API errors", async () => {
    const mockApiError = {
      status: { code: "VOUCHER_EXPIRED", message: "Voucher has expired" }
    };
    transport.redeemAnswers(() => new Response(JSON.stringify(mockApiError), { status: 400 }));

    const phoneNumber = "0643456789";
    const voucherCode = "VALID_CODE";

    const response = await app.handle(post("/redeem", { phoneNumber, voucherCode }));
    const result = await response.json();

    expect(response.status).toBe(400);
    expect(result).toEqual(mockApiError);
    expect(transport.calls).toHaveLength(1);
  });

  it("should redeem successfully", async () => {
    transport.redeemAnswers(() => new Response(JSON.stringify(successBody), { status: 200 }));

    const response = await app.handle(
      post("/redeem", { phoneNumber: "0812345678", voucherCode: "ABCDEF" })
    );
    const result = await response.json();

    expect(response.status).toBe(200);
    expect(result.status.code).toBe("SUCCESS");
    expect(result.status.data.voucher.amount_baht).toBe("10.00");
    expect(transport.calls).toHaveLength(1);
  });

  it("should return HTTP_ERROR_UNKNOWN when the API responds non-OK without a JSON body", async () => {
    transport.redeemAnswers(() => new Response("Internal Server Error", { status: 500 }));

    const response = await app.handle(
      post("/redeem", { phoneNumber: "0812345678", voucherCode: "ABCDEF" })
    );
    const result = await response.json();

    expect(response.status).toBe(500);
    expect(result.status.code).toBe("HTTP_ERROR_UNKNOWN");
  });

  it("should return INVALID_JSON_RESPONSE when the API responds OK with invalid JSON", async () => {
    transport.redeemAnswers(() => new Response("this is not json{", { status: 200 }));

    const response = await app.handle(
      post("/redeem", { phoneNumber: "0812345678", voucherCode: "ABCDEF" })
    );
    const result = await response.json();

    expect(response.status).toBe(500);
    expect(result.status.code).toBe("INVALID_JSON_RESPONSE");
  });

  it("should surface a NETWORK_ERROR when the visit fails after it started", async () => {
    const errSpy = spyOn(console, "error").mockImplementation(() => {});
    transport.fails(new TransportRequestError("network down", 1));

    const response = await app.handle(
      post("/redeem", { phoneNumber: "0812345678", voucherCode: "ABCDEF" })
    );
    const result = await response.json();

    expect(response.status).toBe(500);
    expect(result.status.code).toBe("NETWORK_ERROR");
    errSpy.mockRestore();
  });

  it("should accept a +66 / separated phone number and call the API", async () => {
    transport.redeemAnswers(() => new Response(JSON.stringify(successBody), { status: 200 }));

    const response = await app.handle(
      post("/redeem", { phoneNumber: "+66 81-234-5678", voucherCode: "ABCDEF" })
    );

    expect(response.status).toBe(200);
    expect(transport.calls).toHaveLength(1);
  });

  it("should extract the voucher code from a full gift link", async () => {
    transport.redeemAnswers(() => new Response(JSON.stringify(successBody), { status: 200 }));

    const response = await app.handle(
      post("/redeem", {
        phoneNumber: "0812345678",
        voucherCode: "https://gift.truemoney.com/campaign/?v=ABC123XYZ"
      })
    );

    expect(response.status).toBe(200);
    expect(transport.redeemStep.url).toBe(
      "https://gift.truemoney.com/campaign/vouchers/ABC123XYZ/redeem"
    );
  });

  it("replays the gift page's own visit and sends only the mobile digits", async () => {
    transport.redeemAnswers(() => new Response(JSON.stringify(successBody), { status: 200 }));

    await app.handle(post("/redeem", { phoneNumber: "+66 81-234-5678", voucherCode: "ABC123" }));

    const [visit] = transport.calls;
    expect(visit.map((step) => `${step.method} ${step.url}`)).toEqual([
      "GET https://gift.truemoney.com/campaign/?v=ABC123",
      "GET https://gift.truemoney.com/campaign/vouchers/configuration",
      "GET https://gift.truemoney.com/campaign/vouchers/ABC123/verify?mobile=",
      "POST https://gift.truemoney.com/campaign/vouchers/ABC123/redeem"
    ]);
    expect(transport.redeemStep.body).toBe('{"mobile":"0812345678"}');
    expect(visit.every((step) => step.haltOnHeader === CHALLENGE_HEADER)).toBe(true);
  });

  it("reports BOT_CHALLENGED and never redeems when a step is challenged", async () => {
    transport.reply = async () => [
      new Response("<html>challenge</html>", {
        status: 403,
        headers: { [CHALLENGE_HEADER]: "challenge", "content-type": "text/html" }
      })
    ];

    const response = await app.handle(
      post("/redeem", { phoneNumber: "0812345678", voucherCode: "ABCDEF" })
    );
    const result = await response.json();

    expect(result.status.code).toBe("BOT_CHALLENGED");
  });

  it("reports TRANSPORT_UNAVAILABLE when the bridge cannot start", async () => {
    transport.fails(new TransportUnavailableError("cannot start python"));

    const response = await app.handle(
      post("/redeem", { phoneNumber: "0812345678", voucherCode: "ABCDEF" })
    );
    const result = await response.json();

    expect(result.status.code).toBe("TRANSPORT_UNAVAILABLE");
    expect(result.status.message).toContain("cannot start python");
  });

  it("decorates and types only the name it was given", async () => {
    const named = new Elysia().use(TWAngpao("wallet")).get("/probe", (context) => {
      // @ts-expect-error the default name is not decorated when another is given
      void context.TWA;
      return typeof context.wallet.redeem;
    });

    const response = await named.handle(new Request("http://localhost/probe"));
    expect(await response.text()).toBe("function");
  });
});

describe("getValidVoucherCode", () => {
  it("returns a plain alphanumeric code unchanged", () => {
    expect(getValidVoucherCode("ABC123")).toBe("ABC123");
  });

  it("extracts the code from a ?v= gift link", () => {
    expect(getValidVoucherCode("https://gift.truemoney.com/campaign/?v=XYZ789")).toBe("XYZ789");
  });

  it("returns an empty string for symbol-only input", () => {
    expect(getValidVoucherCode("!!!")).toBe("");
  });

  it("returns an empty string for empty input", () => {
    expect(getValidVoucherCode("")).toBe("");
  });
});

describe("isValidThaiPhoneNumber", () => {
  it.each(["0612345678", "0812345678", "0912345678"])("accepts valid mobile %s", (n) => {
    expect(isValidThaiPhoneNumber(n)).toBe(true);
  });

  it("normalizes the 66 country code", () => {
    expect(isValidThaiPhoneNumber("66812345678")).toBe(true);
    expect(isValidThaiPhoneNumber("+66812345678")).toBe(true);
  });

  it("ignores separators", () => {
    expect(isValidThaiPhoneNumber("081-234-5678")).toBe(true);
  });

  it.each(["0712345678", "0512345678", "12345", "INVALID", ""])("rejects %s", (n) => {
    expect(isValidThaiPhoneNumber(n)).toBe(false);
  });
});
