import { afterEach, describe, expect, it, vi } from "vitest";
import {
  closeDatabaseConnection,
  databaseRequired,
  getDb,
  parseDatabaseUrl,
  resolveSslConfig,
  setDbHandle,
} from "./dbConnection";

const savedUrl = process.env.DATABASE_URL;

afterEach(async () => {
  if (savedUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedUrl;
  setDbHandle(null);
  await closeDatabaseConnection();
  vi.restoreAllMocks();
});

describe("databaseRequired", () => {
  it("throws when the handle is null", () => {
    expect(() => databaseRequired(null)).toThrow("Database unavailable");
  });

  it("returns the handle otherwise", () => {
    const handle = { ping: true };
    expect(databaseRequired(handle)).toBe(handle);
  });
});

describe("db handle lifecycle", () => {
  it("returns null when no handle is injected and no URL is set", async () => {
    delete process.env.DATABASE_URL;
    expect(await getDb()).toBeNull();
  });

  it("returns the injected handle", async () => {
    const fake = { fake: true } as never;
    setDbHandle(fake);
    expect(await getDb()).toBe(fake);
  });

  it("close clears the injected handle", async () => {
    setDbHandle({ fake: true } as never);
    await closeDatabaseConnection();
    delete process.env.DATABASE_URL;
    expect(await getDb()).toBeNull();
  });

  it("double close is safe", async () => {
    await closeDatabaseConnection();
    await expect(closeDatabaseConnection()).resolves.toBeUndefined();
  });

  it("invalid DATABASE_URL resolves to null without throwing", async () => {
    process.env.DATABASE_URL = "postgres://user:pass@host:5432/db";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await getDb()).toBeNull();
  });

  it("creates a lazy pool for a valid URL and closes it cleanly", async () => {
    process.env.DATABASE_URL = "mysql://root@127.0.0.1:3306/money_tracker";
    const db = await getDb();
    expect(db).not.toBeNull();
    await expect(closeDatabaseConnection()).resolves.toBeUndefined();
  });
});

describe("database TLS policy", () => {
  const parse = (query: string) =>
    parseDatabaseUrl(`mysql://user:pass@db.example.com:4000/app?${query}`);

  it("keeps TLS off only when explicitly disabled", () => {
    expect(parse("").ssl).toBeUndefined();
    expect(parse("ssl-mode=DISABLED").ssl).toBeUndefined();
    expect(parse("useSSL=false").ssl).toBeUndefined();
    expect(parse("useSSL=DISABLED").ssl).toBeUndefined();
  });

  it("verifies certificates for every encrypted mode", () => {
    for (const query of [
      "ssl-mode=PREFERRED",
      "ssl-mode=REQUIRED",
      "ssl-mode=VERIFY_CA",
      "ssl-mode=VERIFY_IDENTITY",
      "useSSL=true",
      "useSSL=required",
      "ssl=true",
    ]) {
      expect(parse(query).ssl).toEqual({ rejectUnauthorized: true });
    }
  });

  it("preserves Node's default hostname verification for every TLS mode", () => {
    // mysql2 forwards `ssl` directly to Node's tls.connect. With
    // `rejectUnauthorized: true` and no `checkServerIdentity` override, Node
    // verifies the certificate chain AND that the certificate matches the
    // connection hostname (SAN/CN). Installing a no-op identity check would
    // silently accept a certificate issued for another host — so the resolver
    // must never set one, in either standalone or serverless execution.
    for (const query of [
      "ssl-mode=PREFERRED",
      "ssl-mode=REQUIRED",
      "ssl-mode=VERIFY_CA",
      "ssl-mode=VERIFY_IDENTITY",
      "useSSL=true",
      "useSSL=required",
      "ssl=true",
    ]) {
      const ssl = parse(query).ssl as Record<string, unknown>;
      expect(ssl).toEqual({ rejectUnauthorized: true });
      expect(ssl.checkServerIdentity).toBeUndefined();
    }
    // A JSON ssl object is merged the same way — a caller-supplied identity
    // override would defeat hostname matching, so it must not survive.
    const query = new URLSearchParams({
      ssl: JSON.stringify({
        ca: "server-ca",
        checkServerIdentity: "() => undefined",
      }),
    }).toString();
    expect(parse(query).ssl).toEqual({
      ca: "server-ca",
      rejectUnauthorized: true,
    });
  });

  it("defaults a JSON ssl object to certificate verification", () => {
    const query = new URLSearchParams({
      ssl: JSON.stringify({ ca: "server-ca" }),
    }).toString();
    expect(parse(query).ssl).toEqual({
      ca: "server-ca",
      rejectUnauthorized: true,
    });
  });

  it("refuses a JSON ssl object that disables verification", () => {
    const query = new URLSearchParams({
      ssl: JSON.stringify({ rejectUnauthorized: false }),
    }).toString();
    expect(() => parse(query)).toThrow(/rejectUnauthorized:false/);
  });

  it("refuses to let DATABASE_URL override hostname verification", () => {
    // A URL-controlled checkServerIdentity would replace Node's SAN/CN check,
    // accepting a certificate for a different host while rejectUnauthorized
    // still reads true. Both spellings must be stripped.
    for (const key of ["checkServerIdentity", "check_server_identity"]) {
      const query = new URLSearchParams({
        ssl: JSON.stringify({
          ca: "server-ca",
          [key]: "() => undefined",
        }),
      }).toString();
      expect(parse(query).ssl).toEqual({
        ca: "server-ca",
        rejectUnauthorized: true,
      });
    }
  });

  it("rejects unknown or malformed SSL parameters instead of silently going plaintext", () => {
    expect(() => parse("ssl-mode=banana")).toThrow(/Unsupported ssl-mode/);
    expect(() => parse("useSSL=banana")).toThrow(/Unsupported useSSL/);
    expect(() => parse("ssl=not-json")).toThrow(/must be a boolean or a JSON object/);
  });

  it("fails closed when a production URL would use plaintext to a remote host", () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousAllow = process.env.ALLOW_INSECURE_DB;
    process.env.NODE_ENV = "production";
    delete process.env.ALLOW_INSECURE_DB;
    try {
      expect(() => parse("")).toThrow(/must enable TLS/);
      expect(() => parse("ssl-mode=DISABLED")).toThrow(/must enable TLS/);
      expect(() =>
        parseDatabaseUrl("mysql://user:pass@127.0.0.1:3306/app")
      ).not.toThrow();
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      if (previousAllow === undefined) delete process.env.ALLOW_INSECURE_DB;
      else process.env.ALLOW_INSECURE_DB = previousAllow;
    }
  });

  it("keeps the exported resolver and URL parser in agreement", () => {
    expect(resolveSslConfig("required", null, null)).toEqual({
      rejectUnauthorized: true,
    });
    expect(resolveSslConfig(null, "DISABLED", null)).toBeUndefined();
    expect(resolveSslConfig(null, null, "true")).toEqual({
      rejectUnauthorized: true,
    });
  });
});
