import { describe, expect, it } from "vite-plus/test";

import { sanitizePromptSuggestion, sanitizeThreadTitle } from "./textGenerationUtils.ts";

describe("sanitizeThreadTitle", () => {
  it.each([{ raw: '"Fix login redirect"', expected: "Fix login redirect" }])(
    "unwraps only a quote pair around the whole title: $raw",
    ({ raw, expected }) => {
      expect(sanitizeThreadTitle(raw)).toBe(expected);
    },
  );
});

describe("sanitizePromptSuggestion", () => {
  it("normalizes single-line suggestions and unwraps matching quotes", () => {
    expect(sanitizePromptSuggestion('  "Run the unit tests next"\nsecond line  ')).toBe(
      "Run the unit tests next",
    );
    expect(sanitizePromptSuggestion("帮我  跑一下   测试")).toBe("帮我 跑一下 测试");
  });

  it.each(["", "   ", "NONE", "none.", "N/A", "null", "No suggestion!", "a".repeat(201)])(
    "returns null for empty, sentinel, or overly long output: %j",
    (raw) => {
      expect(sanitizePromptSuggestion(raw)).toBeNull();
    },
  );
});
