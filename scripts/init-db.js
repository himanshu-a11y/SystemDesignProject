const fs = require("fs");
const path = require("path");
const { createPostgresRepository, getPool } = require("../src/repository/postgresRepository");
const { ensureInitialAdmin } = require("../src/auth");

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL environment variable is required");
  }

  const schemaPath = path.join(__dirname, "..", "db", "schema.sql");
  const schemaSql = fs.readFileSync(schemaPath, "utf8");
  const pool = getPool(process.env.DATABASE_URL);

  await pool.query(schemaSql);
  console.log("Database schema initialized.");

  const repo = createPostgresRepository(process.env.DATABASE_URL);
  const admin = await ensureInitialAdmin(repo);
  if (admin) {
    console.log(`Admin account ready: ${admin.email}`);
  } else {
    console.log("ADMIN_EMAIL or ADMIN_PASSWORD not set; skipped admin seeding.");
  }

  await pool.end();
}

main().catch((err) => {
  console.error("Database initialization failed:", err);
  process.exit(1);
});
