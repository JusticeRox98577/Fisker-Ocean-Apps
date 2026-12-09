import { describe, expect, it } from "vitest";
import { MAX_FILE, PART, safeName } from "../src/send";

describe("send: file names", () => {
  it("keeps ordinary names", () => {
    expect(safeName("car log 2026-12-09 (1).zip")).toBe("car log 2026-12-09 (1).zip");
  });
  it("drops folders and odd characters", () => {
    expect(safeName("C:\\Users\\me\\dump<1>.bin")).toBe("dump_1_.bin");
    expect(safeName("../../etc/passwd")).toBe("passwd");
    expect(safeName("..")).toBe("file");
    expect(safeName("")).toBe("file");
  });
  it("is short enough for the key pattern", () => {
    expect(safeName("a".repeat(400)).length).toBe(150);
  });
  it("fits 50 GB in R2's 10,000-part limit", () => {
    expect(Math.ceil(MAX_FILE / PART)).toBeLessThanOrEqual(10000);
  });
});
