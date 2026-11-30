# tw-angpao

ระบบรับเงินจาก Truewallet (ซองอั่งเปา) ด้วย [ElysiaJS](https://next.elysiajs.com/) 2

ต้องใช้ `elysia` 2.0.0-rc.0 ขึ้นไป (สำหรับ Elysia 1.x ให้ใช้ `@pichxyaponn/tw-angpao` 2.x)

## ติดตั้ง:

แพ็กเกจนี้เป็น fork ของ [pichxyaponn/tw-angpao](https://github.com/pichxyaponn/tw-angpao) และแจกจ่ายเป็นไฟล์ tarball ใน [GitHub Releases](https://github.com/srkdragon/tw-angpao/releases) แทน npm

```bash
bun add https://github.com/srkdragon/tw-angpao/releases/download/v4.0.0/srkdragon-tw-angpao-4.0.0.tgz
```

### ต้องมี Python และ curl_cffi

ทุก request ไปยัง TrueMoney ส่งผ่าน [curl_cffi](https://github.com/lexiforest/curl_cffi) ที่ตรึง target `chrome146` ไว้ จึงได้ TLS (JA3/JA4) และ HTTP/2 fingerprint เดียวกับ Chrome 146 แบบ byte ต่อ byte ส่วน header ใช้ชุด navigation/XHR ของ Chrome รุ่นเดียวกันและเรียงลำดับเหมือนกัน ลำดับ request ก็เลียนแบบหน้า gift ของจริง คือเปิดหน้า `/campaign/?v=` เรียก `configuration` และ `verify` แล้วจึง `redeem`

ติดตั้ง Python 3.10 ขึ้นไป แล้วติดตั้ง curl_cffi รุ่นที่ตรึงไว้ (แพ็กเกจจะไม่ยอมทำงานกับรุ่นอื่น เพราะ fingerprint อาจเปลี่ยน):

```bash
python -m venv .venv
.venv/bin/pip install curl_cffi==0.17.0   # Windows: .venv\Scripts\pip
```

แล้วตั้ง `TWA_PYTHON` ให้ชี้ไปที่ Python ตัวนั้น (ค่าเริ่มต้นคือ `python3` หรือ `python` บน Windows) หรือส่ง `TWAngpao("TWA", { python })` ก็ได้ ใช้ `checkBrowserTransport()` ตรวจตอนเริ่มระบบได้โดยไม่ส่ง request ใดๆ ออกไป

## ตัวอย่างการใช้งาน:

#### example/index.ts

```typescript
import { Elysia, t } from "elysia";
import { TWAngpao } from "@srkdragon/tw-angpao";

// Reusable validation models — a single source of truth for both
// runtime validation and TypeScript types.
const models = new Elysia().model({
  "redeem.body": t.Object({
    phoneNumber: t.String({
      minLength: 1,
      description: "Thai mobile number (e.g. 0812345678 or +66812345678)"
    }),
    voucherCode: t.String({
      minLength: 1,
      description: "TrueMoney voucher hash or full gift link"
    })
  }),
  "redeem.error": t.Object({
    status: t.Object({
      code: t.String(),
      message: t.String(),
      error: t.Optional(t.Any())
    }),
    data: t.Optional(t.Any())
  })
});

const app = new Elysia()
  .use(models)
  .use(TWAngpao("TWA"))
  .post(
    "/redeem",
    {
      body: "redeem.body",
      response: {
        400: "redeem.error",
        500: "redeem.error"
      }
    },
    async ({ body, TWA, status }) => {
      const response = await TWA.redeem(body.phoneNumber, body.voucherCode);

      if (response.status.code !== "SUCCESS") {
        const code = response.status.code;
        // Server-side failures -> 5xx, invalid input / voucher problems -> 4xx
        const httpStatus =
          code.startsWith("HTTP_ERROR_") ||
          code.startsWith("NETWORK_ERROR") ||
          code === "INVALID_JSON_RESPONSE"
            ? 500
            : 400;
        return status(httpStatus, response);
      }

      // Success (200) — already shaped as { status: { code, message, data } }
      return response;
    }
  )
  .listen(3000);
```

#### POST

```
host:port/redeem
```

#### Body

```json
{
  "phoneNumber": "0881234567",
  "voucherCode": "c0d3v0ch3r1_c0d3v0ch3r2_c0d3v0ch3r3"
}
```

#### Response

```json
{
  "status": {
    "code": "SUCCESS",
    "message": "Voucher redeemed successfully!",
    "data": {
      "voucher": {
        "voucher_id": "...",
        "amount_baht": "10.00",
        "redeemed_amount_baht": "10.00",
        "member": 1,
        "status": "active",
        "link": "...",
        "detail": "Your pocket money",
        "expire_date": 1728661892014,
        "type": "R",
        "redeemed": 1,
        "available": 0
      },
      "owner_profile": {
        "full_name": "... ***"
      },
      "redeemer_profile": {
        "mobile_number": "..."
      },
      "my_ticket": {
        "mobile": "...",
        "update_date": 1728402860358,
        "amount_baht": "10.00",
        "full_name": "...",
        "profile_pic": null
      },
      "tickets": [
        {
          "mobile": "...-xxx-...",
          "update_date": 1728402860358,
          "amount_baht": "10.00",
          "full_name": "... ***",
          "profile_pic": "..."
        }
      ]
    }
  }
}
```

#### Status codes จาก TrueMoney (ส่งต่อจาก API ปลายทาง)

| code                   | message                            |
| ---------------------- | ---------------------------------- |
| VOUCHER_OUT_OF_STOCK   | Voucher ticket is out of stock.    |
| TARGET_USER_REDEEMED   | Redeemed                           |
| VOUCHER_NOT_FOUND      | Voucher doesn't exist.             |
| CANNOT_GET_OWN_VOUCHER | Cannot claim your own voucher.     |
| VOUCHER_EXPIRED        | The gift voucher link has expired. |
| SUCCESS                | Voucher redeemed successfully!     |

#### Status codes จากตัว library เอง

| code                  | สาเหตุ                                          |
| --------------------- | ----------------------------------------------- |
| INVALID_PHONE_NUMBER  | เบอร์โทรไม่ใช่รูปแบบเบอร์มือถือไทยที่ถูกต้อง     |
| INVALID_VOUCHER_CODE  | voucher code/link ว่างหรือแกะ code ไม่ได้        |
| HTTP_ERROR_UNKNOWN    | API ปลายทางตอบกลับไม่สำเร็จ (response ไม่ ok)    |
| INVALID_JSON_RESPONSE | API ตอบกลับมาไม่ใช่ JSON ที่ถูกต้อง              |
| NETWORK_ERROR         | error ที่ไม่คาดคิด/เชื่อมต่อปลายทางไม่ได้ (อาจส่ง request ไปแล้ว) |
| TRANSPORT_UNAVAILABLE | เริ่ม Python/curl_cffi ไม่ได้ ยังไม่มี request ใดถูกส่งออกไป |
| BOT_CHALLENGED        | Cloudflare ส่ง challenge กลับมาแทนคำตอบจริง หยุดก่อน redeem ซองจึงยังไม่ถูกใช้ |

## Config

### name

ตั้งชื่อให้ Decorate method ได้:

เช่น `TWAngpao("TWA")` จะ Decorate Context ด้วย `Context.TWA` และ TypeScript จะรู้จักชื่อนี้ใน handler โดยตรง (ค่าเริ่มต้นคือ `TWA`)

### options

`TWAngpao("TWA", { python, timeoutMs, transport })`

- `python`: path ของ Python ที่ติดตั้ง curl_cffi แล้ว (แทน `TWA_PYTHON`)
- `timeoutMs`: เวลาสูงสุดของการเยี่ยมชมหนึ่งครั้ง รวมเวลาเริ่ม Python (ค่าเริ่มต้น 20000)
- `transport`: แทนที่ตัวส่ง request ทั้งหมด ใช้สำหรับเทสต์

## Support

มีคำแนะนำหรืออยากช่วยพัฒนา ให้ส่ง Pull Request ได้เลย

### Issues

มีปัญหาหรือฟีเจอร์ที่อยากให้เพิ่ม ส่งได้ที่ [หน้า Pull Requests](https://github.com/srkdragon/tw-angpao/pulls)
