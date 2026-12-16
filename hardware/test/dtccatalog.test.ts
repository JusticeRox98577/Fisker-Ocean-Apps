import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { DTC_CATALOG_KEY } from "../src/dtccatalog";

const ORIGIN = "https://hardware.oceanlive.org";
const SAMPLE = JSON.stringify({ dtcLabels: { U100087: { name: "Test module: lost communication", ecu: "GW", causes: [], steps: [], impact: "", source: "community-fisker-dtc", rank: 2 } } });

async function call(path: string, extra: Record<string, string | undefined> = {}, init: RequestInit = {}) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, init), { ...env, ...extra } as any, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("fault-code catalog", () => {
  beforeEach(async () => { await env.RELEASES!.delete(DTC_CATALOG_KEY); });

  it("is off by default: 404 even with the file uploaded", async () => {
    await env.RELEASES!.put(DTC_CATALOG_KEY, SAMPLE);
    expect(env.DTC_CATALOG_PUBLIC).toBe("0"); // what wrangler.jsonc ships
    expect((await call("/api/dtc-catalog")).status).toBe(404);
    for (const v of [undefined, "", "0", "true", "yes", " 2"]) expect((await call("/api/dtc-catalog", { DTC_CATALOG_PUBLIC: v })).status).toBe(404);
  });

  it("answers 404 when switched on but nothing is uploaded", async () => {
    const res = await call("/api/dtc-catalog", { DTC_CATALOG_PUBLIC: "1" });
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("serves the uploaded catalog once switched on, with a 304 for an unchanged copy", async () => {
    await env.RELEASES!.put(DTC_CATALOG_KEY, SAMPLE);
    const res = await call("/api/dtc-catalog", { DTC_CATALOG_PUBLIC: "1" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("application/json");
    expect(await res.text()).toBe(SAMPLE);
    const etag = res.headers.get("ETag")!;
    expect(etag).toBeTruthy();
    const again = await call("/api/dtc-catalog", { DTC_CATALOG_PUBLIC: "1" }, { headers: { "If-None-Match": etag } });
    expect(again.status).toBe(304);
    const head = await call("/api/dtc-catalog", { DTC_CATALOG_PUBLIC: "1" }, { method: "HEAD" });
    expect(head.status).toBe(200);
  });

  it("is read-only", async () => {
    const res = await call("/api/dtc-catalog", { DTC_CATALOG_PUBLIC: "1" }, { method: "POST", body: SAMPLE });
    expect(res.status).toBe(405);
    expect(await env.RELEASES!.get(DTC_CATALOG_KEY)).toBeNull();
  });
});
