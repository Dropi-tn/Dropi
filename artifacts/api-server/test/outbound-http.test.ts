import { EventEmitter } from "node:events";
import type https from "node:https";
import { describe, expect, it } from "vitest";
import {
  isPublicAddress,
  resolvePublicAddress,
  safeDeliver,
  UnsafeDestinationError,
  validateOutboundUrl,
} from "../src/lib/outbound-http";

describe("isPublicAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "198.18.0.1",
    "192.0.2.10",
    "::1",
    "::",
    "fe80::1",
    "fc00::1",
    "fd12:3456::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:7f00:1",
    "64:ff9b::10.0.0.1",
  ])("blocks %s", (ip) => expect(isPublicAddress(ip)).toBe(false));

  it.each(["8.8.8.8", "142.250.32.161", "197.244.215.16", "2001:4860:4860::8888", "::ffff:8.8.8.8"])("allows %s", (ip) =>
    expect(isPublicAddress(ip)).toBe(true),
  );
});

describe("validateOutboundUrl", () => {
  it.each([
    ["http://shop.example/hook", /https/],
    ["https://user:pw@shop.example/hook", /Credentials/],
    ["https://shop.example:8080/hook", /port 443/],
    ["https://localhost/hook", /Internal host/],
    ["https://metadata.google.internal/computeMetadata/v1/", /Internal host/],
    ["https://metadata/computeMetadata/v1/", /Internal host/],
    ["https://printer.local/", /Internal host/],
    ["https://127.0.0.1/hook", /Non-public/],
    ["https://169.254.169.254/latest/meta-data/", /Non-public/],
    ["https://[::1]/hook", /Non-public/],
    ["https://[::ffff:127.0.0.1]/hook", /Non-public/],
    ["not a url", /Invalid URL/],
  ])("rejects %s", (url, message) => {
    expect(() => validateOutboundUrl(url)).toThrow(message);
  });

  it("accepts a normal https URL", () => {
    expect(validateOutboundUrl("https://shop.example/hooks/dropi?x=1").hostname).toBe("shop.example");
  });
});

describe("resolvePublicAddress (DNS checks)", () => {
  const url = new URL("https://shop.example/hook");

  it("rejects a name that resolves to a private address", async () => {
    await expect(resolvePublicAddress(url, async () => [{ address: "10.0.0.5", family: 4 }])).rejects.toThrow(
      UnsafeDestinationError,
    );
  });

  it("rejects a mixed public/private answer set (rebinding signal)", async () => {
    await expect(
      resolvePublicAddress(url, async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "169.254.169.254", family: 4 },
      ]),
    ).rejects.toThrow(/non-public/);
  });

  it("rejects names that don't resolve", async () => {
    await expect(
      resolvePublicAddress(url, async () => {
        throw new Error("ENOTFOUND");
      }),
    ).rejects.toThrow(/does not resolve/);
  });

  it("returns the validated public address", async () => {
    await expect(resolvePublicAddress(url, async () => [{ address: "93.184.216.34", family: 4 }])).resolves.toEqual({
      address: "93.184.216.34",
      family: 4,
    });
  });
});

/** Fake https.request that records options and answers with a canned response. */
function fakeRequest(status: number, body = "", record: { options?: https.RequestOptions } = {}) {
  return ((
    options: https.RequestOptions,
    onResponse: (res: EventEmitter & { statusCode: number; destroy: () => void }) => void,
  ) => {
    record.options = options;
    const req = new EventEmitter() as EventEmitter & { write: () => void; end: () => void; destroy: (e?: Error) => void };
    req.write = () => {};
    req.destroy = (e) => e && req.emit("error", e);
    req.end = () => {
      const res = Object.assign(new EventEmitter(), { statusCode: status, destroy: () => {} });
      onResponse(res);
      if (status < 300 || status >= 400) {
        if (body) res.emit("data", Buffer.from(body));
        res.emit("end");
      }
    };
    return req;
  }) as unknown as typeof https.request;
}

describe("safeDeliver", () => {
  const publicResolver = async () => [{ address: "93.184.216.34", family: 4 }];

  it("pins the connection to the validated address (DNS rebinding cannot redirect it)", async () => {
    const record: { options?: https.RequestOptions } = {};
    let lookups = 0;
    // A rebinding resolver: public on the first answer, metadata on any later lookup.
    const rebinding = async () =>
      lookups++ === 0 ? [{ address: "93.184.216.34", family: 4 }] : [{ address: "169.254.169.254", family: 4 }];
    const result = await safeDeliver("https://shop.example/hook", {
      resolve: rebinding,
      body: "{}",
      request: fakeRequest(200, "ok", record),
    });
    expect(result).toEqual({ status: 200, body: "ok" });
    expect(lookups).toBe(1);
    const pinned = await new Promise<string>((resolve) =>
      (record.options!.lookup as (h: string, o: object, cb: (e: null, a: string) => void) => void)("shop.example", {}, (_e, a) =>
        resolve(a),
      ),
    );
    expect(pinned).toBe("93.184.216.34");
    expect(record.options!.hostname).toBe("shop.example"); // TLS still verifies the real host name
  });

  it("does not follow redirects", async () => {
    await expect(
      safeDeliver("https://shop.example/hook", { resolve: publicResolver, request: fakeRequest(302) }),
    ).rejects.toThrow(/Redirects/);
  });

  it("caps the response size", async () => {
    await expect(
      safeDeliver("https://shop.example/hook", {
        resolve: publicResolver,
        maxResponseBytes: 10,
        request: fakeRequest(200, "x".repeat(50)),
      }),
    ).rejects.toThrow(/too large/);
  });

  it("never connects to a blocked destination", async () => {
    const record: { options?: https.RequestOptions } = {};
    await expect(
      safeDeliver("https://shop.example/hook", {
        resolve: async () => [{ address: "127.0.0.1", family: 4 }],
        request: fakeRequest(200, "", record),
      }),
    ).rejects.toThrow(UnsafeDestinationError);
    expect(record.options).toBeUndefined();
  });
});
