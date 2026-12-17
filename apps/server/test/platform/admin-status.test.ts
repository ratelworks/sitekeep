import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { users } from "../../src/db/schema.js";
import { hasConnect } from "../helpers/modules.js"; // Forma Eşitleme is the Connect module's
import { JobQueue } from "../../src/jobs/queue.js";
import { editionName, moduleIds } from "../../src/app/module-ids.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

const PW = "Sifre-1234567";

let handle: DbHandle;
let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-status-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage), dbKind: "pglite" });
  await handle.db.insert(users).values([
    { email: "admin@7d.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true },
    { email: "uye@7d.test", name: "Üye", passwordHash: await hashPassword(PW), isAdmin: false },
  ]);
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  expect(res.statusCode, res.body).toBe(200);
  return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
}

describe("GET /admin/status", () => {
  it("is only for system administrators and reports liveness, jobs and backup", async () => {
    const member = await login("uye@7d.test");
    expect((await app.inject({ method: "GET", url: "/api/v1/admin/status", headers: { cookie: member } })).statusCode).toBe(403);

    const admin = await login("admin@7d.test");
    const res = await app.inject({ method: "GET", url: "/api/v1/admin/status", headers: { cookie: admin } });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.database.ok).toBe(true);
    expect(body.database.kind).toBe("pglite");
    expect(body.app.ok).toBe(true);
    expect(body.jobs).toEqual({ queued: 0, running: 0, failed: 0, done: 0, lastFailedAt: null });
    expect(body.backup.scheduled).toBe(false);
    expect(["ok", "warn", "danger"]).toContain(body.level);
  });
});

describe("application version", () => {
  it("reports the release build's version, the same as /api/v1/app-info", async () => {
    const before = process.env.SITEKEEP_VERSION;
    process.env.SITEKEEP_VERSION = "v9.8.7";
    try {
      const admin = await login("admin@7d.test");
      const status = (await app.inject({ method: "GET", url: "/api/v1/admin/status", headers: { cookie: admin } })).json();
      const info = (await app.inject({ method: "GET", url: "/api/v1/app-info" })).json();
      expect(info.version).toBe("9.8.7");
      expect(status.app.version).toBe(info.version);
    } finally {
      if (before === undefined) delete process.env.SITEKEEP_VERSION;
      else process.env.SITEKEEP_VERSION = before;
    }
  });
});

describe("one running-version presentation (#206)", () => {
  it("a development build reports no release number but the commit, like Yönetim → Yeni Sürümler", async () => {
    const before = { v: process.env.SITEKEEP_VERSION, c: process.env.SITEKEEP_SOURCE_COMMIT };
    delete process.env.SITEKEEP_VERSION;
    process.env.SITEKEEP_SOURCE_COMMIT = "75ED2A92abcdef";
    try {
      const admin = await login("admin@7d.test");
      const status = (await app.inject({ method: "GET", url: "/api/v1/admin/status", headers: { cookie: admin } })).json();
      const updates = (await app.inject({ method: "GET", url: "/api/v1/admin/updates", headers: { cookie: admin } })).json();
      // Not the package.json "0.1.0" any more.
      expect(status.app).toMatchObject({ version: null, commit: "75ed2a9" });
      expect(updates.current).toEqual({ version: null, development: true, commit: "75ed2a9" });
    } finally {
      for (const [k, v] of [["SITEKEEP_VERSION", before.v], ["SITEKEEP_SOURCE_COMMIT", before.c]] as const)
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  });
});

describe.skipIf(!hasConnect)("GET /admin/forma-sync", () => {
  it("is only for system administrators and shows the real connections (none here), not sample data", async () => {
    const member = await login("uye@7d.test");
    expect((await app.inject({ method: "GET", url: "/api/v1/admin/forma-sync", headers: { cookie: member } })).statusCode).toBe(403);

    const admin = await login("admin@7d.test");
    const res = await app.inject({ method: "GET", url: "/api/v1/admin/forma-sync", headers: { cookie: admin } });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    // Sample data only with CONNECT_FORMA_DEMO=1 (Connect 0.6.0); a fresh installation has no connection.
    expect(body.demo).toBeFalsy();
    expect(JSON.stringify(body)).not.toContain("Örnek Metro Hattı");
  });
});

describe("GET /modules", () => {
  it("lists the installed SiteKeep modules to signed-in users only", async () => {
    expect((await app.inject({ method: "GET", url: "/api/v1/modules" })).statusCode).toBe(401);
    const member = await login("uye@7d.test");
    const res = await app.inject({ method: "GET", url: "/api/v1/modules", headers: { cookie: member } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().modules).toEqual(moduleIds());
    expect(res.json().edition).toBe(moduleIds().length ? "CASK + SiteKeep Enterprise" : "CASK");
  });

  it("tells anyone the product, edition and modules, without signing in (the web app's start)", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/app-info" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      product: "CASK",
      edition: editionName(),
      modules: moduleIds(),
      version: null,
      sourceUrl: "https://github.com/sitekeephq/sitekeep",
    });
  });

  it("links a release build to its source tag (AGPL-3.0 §13)", async () => {
    const before = process.env.SITEKEEP_VERSION;
    process.env.SITEKEEP_VERSION = "1.2.3";
    try {
      const res = await app.inject({ method: "GET", url: "/api/v1/app-info" });
      expect(res.json()).toMatchObject({ version: "1.2.3", sourceUrl: "https://github.com/sitekeephq/sitekeep/tree/v1.2.3" });
    } finally {
      if (before === undefined) delete process.env.SITEKEEP_VERSION;
      else process.env.SITEKEEP_VERSION = before;
    }
  });

  it("serves the third-party notices without signing in", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/legal/notices" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/markdown/);
    expect(res.body).toMatch(/^# Third-Party Notices/);
    expect(res.body).toContain("LibreDWG");
  });

  it("names the edition after the installed modules", () => {
    expect(editionName([])).toBe("CASK");
    expect(editionName(["cost"])).toBe("CASK + SiteKeep Enterprise");
  });
});

describe("backup status file (#196)", () => {
  it("no file means no schedule; a recent run is scheduled, an old or failed one is flagged", async () => {
    const { readBackupStatus } = await import("../../src/admin/status.js");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "sk-backup-"));
    const file = join(dir, "backup-status.json");
    const now = Date.parse("2026-11-29T12:00:00Z");
    expect(readBackupStatus(file, now)).toEqual({ scheduled: false, lastSuccessAt: null, lastError: null, nextAt: null });

    writeFileSync(file, JSON.stringify({ lastSuccessAt: "2026-11-29T02:31:00Z", schedule: "02:30 UTC", copies: 14 }));
    const ok = readBackupStatus(file, now);
    expect(ok).toMatchObject({ scheduled: true, source: "host", copies: 14, schedule: "02:30 UTC", stale: false, lastError: null });
    // The next run comes from the stated time (02:30 UTC), not from the last success.
    expect(ok.nextAt).toBe("2026-11-30T02:30:00.000Z");
    expect(readBackupStatus(file, Date.parse("2026-11-29T01:00:00Z")).nextAt).toBe("2026-11-29T02:30:00.000Z");

    writeFileSync(file, JSON.stringify({ lastSuccessAt: "2026-11-27T02:31:00Z", lastError: "dump looks empty" }));
    expect(readBackupStatus(file, now)).toMatchObject({ scheduled: true, stale: true, lastError: "dump looks empty" });

    writeFileSync(file, "not json");
    expect(readBackupStatus(file, now).scheduled).toBe(false);
  });
});
