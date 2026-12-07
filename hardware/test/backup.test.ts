import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

const ORIGIN = "https://hardware.oceanlive.org";
const CAR = "0123456789abcdef0123456789abcdef";

async function call(path: string, init: RequestInit = {}) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, init), env as any, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("app backups", () => {
  it("uploads a file in parts and gives it back to the same car", async () => {
    expect((await call(`/api/backup/start?id=${CAR}&name=a.apk`, { method: "POST" })).status).toBe(403);
    await env.RELEASES!.put(`remote-allow/${CAR}`, "1");
    const { upload } = (await (await call(`/api/backup/start?id=${CAR}&name=fisker-1.apk`, { method: "POST" })).json()) as any;
    const first = new Uint8Array(5 * 1024 * 1024).fill(1);          // R2 parts are at least 5 MB, except the last
    const p1 = (await (await call(`/api/backup/part?id=${CAR}&name=fisker-1.apk&upload=${upload}&part=1`, { method: "PUT", body: first })).json()) as any;
    const p2 = (await (await call(`/api/backup/part?id=${CAR}&name=fisker-1.apk&upload=${upload}&part=2`, { method: "PUT", body: new Uint8Array([7, 8]) })).json()) as any;
    const done = (await (await call(`/api/backup/finish?id=${CAR}&name=fisker-1.apk&upload=${upload}`, {
      method: "POST", body: JSON.stringify([{ part: 1, etag: p1.etag }, { part: 2, etag: p2.etag }]) })).json()) as any;
    expect(done.size).toBe(first.length + 2);
    const list = (await (await call(`/api/backup/list?id=${CAR}`)).json()) as any;
    expect(list.files.map((f: any) => f.name)).toEqual(["fisker-1.apk"]);
    const f = new Uint8Array(await (await call(`/api/backup/file?id=${CAR}&name=fisker-1.apk`)).arrayBuffer());
    expect(f.length).toBe(first.length + 2);
    expect([...f.slice(-2)]).toEqual([7, 8]);
    expect((await call(`/api/backup/file?id=${"f".repeat(32)}&name=fisker-1.apk`)).status).toBe(403);
  });

  it("only takes .apk names", async () => {
    await env.RELEASES!.put(`remote-allow/${CAR}`, "1");
    expect((await call(`/api/backup/start?id=${CAR}&name=../x.apk`, { method: "POST" })).status).toBe(400);
  });
});
