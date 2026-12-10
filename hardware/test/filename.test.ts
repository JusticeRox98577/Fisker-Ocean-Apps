import { describe, expect, it } from "vitest";
import { fileName } from "../src/releases";

describe("release file names", () => {
  it("names Nova builds after their version", () => {
    expect(fileName("app-icc-public", 10000012, "1.0.0 (build 12) remote file upload")).toBe("nova-1.0.0-build12.apk");
    expect(fileName("app-icc", 101029, "0.1.1 (build 29) remote file upload")).toBe("nova-0.1.1-build29.apk");
    expect(fileName("app", 5, "something else")).toBe("nova-5.apk");
  });
  it("names CoastPlay builds after their versionCode", () => {
    expect(fileName("coastplay-icc", 40, "2.1")).toBe("coastplay-40.apk");
  });
    it("keeps other files as plain bytes", () => {
    expect(fileName("supervisor", 7, "1.2.3 (build 1)")).toBe("supervisor-7.bin");
  });
});
