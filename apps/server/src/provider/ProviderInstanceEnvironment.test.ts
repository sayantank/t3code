import { describe, expect, it } from "vite-plus/test";

import {
  mergeProviderInstanceEnvironment,
  T3CODE_ENV_MARKER,
} from "./ProviderInstanceEnvironment.ts";

describe("mergeProviderInstanceEnvironment", () => {
  it("adds the T3 Code marker to a copy of the base environment", () => {
    const baseEnv = { PATH: "/bin" };
    const result = mergeProviderInstanceEnvironment(undefined, baseEnv);

    expect(result).not.toBe(baseEnv);
    expect(result[T3CODE_ENV_MARKER]).toBe("1");
  });

  it("adds the T3 Code marker alongside instance variables", () => {
    expect(
      mergeProviderInstanceEnvironment(
        [{ name: "OPENROUTER_API_KEY", value: "sk-or-test", sensitive: true }],
        { PATH: "/bin" },
      ),
    ).toMatchObject({
      T3CODE: "1",
      OPENROUTER_API_KEY: "sk-or-test",
      PATH: "/bin",
    });
  });

  it("allows an instance variable to override the T3 Code marker", () => {
    expect(
      mergeProviderInstanceEnvironment([{ name: "T3CODE", value: "custom", sensitive: false }], {
        PATH: "/bin",
      })[T3CODE_ENV_MARKER],
    ).toBe("custom");
  });

  it("overrides inherited environment values and preserves empty strings", () => {
    expect(
      mergeProviderInstanceEnvironment(
        [
          { name: "OPENROUTER_API_KEY", value: "sk-or-test", sensitive: true },
          { name: "ANTHROPIC_API_KEY", value: "", sensitive: false },
        ],
        { ANTHROPIC_API_KEY: "inherited", PATH: "/bin" },
      ),
    ).toMatchObject({
      OPENROUTER_API_KEY: "sk-or-test",
      ANTHROPIC_API_KEY: "",
      PATH: "/bin",
    });
  });
});
