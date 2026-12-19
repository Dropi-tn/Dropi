import { describe, expect, it } from "vitest";
import { classifyProblem, tokenFromPath } from "./logic";

describe("unsubscribe page logic (#229)", () => {
  const token = "kX3vQ9mZp1rT8wYb2nLc5dHf7jGs0aEu4iOq6RyNtVw";

  it("reads a 43-character base64url token from /u/<token>", () => {
    expect(tokenFromPath(`/u/${token}`)).toBe(token);
    expect(tokenFromPath(`/u/${token}/`)).toBe(token);
    expect(tokenFromPath(`/u/${token}x`)).toBeNull();
    expect(tokenFromPath("/u/short")).toBeNull();
    expect(tokenFromPath(`/t/${token}`)).toBeNull();
    expect(tokenFromPath("/u/")).toBeNull();
  });

  it("classifies failures", () => {
    expect(classifyProblem({ status: 404 }, true)).toBe("notFound");
    expect(classifyProblem({ status: 400 }, true)).toBe("notFound");
    expect(classifyProblem({ status: 429 }, true)).toBe("rateLimited");
    expect(classifyProblem(new TypeError("Failed to fetch"), true)).toBe("offline");
    expect(classifyProblem({ status: 500 }, false)).toBe("offline");
    expect(classifyProblem({ status: 500 }, true)).toBe("generic");
  });
});
