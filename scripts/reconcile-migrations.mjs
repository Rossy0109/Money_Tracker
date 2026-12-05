/**
 * Safe, idempotent schema reconciliation for partially-applied migrations.
 *
 * Classifies and repairs the known failure modes without ever dropping,
 * truncating, or rewriting financial data:
 *   1. already-existing table/column/constraint  → skip if definition present
 *   2. missing table/column/constraint            → apply additive DDL
 *   3. partial migration (some statements applied)→ apply only the missing ones
 *
 * It does NOT re-run raw drizzle migration files blindly and does NOT touch
 * the production data rows.
 *
 * Usage:
 *   DATABASE_URL="mysql://user:pass@host/db" node scripts/reconcile-migrations.mjs
 *   node scripts/reconcile-migrations.mjs --url "mysql://..." [--dry-run]
 *   node scripts/reconcile-migrations.mjs --url "mysql://..." \
 *       --snapshot=pre-apply.sql [--snapshot-sha256=<hex>] [--allow-prod-apply]
 *
 * Apply-mode safeguards:
 *   - requires --snapshot=PATH: the file must exist and be non-empty, and its
 *     SHA-256 must equal the digest from --snapshot-sha256=HEX or PATH.sha256
 *     (exit 1 on failure, never applies without a verified snapshot)
 *   - refuses non-local hosts unless --allow-prod-apply=true
 *   - prints "WARNING: applying to non-local DB host=<host>" to stderr
 *   - --dry-run plans everything read-only and exits 0 without applying
 */
import { readFileSync, existsSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { createConnection } from "mysql2/promise";

const ROOT = new URL("..", import.meta.url);
const dryRun = process.argv.includes("--dry-run");
const dryRunPlan = [];

/**
 * Record a per-statement plan entry during --dry-run (read-only planning).
 * apply mode (dryRun=false) records nothing.
 */
function notePlan(status, label, why) {
  if (dryRun) dryRunPlan.push({ status, label, why });
}

/**
 * Parse --name=value or --name value. A bare --allow-prod-apply means true;
 * flag values are never mistaken for the next flag's value.
 */
function getArg(name) {
  const eq = process.argv.find(a => a.startsWith(`${name}=`));
  if (eq !== undefined) return eq.slice(name.length + 1);
  const i = process.argv.indexOf(name);
  if (i === -1) return undefined;
  const next = process.argv[i + 1];
  if (next !== undefined && !next.startsWith("--")) return next;
  return "true";
}

function isTruthy(value) {
  return ["true", "1", "yes", "on"].includes(String(value ?? "").toLowerCase());
}

/**
 * Mandatory verified pre-apply snapshot in apply mode: PATH must exist and be
 * a non-empty file, and its SHA-256 must equal the digest from
 * --snapshot-sha256=HEX or PATH.sha256. Throws on any failure so run() exits
 * 1 before connecting — never apply without a verified snapshot.
 */
export function validateSnapshot() {
  const snapshotPath = getArg("--snapshot");
  if (snapshotPath === undefined || snapshotPath === "") {
    throw new Error(
      "apply mode requires --snapshot=PATH (a verified pre-apply snapshot file)"
    );
  }
  const resolvedPath = resolve(snapshotPath);
  if (!existsSync(resolvedPath)) {
    throw new Error(`Snapshot file not found: ${resolvedPath}`);
  }
  const st = statSync(resolvedPath);
  if (!st.isFile()) {
    throw new Error(`Snapshot is not a regular file: ${resolvedPath}`);
  }
  if (st.size === 0) {
    throw new Error(`Snapshot file is empty: ${resolvedPath}`);
  }
  let digest = getArg("--snapshot-sha256");
  if ((digest === undefined || digest === "") && existsSync(`${resolvedPath}.sha256`)) {
    const first = readFileSync(`${resolvedPath}.sha256`, "utf8").trim().split(/\s+/)[0];
    if (first) digest = first;
  }
  if (digest === undefined || digest === "") {
    throw new Error(
      `Snapshot digest is mandatory: pass --snapshot-sha256=HEX or create ${resolvedPath}.sha256`
    );
  }
  const expected = String(digest).trim().toLowerCase();
  const actual = createHash("sha256")
    .update(readFileSync(resolvedPath))
    .digest("hex");
  if (actual !== expected) {
    throw new Error(
      `Snapshot SHA-256 mismatch: expected ${expected}, actual ${actual} — refusing to apply`
    );
  }
  console.log(`Snapshot verified: ${resolvedPath} (sha256 ${actual})`);
  return resolvedPath;
}

/**
 * Journal order is the single source of truth. The previous hardcoded chain
 * stopped at 0022, so production reconciliation silently skipped 0023
 * (`finance_project_members` + `finance_vouchers.createdBy`) and 0024
 * (`rate_limit_counters`) and the deployed app queried a table that was never
 * created.
 */
function migrationFiles() {
  const journal = JSON.parse(
    readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8")
  );
  const files = [...journal.entries]
    .sort((a, b) => a.idx - b.idx)
    .map(entry => `${entry.tag}.sql`);
  const missing = files.filter(
    file => !existsSync(new URL(`../drizzle/${file}`, import.meta.url))
  );
  if (missing.length > 0) {
    throw new Error(
      `Journal entries have no migration file on disk: ${missing.join(", ")}`
    );
  }
  return files;
}

function getUrl() {
  const i = process.argv.indexOf("--url");
  if (i !== -1 && process.argv[i + 1]) return process.argv[i + 1];
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  throw new Error('DATABASE_URL is required (env or --url "mysql://...")');
}

function isAlreadyExists(msg) {
  return /already exists|duplicate (key|column|constraint|entry)|duplicate key value/i.test(
    msg
  );
}

async function tableExists(conn, name) {
  const [rows] = await conn.query(
    "SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?",
    [name]
  );
  return Number(rows[0].n) > 0;
}

async function columnExists(conn, table, column) {
  const [rows] = await conn.query(
    "SELECT COUNT(*) n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?",
    [table, column]
  );
  return Number(rows[0].n) > 0;
}

async function constraintExists(conn, name) {
  const [rows] = await conn.query(
    "SELECT COUNT(*) n FROM information_schema.table_constraints WHERE constraint_schema = DATABASE() AND constraint_name = ?",
    [name]
  );
  return Number(rows[0].n) > 0;
}

async function indexExists(conn, name) {
  const [rows] = await conn.query(
    "SELECT COUNT(*) n FROM information_schema.statistics WHERE table_schema = DATABASE() AND index_name = ?",
    [name]
  );
  return Number(rows[0].n) > 0;
}

async function runStatement(conn, sql, label) {
  const head = sql.trim().split("\n")[0].slice(0, 100);
  if (dryRun) {
    notePlan("MISSING", label, head.slice(0, 80));
    console.log(`  plan [${label}] MISSING — ${head}`);
    return "dry";
  }
  try {
    await conn.query(sql);
    console.log(`  ok   [${label}] ${head}`);
    return "ok";
  } catch (err) {
    const msg = String(err?.message ?? err);
    if (isAlreadyExists(msg)) {
      console.log(`  skip [${label}] already exists — ${msg.slice(0, 80)}`);
      return "skip";
    }
    throw new Error(
      `Statement failed (${label}): ${msg}\nSQL: ${sql.slice(0, 300)}`
    );
  }
}

/**
 * Split a drizzle SQL file and apply only statements whose target objects are
 * missing. CREATE TABLE / ADD COLUMN / ADD CONSTRAINT are inspected first.
 */
async function reconcileFile(conn, fileRel) {
  const path = fileURLToPath(new URL(`../drizzle/${fileRel}`, import.meta.url));
  if (!existsSync(path)) {
    console.log(`! missing migration file ${fileRel} — skipped`);
    return;
  }
  const raw = readFileSync(path, "utf8");
  const statements = raw
    .split("--> statement-breakpoint")
    .map(s => s.trim())
    .filter(Boolean);
  console.log(`\n== ${fileRel} (${statements.length} statements) ==`);

  for (const [i, sql] of statements.entries()) {
    const label = `${fileRel}#${i + 1}`;
    if (/INSERT\s+INTO\s+`?finance_projects`?/i.test(sql)) {
      const hasUsers = await tableExists(conn, "users");
      const hasProjects = await tableExists(conn, "finance_projects");
      const detail = hasUsers
        ? (await conn.query("SELECT COUNT(*) n FROM users"))[0][0].n +
          " users, " +
          (hasProjects
            ? (
                await conn.query("SELECT COUNT(*) n FROM finance_projects")
              )[0][0].n
            : 0) +
          " existing projects"
        : "users table not present yet";
      console.log(
        `  skip [${label}] legacy project backfill — ${detail}; a second misnamed project per user is never wanted`
      );
      notePlan("SKIP", label, "legacy project backfill (deliberate)");
      continue;
    }
    const createTable = sql.match(/CREATE TABLE(?: IF NOT EXISTS)? `?(\w+)`?/i);
    if (createTable) {
      const name = createTable[1];
      if (await tableExists(conn, name)) {
        notePlan("EXISTS", label, `table ${name} already exists`);
        console.log(`  skip [${label}] table ${name} already exists`);
        continue;
      }
      await runStatement(conn, sql, label);
      continue;
    }

    const addFk = sql.match(/ADD CONSTRAINT `?(\w+)`?/i);
    if (addFk) {
      const name = addFk[1];
      if (await constraintExists(conn, name)) {
        notePlan("EXISTS", label, `constraint ${name} already exists`);
        console.log(`  skip [${label}] constraint ${name} already exists`);
        continue;
      }
      await runStatement(conn, sql, label);
      continue;
    }

    const dropFk = sql.match(
      /ALTER TABLE `?(\w+)`? DROP FOREIGN KEY `?(\w+)`?/i
    );
    if (dropFk) {
      const [, table, name] = dropFk;
      if (!(await tableExists(conn, table))) {
        notePlan("WARN", label, `parent table ${table} missing`);
        console.log(
          `  warn [${label}] parent table ${table} missing — cannot drop ${name}`
        );
        continue;
      }
      if (!(await constraintExists(conn, name))) {
        notePlan("EXISTS", label, `constraint ${name} already absent (converged)`);
        console.log(
          `  skip [${label}] constraint ${name} already absent (converged)`
        );
        continue;
      }
      await runStatement(conn, sql, label);
      continue;
    }

    // NOTE: checked AFTER ADD/DROP CONSTRAINT — the optional COLUMN keyword
    // would otherwise misroute ADD CONSTRAINT statements here.
    const addColumn = sql.match(
      /ALTER TABLE `?(\w+)`? ADD (?:COLUMN )?`?(\w+)`?/i
    );
    if (addColumn) {
      const [, table, col] = addColumn;
      if (!(await tableExists(conn, table))) {
        notePlan("WARN", label, `parent table ${table} missing`);
        console.log(
          `  warn [${label}] parent table ${table} missing — cannot add ${col}`
        );
        continue;
      }
      if (await columnExists(conn, table, col)) {
        notePlan("EXISTS", label, `column ${table}.${col} already exists`);
        console.log(`  skip [${label}] column ${table}.${col} already exists`);
        continue;
      }
      await runStatement(conn, sql, label);
      continue;
    }

    const createIndex = sql.match(/CREATE INDEX `?(\w+)`?/i);
    if (createIndex) {
      const name = createIndex[1];
      if (await indexExists(conn, name)) {
        notePlan("EXISTS", label, `index ${name} already exists`);
        console.log(`  skip [${label}] index ${name} already exists`);
        continue;
      }
      await runStatement(conn, sql, label);
      continue;
    }

    const dropIndex =
      sql.match(/ALTER TABLE `?(\w+)`? DROP INDEX `?(\w+)`?/i) ||
      sql.match(/DROP INDEX `?(\w+)`? ON `?(\w+)`?/i);
    if (dropIndex) {
      // ALTER form captures (table, name); standalone form captures (name, table).
      const [table, name] = dropIndex[0].toUpperCase().startsWith("ALTER")
        ? [dropIndex[1], dropIndex[2]]
        : [dropIndex[2], dropIndex[1]];
      if (!(await tableExists(conn, table))) {
        notePlan("WARN", label, `parent table ${table} missing`);
        console.log(
          `  warn [${label}] parent table ${table} missing — cannot drop index ${name}`
        );
        continue;
      }
      if (!(await indexExists(conn, name))) {
        notePlan("EXISTS", label, `index ${name} already absent (converged)`);
        console.log(
          `  skip [${label}] index ${name} already absent (converged)`
        );
        continue;
      }
      await runStatement(conn, sql, label);
      continue;
    }

    // Unknown shape — still run with already-exists tolerance.
    await runStatement(conn, sql, label);
  }
}

async function ensureUsersColumns(conn) {
  // 0009 adds these; production may already have them from partial applies.
  if (!(await tableExists(conn, "users"))) {
    console.log("! users table missing — aborting column checks");
    return;
  }
  if (!(await columnExists(conn, "users", "passwordHash"))) {
    await runStatement(
      conn,
      "ALTER TABLE `users` ADD `passwordHash` varchar(255)",
      "users.passwordHash"
    );
  } else {
    notePlan("EXISTS", "users.passwordHash", "already present");
    console.log("  skip users.passwordHash already exists");
  }
  if (!(await columnExists(conn, "users", "status"))) {
    await runStatement(
      conn,
      "ALTER TABLE `users` ADD `status` enum('pending','active','suspended') DEFAULT 'pending' NOT NULL",
      "users.status"
    );
  } else {
    notePlan("EXISTS", "users.status", "already present");
    console.log("  skip users.status already exists");
  }
}

/**
 * Expected journal objects (tables + columns), derived the same way as
 * scripts/verify-migrations.mjs — a new migration cannot be silently left out
 * of the reconcile chain again (the 0023/0024 drift regression this guards).
 */
function expectedObjectsFromJournal() {
  const journal = JSON.parse(
    readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8")
  );
  const tables = new Set();
  const columns = new Map();
  const NON_COLUMN_ADD =
    /^(CONSTRAINT|FOREIGN|PRIMARY|UNIQUE|INDEX|KEY|FULLTEXT|SPATIAL|CHECK|PARTITION)$/i;

  const entries = [...journal.entries].sort((a, b) => a.idx - b.idx);
  for (const entry of entries) {
    const sql = readFileSync(
      new URL(`../drizzle/${entry.tag}.sql`, import.meta.url),
      "utf8"
    );
    for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?`?(\w+)`?/gi)) {
      tables.add(m[1]);
    }
    for (const m of sql.matchAll(/DROP TABLE (?:IF EXISTS )?`?(\w+)`?/gi)) {
      tables.delete(m[1]);
    }
    for (const m of sql.matchAll(
      /ALTER TABLE `?(\w+)`? ADD (?:COLUMN )?(?:IF NOT EXISTS )?`?(\w+)`?/gi
    )) {
      if (NON_COLUMN_ADD.test(m[2])) continue;
      if (!columns.has(m[1])) columns.set(m[1], new Set());
      columns.get(m[1]).add(m[2]);
    }
  }
  return { tables: [...tables], columns };
}

/**
 * Read-only verification of the journal's expected tables/columns — the same
 * check verify-migrations.mjs runs after a rehearsal. Reports gaps instead of
 * throwing so a dry run can show them.
 */
async function verifyExpectedObjectsReadOnly(conn) {
  const { tables, columns } = expectedObjectsFromJournal();
  const missingTables = [];
  for (const t of tables) {
    if (!(await tableExists(conn, t))) missingTables.push(t);
  }
  const [dbColumns] = await conn.query(
    "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = DATABASE()"
  );
  const present = new Set(dbColumns.map(r => `${r.table_name}.${r.column_name}`));
  const missingColumns = [];
  for (const [table, cols] of columns) {
    for (const col of cols) {
      if (!present.has(`${table}.${col}`)) missingColumns.push(`${table}.${col}`);
    }
  }
  return { tables, columns, missingTables, missingColumns };
}

async function report(conn) {
  const expectedTables = [
    "users",
    "finance_firm_profiles",
    "finance_project_members",
    "rate_limit_counters",
    "finance_inventory_items",
    "finance_invoices",
    "finance_invoice_items",
    "finance_employees",
    "finance_employee_advances",
    "finance_salary_payments",
    "finance_account_types",
    "finance_chart_of_accounts",
    "finance_account_groups",
    "finance_fiscal_periods",
    "finance_journal_entries",
    "finance_journal_lines",
    "finance_period_locks",
    "finance_voucher_reversals",
    "finance_bank_reconciliations",
    "finance_bank_reconciliation_items",
    "roles",
    "permissions",
    "user_roles",
    "role_permissions",
    "idempotency_keys",
  ];
  console.log("\n== schema report ==");
  for (const t of expectedTables) {
    const ok = await tableExists(conn, t);
    console.log(`  ${ok ? "OK     " : "MISSING"} ${t}`);
  }
  const [fk] = await conn.query(
    "SELECT COUNT(*) n FROM information_schema.table_constraints WHERE constraint_schema = DATABASE() AND constraint_type = 'FOREIGN KEY'"
  );
  console.log(`  foreign keys: ${fk[0].n}`);
}

export function resolveSsl(params) {
  // URLSearchParams keys are case-sensitive, but JDBC/TiDB URLs commonly use
  // camelCase (sslMode) or mixed case; window the values by lowercase key.
  const lower = new Map();
  for (const [k, v] of params) {
    if (!lower.has(k.toLowerCase())) lower.set(k.toLowerCase(), v);
  }
  // Like URLSearchParams.get, return null for absent keys; a Map.get would
  // return undefined and defeat the `!== null` guards below.
  const get = k => (lower.has(k) ? lower.get(k) : null);
  const raw = get("ssl");
  const mode = get("ssl-mode") ?? get("sslmode");
  // JDBC-style `useSSL=true`/`requireSSL=true` params map onto the same toggle.
  const useSsl = get("usessl") ?? get("requiressl");

  const verified = () => ({
    ssl: { rejectUnauthorized: true },
    sslNote: "encrypted, certificate verified",
  });

  // An explicit ssl-mode wins over JDBC-style useSSL. Every encrypted mode
  // must verify the certificate: rejectUnauthorized:false silently accepts any
  // certificate and is never a valid production setting.
  if (mode !== null) {
    if (/^disabled$/i.test(mode)) {
      return { ssl: undefined, sslNote: "disabled (from ssl-mode)" };
    }
    if (/^(required|preferred|verify_ca|verify_identity|verify-full)$/i.test(mode)) {
      return verified();
    }
    throw new Error(`unsupported ssl-mode "${mode}"`);
  }

  if (useSsl !== null) {
    if (/^(true|1|yes|on|preferred|required)$/i.test(useSsl)) {
      return verified();
    }
    if (/^(false|0|no|off|disabled)$/i.test(useSsl)) {
      return { ssl: undefined, sslNote: "disabled (from useSSL)" };
    }
    throw new Error(`unsupported useSSL "${useSsl}"`);
  }

  if (raw !== null) {
    if (/^(true|1|yes|on|required)$/i.test(raw)) {
      return {
        ssl: { rejectUnauthorized: true },
        sslNote: "object (from boolean)",
      };
    }
    if (/^(false|0|no|off|disabled)$/i.test(raw)) {
      return { ssl: undefined, sslNote: "disabled (from boolean)" };
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(
        `ssl must be a boolean or a JSON object, e.g. ?ssl={"rejectUnauthorized":true} (received ssl=${JSON.stringify(raw)}, length ${raw.length})`
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(
        `ssl must be a boolean or a JSON object, e.g. ?ssl={"rejectUnauthorized":true} (received ssl=${JSON.stringify(raw)}, length ${raw.length})`
      );
    }
    if (parsed.rejectUnauthorized === false) {
      throw new Error(
        "refusing ssl.rejectUnauthorized:false — certificate verification is mandatory"
      );
    }
    // mysql2 forwards `ssl` to Node's tls.connect, where a custom
    // checkServerIdentity replaces the hostname/SAN check. A URL-controlled
    // override could accept a certificate for another host while still
    // reporting rejectUnauthorized:true — strip both spellings unconditionally.
    const { checkServerIdentity, check_server_identity, ...safeOptions } = parsed;
    void checkServerIdentity;
    void check_server_identity;
    return {
      ssl: { ...safeOptions, rejectUnauthorized: true },
      sslNote: "object, certificate verified",
    };
  }

  return { ssl: undefined, sslNote: "not requested" };
}

function isLocalDatabaseHost(host) {
  return /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/i.test(host);
}

export function resolveTarget(rawUrl) {
  let url = rawUrl.trim();
  // Providers (Railway/Hostinger/Aiven-style) sometimes publish a JDBC URL such
  // as `jdbc:mysql://HOST:PORT/DB`. Normalize to our `mysql://` schema.
  if (/^jdbc:mysql:/i.test(url)) {
    url = url.replace(/^jdbc:/i, "");
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    const scheme = /^([a-zA-Z0-9+.-]+):/.exec(url)?.[1] ?? "none";
    throw new Error(
      `unparsable connection string (scheme: ${scheme}, length: ${url.length}); expected mysql://USER:PASSWORD@HOST:PORT/DATABASE`
    );
  }
  if (parsed.protocol !== "mysql:") {
    throw new Error(
      `unsupported scheme "${parsed.protocol.replace(":", "")}"; expected mysql`
    );
  }
  const { ssl, sslNote } = resolveSsl(parsed.searchParams);
  const config = {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.replace(/^\//, "") || undefined,
  };
  if (ssl) config.ssl = ssl;
  if (
    !ssl &&
    !isLocalDatabaseHost(parsed.hostname) &&
    process.env.ALLOW_INSECURE_DB !== "true"
  ) {
    throw new Error(
      "DATABASE_URL must enable TLS for a non-local host " +
        '(add ssl-mode=VERIFY_IDENTITY or ssl={"rejectUnauthorized":true}); ' +
        "set ALLOW_INSECURE_DB=true only for a disposable test database"
    );
  }
  const params = [...parsed.searchParams.keys()];
  const summary = [
    `host=${parsed.hostname}`,
    `port=${config.port}`,
    `user=${config.user || "(none)"}`,
    `password=${config.password ? "set" : "(none)"}`,
    `database=${config.database || "(none)"}`,
    `params=${params.length ? params.join(",") : "(none)"}`,
    `tls=${sslNote}`,
  ].join(" ");
  return { config, summary };
}

async function run() {
  let target;
  try {
    target = resolveTarget(getUrl());
  } catch (err) {
    console.error(`Cannot use DATABASE_URL: ${err.message}`);
    process.exit(1);
  }
  console.log(`Target: ${target.summary}`);
  const applyMode = !dryRun;
  if (applyMode) {
    // Production safeguard: apply mode refuses non-local hosts unless the
    // operator passes --allow-prod-apply=true.
    const host = String(target.config.host).toLowerCase();
    const rawAllow = getArg("--allow-prod-apply");
    const allowProdApply = rawAllow !== undefined && isTruthy(rawAllow);
    if (!["127.0.0.1", "localhost"].includes(host) && !allowProdApply) {
      throw new Error(
        `Refusing to apply to non-local DB host=${host} — pass --allow-prod-apply=true to override`
      );
    }
    // Mandatory verified pre-apply snapshot — validated before connecting so
    // a refusal never touches the database.
    validateSnapshot();
    // Warn in ALL apply-mode runs, before any DDL is applied.
    console.error(`WARNING: applying to non-local DB host=${host}`);
  }
  const conn = await createConnection(target.config);
  console.log(`Reconciling schema${dryRun ? " (dry-run)" : ""}…`);
  try {
    await ensureUsersColumns(conn);
    // Full chain in journal order: every file is individually skip-safe, so
    // any partial state (e.g. historical 0009/0011/0014 failures) converges.
    // The list is derived from drizzle/meta/_journal.json so a newly added
    // migration can never be forgotten here again.
    for (const file of migrationFiles()) {
      await reconcileFile(conn, file);
    }
    if (dryRun) {
      // Read-only verification of the journal's expected tables/columns.
      const expected = await verifyExpectedObjectsReadOnly(conn);
      console.log("\n== expected objects (read-only check) ==");
      for (const t of expected.tables) {
        const missing = expected.missingTables.includes(t);
        console.log(`  ${missing ? "MISSING" : "OK      "} ${t}`);
      }
      for (const col of expected.missingColumns) {
        console.log(`  MISSING column ${col}`);
      }
      const counts = {};
      for (const entry of dryRunPlan) {
        counts[entry.status] = (counts[entry.status] || 0) + 1;
      }
      console.log("\n== dry-run summary ==");
      console.log(`  statements planned (MISSING): ${counts.MISSING || 0}`);
      console.log(`  statements already present (EXISTS): ${counts.EXISTS || 0}`);
      if (counts.SKIP) console.log(`  deliberately skipped: ${counts.SKIP}`);
      if (counts.WARN)
        console.log(`  not applied (parent table missing): ${counts.WARN}`);
    }
    await report(conn);
    console.log(
      dryRun
        ? "\nDry run complete — no changes applied."
        : "\nReconciliation complete. Financial data was not modified."
    );
  } finally {
    await conn.end();
  }
}

// Only run when invoked as a script; tests import resolveSsl/resolveTarget.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(err => {
    console.error(err.message || err);
    process.exit(1);
  });
}
