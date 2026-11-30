"""Browser-identity HTTP bridge for tw-angpao.

Runs as `python -I -c <this file>`: reads one JSON job from stdin, writes one
JSON result to stdout. Every request goes through one curl_cffi Session pinned
to a single impersonation target, so the TLS ClientHello (JA3/JA4) and HTTP/2
SETTINGS, window update, and pseudo-header order are Chrome's own. The caller
owns the header profile: `default_headers=False` makes curl send exactly the
ordered list it is given, and the bridge keeps curl's cookie jar empty so it
can place the `cookie` header where Chrome puts it (the slot whose value is
null) instead of curl prepending its own.

Job:    {"curlCffiVersion", "impersonate", "timeoutSeconds",
         "steps": [{"method", "url", "headers": [[name, value | null]], "body",
                    "haltOnHeader"}]}
        or {"curlCffiVersion", "impersonate", "check": true}
Result: {"ok": true, "responses": [{"status", "reason", "url", "headers", "body"}]}
        {"ok": true, "check": {"python", "curlCffi", "impersonate"}}
        {"ok": false, "stage": "setup" | "request", "step", "error"}
A "setup" failure means no request left this process. A step whose response
carries its `haltOnHeader` ends the visit there, as a browser shown a challenge
page goes no further, so later steps are never sent.
"""

import base64
import json
import sys
import time


def emit(payload):
    sys.stdout.buffer.write(json.dumps(payload).encode("utf-8"))
    sys.stdout.buffer.flush()


def fail(stage, error, step=None):
    emit({"ok": False, "stage": stage, "step": step, "error": error})


def cookie_header(jar):
    return "; ".join(f"{name}={value}" for name, value in jar.items())


def main():
    try:
        job = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    except Exception as error:  # noqa: BLE001 - report any malformed job
        return fail("setup", f"invalid job: {error}")

    try:
        import curl_cffi
        from curl_cffi import requests
        from curl_cffi.requests.impersonate import BrowserType
    except Exception as error:  # noqa: BLE001 - missing or broken install
        return fail("setup", f"curl_cffi is not importable: {error}")

    expected_version = job.get("curlCffiVersion")
    if curl_cffi.__version__ != expected_version:
        return fail(
            "setup",
            f"curl_cffi {curl_cffi.__version__} is installed; {expected_version} is required",
        )
    target = job.get("impersonate")
    if target not in {browser.value for browser in BrowserType}:
        return fail("setup", f"curl_cffi {curl_cffi.__version__} has no {target} target")

    if job.get("check"):
        return emit({
            "ok": True,
            "check": {
                "python": sys.version.split()[0],
                "curlCffi": curl_cffi.__version__,
                "impersonate": target,
            },
        })

    deadline = time.monotonic() + float(job["timeoutSeconds"])
    jar = {}
    responses = []
    with requests.Session(impersonate=target) as session:
        for index, step in enumerate(job["steps"]):
            headers = []
            for name, value in step["headers"]:
                if value is None:
                    if jar:
                        headers.append((name, cookie_header(jar)))
                else:
                    headers.append((name, value))
            body = step.get("body")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return fail("request", "deadline exceeded", index)
            session.cookies.clear()
            try:
                response = session.request(
                    step["method"],
                    step["url"],
                    headers=headers,
                    data=body.encode("utf-8") if body is not None else None,
                    default_headers=False,
                    allow_redirects=False,
                    timeout=remaining,
                )
            except Exception as error:  # noqa: BLE001 - any transport failure
                return fail("request", str(error), index)
            for name, value in response.cookies.items():
                jar[name] = value
            session.cookies.clear()
            responses.append({
                "status": response.status_code,
                "reason": response.reason or "",
                "url": str(response.url),
                "headers": [[name, value] for name, value in response.headers.multi_items()],
                "body": base64.b64encode(response.content).decode("ascii"),
            })
            halt = step.get("haltOnHeader")
            if halt and halt in response.headers:
                break
    emit({"ok": True, "responses": responses})


main()
