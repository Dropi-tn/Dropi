import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { errorHandler } from "../src/middlewares/errors";
import { RECENT_SIGN_IN_SECONDS, requireRecentSignIn } from "../src/middlewares/auth";

// requireRecentSignIn (#417): the token's auth_time must be at most 5 minutes old.
const NOW = 1_800_000_000_000;

function appWith(authTime: number | undefined) {
  const app = express();
  app.use((req, _res, next) => {
    if (authTime !== undefined) (req as unknown as { auth: unknown }).auth = { token: { auth_time: authTime } };
    next();
  });
  app.post(
    "/x",
    requireRecentSignIn(RECENT_SIGN_IN_SECONDS, () => NOW),
    (_req, res) => {
      res.status(202).json({ ok: true });
    },
  );
  app.use(errorHandler);
  return app;
}

describe("requireRecentSignIn (#417)", () => {
  it("lets a sign-in from the last 5 minutes through", async () => {
    expect((await request(appWith(NOW / 1000 - 10)).post("/x")).status).toBe(202);
    expect((await request(appWith(NOW / 1000 - RECENT_SIGN_IN_SECONDS)).post("/x")).status).toBe(202);
  });

  it.each([
    ["older than 5 minutes", NOW / 1000 - RECENT_SIGN_IN_SECONDS - 1],
    ["without a token", undefined],
  ])("refuses a sign-in %s with 401 reauth_required", async (_label, authTime) => {
    const res = await request(appWith(authTime)).post("/x");
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("unauthenticated");
    expect(res.body.details.reason).toBe("reauth_required");
  });
});
