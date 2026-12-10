import { afterEach, describe, expect, it, vi } from "vitest";
import { getMe } from "@workspace/api-client-react";

const tokens = vi.hoisted(() => ({ id: null as string | null, appCheck: null as string | null }));
vi.mock("./firebase", () => ({
  idToken: async () => tokens.id,
  appCheckToken: async () => tokens.appCheck,
}));

const { apiReason, configureApi } = await import("./api");

function mockFetch(status: number, body: unknown) {
  const fetchMock = vi.fn(
    async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
const sentHeaders = (fetchMock: ReturnType<typeof mockFetch>) =>
  (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Headers;

afterEach(() => {
  vi.unstubAllGlobals();
  tokens.id = null;
  tokens.appCheck = null;
});

describe("configureApi (#131)", () => {
  it("sends the Firebase ID token and the App Check token with generated calls", async () => {
    configureApi();
    tokens.id = "id-token";
    tokens.appCheck = "app-check-token";
    const fetchMock = mockFetch(200, {
      id: "u1",
      phoneE164: "+21620000001",
      lang: null,
      roles: [],
      createdAt: "2026-12-09T00:00:00Z",
    });
    await getMe();
    const headers = sentHeaders(fetchMock);
    expect(headers.get("authorization")).toBe("Bearer id-token");
    expect(headers.get("x-firebase-appcheck")).toBe("app-check-token");
  });

  it("sends neither header when signed out and App Check is off (local)", async () => {
    configureApi();
    const fetchMock = mockFetch(401, { error: "Sign in required.", code: "unauthenticated" });
    await expect(getMe()).rejects.toThrow();
    const headers = sentHeaders(fetchMock);
    expect(headers.has("authorization")).toBe(false);
    expect(headers.has("x-firebase-appcheck")).toBe(false);
  });
});

describe("apiReason", () => {
  it("prefers details.reason, falls back to code, ignores non-API errors", async () => {
    configureApi();
    mockFetch(403, { error: "x", code: "forbidden", details: { reason: "phone_country_not_supported" } });
    expect(apiReason(await getMe().catch((e: unknown) => e))).toBe("phone_country_not_supported");
    mockFetch(401, { error: "x", code: "unauthenticated" });
    expect(apiReason(await getMe().catch((e: unknown) => e))).toBe("unauthenticated");
    expect(apiReason(new Error("network"))).toBeNull();
  });
});
