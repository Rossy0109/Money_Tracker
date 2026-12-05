import { drizzle } from "drizzle-orm/mysql2";
import { createPool, type Pool } from "mysql2/promise";
import { instrumentPool } from "./queryTiming";

let _db: ReturnType<typeof drizzle> | null = null;
let _externalDb: ReturnType<typeof drizzle> | null = null;
let _pool: Pool | null = null;

type MysqlSslConfig = NonNullable<Pool["config"]["ssl"]>;

/** TLS with certificate + hostname verification. */
function verifiedTls(): MysqlSslConfig {
  return { rejectUnauthorized: true };
}

/** A URL pointing at a local disposable database may omit TLS. */
function isLocalDatabaseHost(host: string): boolean {
  return /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/i.test(host);
}

/**
 * Resolve the mysql2 `ssl` option from connection-string parameters.
 *
 * Exported for the reconciliation script test matrix, so the app and the
 * migration runner cannot drift into different TLS policies.
 */
export function resolveSslConfig(
  mode: string | null,
  useSsl: string | null,
  rawSsl: string | null
): Pool["config"]["ssl"] {
  // An explicit ssl-mode wins over JDBC-style useSSL.
  if (mode !== null) {
    if (/^disabled$/i.test(mode)) return undefined;
    if (/^(required|preferred|verify_ca|verify_identity|verify-full)$/i.test(mode)) {
      return verifiedTls();
    }
    throw new Error(
      `Unsupported ssl-mode "${mode}" in DATABASE_URL; use DISABLED, PREFERRED, REQUIRED, VERIFY_CA or VERIFY_IDENTITY`
    );
  }

  if (useSsl !== null) {
    if (/^(true|1|yes|on|preferred|required)$/i.test(useSsl)) {
      return verifiedTls();
    }
    if (/^(false|0|no|off|disabled)$/i.test(useSsl)) return undefined;
    throw new Error(
      `Unsupported useSSL "${useSsl}" in DATABASE_URL; use true or false`
    );
  }

  if (rawSsl !== null) {
    if (/^(true|1|yes|on|required)$/i.test(rawSsl)) return verifiedTls();
    if (/^(false|0|no|off|disabled)$/i.test(rawSsl)) return undefined;

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawSsl);
    } catch {
      throw new Error(
        'DATABASE_URL ssl parameter must be a boolean or a JSON object, e.g. ?ssl={"rejectUnauthorized":true}'
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(
        'DATABASE_URL ssl parameter must be a boolean or a JSON object, e.g. ?ssl={"rejectUnauthorized":true}'
      );
    }
    const options = { ...(parsed as Record<string, unknown>) };
    if (options.rejectUnauthorized === false) {
      throw new Error(
        "Refusing DATABASE_URL SSL config with rejectUnauthorized:false; certificate verification is mandatory"
      );
    }
    // mysql2 forwards `ssl` straight to Node's tls.connect, where a custom
    // `checkServerIdentity` replaces Node's hostname/SAN check. Accepting one
    // from DATABASE_URL would let a URL silently trust a certificate issued
    // for another host while still reporting rejectUnauthorized:true. Strip
    // it (and the snake_case alias some drivers use) unconditionally.
    delete options.checkServerIdentity;
    delete options.check_server_identity;
    // Default to verification even when the JSON object only supplies a CA.
    options.rejectUnauthorized = true;
    return options as MysqlSslConfig;
  }

  return undefined;
}

/**
 * Parse a DATABASE_URL (mysql:// or jdbc:mysql://) and return mysql2 pool config.
 * Handles sslMode/ssl-mode/useSSL params and jdbc: prefix.
 *
 * Exported for reuse: mysql2's URI-string parser can mangle URLs with
 * unencoded query params (e.g. TiDB's ?ssl={"rejectUnauthorized":true}),
 * silently falling back to localhost. This function always parses with the
 * WHATWG URL API and passes explicit options to mysql2 instead of the raw
 * string.
 */
export function parseDatabaseUrl(url: string) {
  let u = url.trim();
  if (/^jdbc:mysql:/i.test(u)) u = u.replace(/^jdbc:/i, "");
  const parsed = new URL(u);
  if (parsed.protocol !== "mysql:") {
    throw new Error(`Unsupported DATABASE_URL scheme: ${parsed.protocol}`);
  }

  // Case-insensitive param lookup
  const params = new Map();
  for (const [k, v] of parsed.searchParams) {
    if (!params.has(k.toLowerCase())) params.set(k.toLowerCase(), v);
  }
  const get = (k: string) => (params.has(k) ? params.get(k) : null);

  // SSL config from sslMode/ssl-mode/useSSL/requireSSL.
  //
  // Every TLS mode that enables encryption must also verify the server
  // certificate. `rejectUnauthorized: false` is never acceptable: it makes a
  // production connection look encrypted while silently accepting any
  // certificate, which defeats the TLS requirement TiDB (and every other
  // managed MySQL provider) enforces.
  const ssl = resolveSslConfig(get("ssl-mode") ?? get("sslmode"), get("usessl") ?? get("requiressl"), get("ssl"));

  // Never let a production deploy silently fall back to plaintext. TiDB (and
  // most managed MySQL providers) reject it anyway, but failing here produces
  // an actionable message instead of an opaque "Failed query: select ...".
  if (
    ssl === undefined &&
    !isLocalDatabaseHost(parsed.hostname) &&
    process.env.NODE_ENV === "production" &&
    process.env.ALLOW_INSECURE_DB !== "true"
  ) {
    throw new Error(
      "DATABASE_URL must enable TLS for a non-local host in production " +
        "(add ssl-mode=VERIFY_IDENTITY or ssl={\"rejectUnauthorized\":true}); " +
        "set ALLOW_INSECURE_DB=true only for a disposable test database"
    );
  }

  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.replace(/^\//, "") || undefined,
    ssl,
    connectionLimit: 10,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0,
  };
}

/**
 * Inject a Drizzle instance for tests.
 *
 * The Node/Express path never calls this — it uses the lazy singleton from
 * DATABASE_URL. Tests call it with a throwaway database handle.
 */
export function setDbHandle(db: ReturnType<typeof drizzle> | null): void {
  _externalDb = db;
  _db = null;
}

export async function getDb() {
  if (_externalDb) return _externalDb;
  if (!_db && process.env.DATABASE_URL) {
    try {
      const config = parseDatabaseUrl(process.env.DATABASE_URL);
      _pool = createPool(config);
      instrumentPool(_pool);
      _db = drizzle(_pool, { logger: false }) as unknown as ReturnType<typeof drizzle>;
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

/** Releases the optional mysql pool for disposable test databases and graceful shutdown paths. */
export async function closeDatabaseConnection() {
  const client = _db?.$client as { end?: () => Promise<void> } | undefined;
  _db = null;
  _externalDb = null;
  await client?.end?.();
  if (_pool) {
    try {
      await _pool.end();
    } catch (err: unknown) {
      // Pool may already be closed by test teardown; ignore "closed state" errors
      if (err instanceof Error && /closed state/i.test(err.message)) {
        // ignore
      } else {
        throw err;
      }
    }
    _pool = null;
  }
}

export function databaseRequired<T>(db: T | null): T {
  if (!db) throw new Error("Database unavailable");
  return db;
}
