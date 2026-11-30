const { Pool } = require("pg");
const { CATEGORIES, round2 } = require("../utils");

let pool;

function getPool(connectionString) {
  if (!pool) {
    const connStr = connectionString || process.env.DATABASE_URL;
    const useSsl =
      typeof connStr === "string" &&
      (connStr.includes("neon.tech") || connStr.includes("sslmode=require"));

    pool = new Pool({
      connectionString: connStr,
      max: 3,
      ssl: useSsl ? { rejectUnauthorized: false } : false,
    });
  }
  return pool;
}

const SORT_CLAUSES = {
  date_desc: "ORDER BY date DESC, id DESC",
  date_asc: "ORDER BY date ASC, id ASC",
  amount_desc: "ORDER BY amount DESC, id DESC",
  amount_asc: "ORDER BY amount ASC, id ASC",
};

function formatExpenseRow(row) {
  return {
    id: Number(row.id),
    title: row.title,
    amount: round2(Number(row.amount)),
    category: row.category,
    date: row.date,
    created_at:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

function formatBudgetRow(row) {
  return {
    category: row.category,
    amount: round2(Number(row.amount)),
    updated_at:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at),
  };
}

function buildWhere({ userId, category, from, to }) {
  const conditions = ["user_id = $1"];
  const params = [userId];

  if (category) {
    params.push(category);
    conditions.push(`category = $${params.length}`);
  }
  if (from) {
    params.push(from);
    conditions.push(`date >= $${params.length}`);
  }
  if (to) {
    params.push(to);
    conditions.push(`date <= $${params.length}`);
  }

  return { whereSql: `WHERE ${conditions.join(" AND ")}`, params };
}

function createPostgresRepository(connectionString) {
  const db = getPool(connectionString);
  let schemaPromise = null;

  async function initSchema() {
    if (!schemaPromise) {
      schemaPromise = db
        .query(
          `CREATE TABLE IF NOT EXISTS admins (
             id SERIAL PRIMARY KEY,
             email TEXT NOT NULL UNIQUE,
             password_hash TEXT NOT NULL,
             created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
           );
           CREATE TABLE IF NOT EXISTS expenses (
             id SERIAL PRIMARY KEY,
             user_id INTEGER REFERENCES admins(id) ON DELETE CASCADE,
             title TEXT NOT NULL,
             amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
             category TEXT NOT NULL CHECK (category IN ('Food', 'Travel', 'Study', 'Shopping', 'Other')),
             date DATE NOT NULL DEFAULT CURRENT_DATE,
             created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
           );
           CREATE TABLE IF NOT EXISTS budgets (
             user_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
             category TEXT NOT NULL CHECK (category IN ('Food', 'Travel', 'Study', 'Shopping', 'Other')),
             amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
             updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
             PRIMARY KEY (user_id, category)
           );
           ALTER TABLE expenses ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES admins(id) ON DELETE CASCADE;
           ALTER TABLE budgets ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES admins(id) ON DELETE CASCADE;
           CREATE INDEX IF NOT EXISTS idx_expenses_user_id ON expenses (user_id);
           CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses (date);
           CREATE INDEX IF NOT EXISTS idx_expenses_category ON expenses (category);
           DO $$
           DECLARE
             first_admin_id INTEGER;
             pk_cols INTEGER;
           BEGIN
             SELECT id INTO first_admin_id FROM admins ORDER BY id ASC LIMIT 1;
             IF first_admin_id IS NOT NULL THEN
               UPDATE expenses SET user_id = first_admin_id WHERE user_id IS NULL;
               UPDATE budgets SET user_id = first_admin_id WHERE user_id IS NULL;
             ELSE
               DELETE FROM budgets WHERE user_id IS NULL;
             END IF;
             SELECT array_length(conkey, 1) INTO pk_cols
             FROM pg_constraint
             WHERE conrelid = 'budgets'::regclass AND contype = 'p';
             IF pk_cols = 1 THEN
               ALTER TABLE budgets DROP CONSTRAINT budgets_pkey;
               ALTER TABLE budgets ALTER COLUMN user_id SET NOT NULL;
               ALTER TABLE budgets ADD PRIMARY KEY (user_id, category);
             END IF;
           END $$;`
        )
        .catch((err) => {
          schemaPromise = null;
          throw err;
        });
    }
    return schemaPromise;
  }

  async function listExpenses(userId, { category, from, to, sort = "date_desc" } = {}) {
    const { whereSql, params } = buildWhere({ userId, category, from, to });
    const orderBy = SORT_CLAUSES[sort] || SORT_CLAUSES.date_desc;
    const sql = `
      SELECT id, title, amount, category, TO_CHAR(date, 'YYYY-MM-DD') AS date, created_at
      FROM expenses
      ${whereSql}
      ${orderBy}
    `;
    const { rows } = await db.query(sql, params);
    return rows.map(formatExpenseRow);
  }

  async function getExpenseById(userId, id) {
    const { rows } = await db.query(
      `SELECT id, title, amount, category, TO_CHAR(date, 'YYYY-MM-DD') AS date, created_at
       FROM expenses
       WHERE id = $1 AND user_id = $2`,
      [id, userId]
    );
    return rows[0] ? formatExpenseRow(rows[0]) : null;
  }

  async function createExpense(userId, { title, amount, category, date }) {
    const { rows } = await db.query(
      `INSERT INTO expenses (user_id, title, amount, category, date)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, title, amount, category, TO_CHAR(date, 'YYYY-MM-DD') AS date, created_at`,
      [userId, title, round2(amount), category, date]
    );
    return formatExpenseRow(rows[0]);
  }

  async function updateExpense(userId, id, { title, amount, category, date }) {
    const { rows } = await db.query(
      `UPDATE expenses
       SET title = $1, amount = $2, category = $3, date = $4
       WHERE id = $5 AND user_id = $6
       RETURNING id, title, amount, category, TO_CHAR(date, 'YYYY-MM-DD') AS date, created_at`,
      [title, round2(amount), category, date, id, userId]
    );
    return rows[0] ? formatExpenseRow(rows[0]) : null;
  }

  async function deleteExpense(userId, id) {
    const result = await db.query(
      "DELETE FROM expenses WHERE id = $1 AND user_id = $2",
      [id, userId]
    );
    return result.rowCount > 0;
  }

  async function getSummary(userId, { from, to } = {}) {
    const { whereSql, params } = buildWhere({ userId, from, to });
    const { rows } = await db.query(
      `SELECT category, SUM(amount) AS total, COUNT(*)::int AS count
       FROM expenses
       ${whereSql}
       GROUP BY category`,
      params
    );

    const byCategory = {};
    let total = 0;
    let count = 0;

    for (const row of rows) {
      const catTotal = round2(Number(row.total));
      byCategory[row.category] = catTotal;
      total = round2(total + catTotal);
      count += Number(row.count);
    }

    return { total, count, byCategory };
  }

  async function getMonthlySummary(userId) {
    const { rows } = await db.query(
      `SELECT TO_CHAR(date, 'YYYY-MM') AS month, SUM(amount) AS total, COUNT(*)::int AS count
       FROM expenses
       WHERE user_id = $1
       GROUP BY TO_CHAR(date, 'YYYY-MM')
       ORDER BY month ASC`,
      [userId]
    );

    return rows.map((row) => ({
      month: row.month,
      total: round2(Number(row.total)),
      count: Number(row.count),
    }));
  }

  async function listBudgets(userId) {
    const { rows } = await db.query(
      "SELECT category, amount, updated_at FROM budgets WHERE user_id = $1",
      [userId]
    );
    const formatted = rows.map(formatBudgetRow);
    return formatted.sort(
      (a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category)
    );
  }

  async function upsertBudget(userId, category, amount) {
    const { rows } = await db.query(
      `INSERT INTO budgets (user_id, category, amount, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (user_id, category)
       DO UPDATE SET amount = EXCLUDED.amount, updated_at = NOW()
       RETURNING category, amount, updated_at`,
      [userId, category, round2(amount)]
    );
    return formatBudgetRow(rows[0]);
  }

  async function getBudgetStatus(userId, month) {
    const [spentRes, budgetRes] = await Promise.all([
      db.query(
        `SELECT category, SUM(amount) AS spent
         FROM expenses
         WHERE user_id = $1 AND TO_CHAR(date, 'YYYY-MM') = $2
         GROUP BY category`,
        [userId, month]
      ),
      db.query("SELECT category, amount FROM budgets WHERE user_id = $1", [userId]),
    ]);

    const spentByCat = {};
    for (const row of spentRes.rows) {
      spentByCat[row.category] = round2(Number(row.spent));
    }

    const budgetByCat = new Map();
    for (const row of budgetRes.rows) {
      budgetByCat.set(row.category, round2(Number(row.amount)));
    }

    const categories = CATEGORIES.map((cat) => {
      const spent = spentByCat[cat] || 0;
      const budget = budgetByCat.has(cat) ? budgetByCat.get(cat) : null;
      const remaining = budget === null ? null : round2(budget - spent);
      const overBudget = budget === null ? false : spent > budget;
      return {
        category: cat,
        spent,
        budget,
        remaining,
        overBudget,
      };
    });

    return { month, categories };
  }

  async function findAdminByEmail(email) {
    const normalized = String(email || "").trim().toLowerCase();
    const { rows } = await db.query(
      "SELECT id, email, password_hash, created_at FROM admins WHERE email = $1",
      [normalized]
    );
    return rows[0] ? { ...rows[0], id: Number(rows[0].id) } : null;
  }

  async function createAdminIfMissing(email, passwordHash) {
    const normalized = String(email || "").trim().toLowerCase();
    const { rows } = await db.query(
      `INSERT INTO admins (email, password_hash)
       VALUES ($1, $2)
       ON CONFLICT (email) DO NOTHING
       RETURNING id, email, password_hash, created_at`,
      [normalized, passwordHash]
    );
    if (rows[0]) {
      return { ...rows[0], id: Number(rows[0].id) };
    }
    return findAdminByEmail(normalized);
  }

  return {
    initSchema,
    listExpenses,
    getExpenseById,
    createExpense,
    updateExpense,
    deleteExpense,
    getSummary,
    getMonthlySummary,
    listBudgets,
    upsertBudget,
    getBudgetStatus,
    findAdminByEmail,
    createAdminIfMissing,
  };
}

module.exports = { createPostgresRepository, getPool };
