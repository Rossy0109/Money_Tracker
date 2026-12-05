import { defineConfig } from "drizzle-kit";
import { parseDatabaseUrl } from "./server/_core/dbConnection";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required to run drizzle commands");
}

// Drizzle-kit's raw `url` credential path hands the connection string to
// mysql2's URI parser, which can drop TLS options (and mangle unencoded JSON).
// Reuse the application parser so `drizzle-kit migrate` follows the same
// certificate-verifying policy as the server and the reconciler.
const credentials = parseDatabaseUrl(connectionString);

export default defineConfig({
  schema: "./drizzle/schema.ts",
  out: "./drizzle",
  dialect: "mysql",
  dbCredentials: {
    host: credentials.host,
    port: credentials.port,
    user: credentials.user,
    password: credentials.password,
    database: credentials.database ?? "",
    ...(credentials.ssl ? { ssl: credentials.ssl } : {}),
  },
});
