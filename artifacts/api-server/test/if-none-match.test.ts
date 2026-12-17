import { describe, expect, it } from "vitest";
import { matchesIfNoneMatch } from "../src/routes/v1/tracking";

// If-None-Match parsing for the tracking ETag (#161): weak comparison, lists and `*`.
describe("matchesIfNoneMatch", () => {
  const etag = 'W/"abc"';
  it.each([
    ['W/"abc"', true],
    ['"abc"', true],
    ['W/"x", W/"abc"', true],
    ['"x" ,  "abc" ', true],
    ["*", true],
    ['W/"abcd"', false],
    ['"x", "y"', false],
    ["", false],
    [undefined, false],
  ])("%s → %s", (header, expected) => {
    expect(matchesIfNoneMatch(header, etag)).toBe(expected);
  });
});
