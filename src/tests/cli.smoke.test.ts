import { describe, expect, it } from "vitest";
import { parseArgs } from "../cli.js";

describe("cli parseArgs", () => {
  it("parses chat command with prompt and defaults", () => {
    const r = parseArgs(["chat", "hello world"]);
    expect(r.command).toBe("chat");
    expect(r.prompt).toBe("hello world");
    expect(r.config).toBe("./unified.config.json");
    expect(r.tier).toBe("high-1");
  });

  it("parses --config and --tier flags", () => {
    const r = parseArgs([
      "chat",
      "hi",
      "--config",
      "/tmp/c.json",
      "--tier",
      "low-2",
    ]);
    expect(r.config).toBe("/tmp/c.json");
    expect(r.tier).toBe("low-2");
  });

  it("parses ping command", () => {
    const r = parseArgs(["ping"]);
    expect(r.command).toBe("ping");
  });

  it("throws on unknown command", () => {
    expect(() => parseArgs(["frobnicate"])).toThrow(/unknown command/);
  });

  it("throws when chat has no prompt", () => {
    expect(() => parseArgs(["chat"])).toThrow(/prompt/);
  });
});
