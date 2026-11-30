const express = require("express");
const path = require("path");
const {
  CATEGORIES,
  VALID_SORTS,
  round2,
  todayISO,
  currentMonthISO,
  isValidISODate,
  expensesToCsv,
} = require("./utils");
const { createMemoryRepository } = require("./repository/memoryRepository");
const { createPostgresRepository } = require("./repository/postgresRepository");
const {
  isProduction,
  hashPassword,
  verifyPassword,
  createSessionToken,
  getAuthenticatedAdmin,
  isHttpsRequest,
  serializeSessionCookie,
  serializeClearSessionCookie,
  ensureInitialAdmin,
} = require("./auth");

function createDefaultRepository() {
  if (process.env.DATABASE_URL) {
    return createPostgresRepository(process.env.DATABASE_URL);
  }
  if (isProduction()) {
    throw new Error("DATABASE_URL environment variable is required in production");
  }
  return createMemoryRepository();
}

function parseOptionalString(value) {
  if (value === undefined || value === null) return undefined;
  const trimmed = String(value).trim();
  return trimmed === "" ? undefined : trimmed;
}

function parseExpenseFilters(query = {}) {
  const category = parseOptionalString(query.category);
  if (category && !CATEGORIES.includes(category)) {
    return { error: "invalid category" };
  }

  const from = parseOptionalString(query.from);
  if (from && !isValidISODate(from)) {
    return { error: "invalid from date" };
  }

  const to = parseOptionalString(query.to);
  if (to && !isValidISODate(to)) {
    return { error: "invalid to date" };
  }

  const sort = parseOptionalString(query.sort) || "date_desc";
  if (!VALID_SORTS.includes(sort)) {
    return { error: "invalid sort" };
  }

  return { filters: { category, from, to, sort } };
}

function validateExpenseBody(body, existing = null) {
  const data = body || {};
  const title = String(data.title || "").trim();
  if (!title) {
    return { error: "title is required" };
  }

  const amount = Number(data.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { error: "amount must be a number greater than 0" };
  }

  const rawCategory = parseOptionalString(data.category);
  const category = rawCategory || (existing ? existing.category : "Other");
  if (!CATEGORIES.includes(category)) {
    return { error: "invalid category" };
  }

  const rawDate = parseOptionalString(data.date);
  let date;
  if (!rawDate) {
    date = existing ? existing.date : todayISO();
  } else {
    if (!isValidISODate(rawDate)) {
      return { error: "invalid date" };
    }
    date = rawDate;
  }

  return {
    value: {
      title,
      amount: round2(amount),
      category,
      date,
    },
  };
}

function createApp(repo = createDefaultRepository()) {
  const app = express();
  const publicDir = path.join(__dirname, "..", "public");
  app.use(express.json());

  app.get("/health", (req, res) => {
    res.json({ status: "ok" });
  });

  app.get(["/login", "/login.html"], (req, res) => {
    if (getAuthenticatedAdmin(req)) {
      return res.redirect("/");
    }
    return res.sendFile(path.join(publicDir, "login.html"));
  });

  app.post("/api/auth/login", async (req, res) => {
    const body = req.body || {};
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");

    if (!email || !password) {
      return res.status(400).json({ error: "email and password are required" });
    }

    await ensureInitialAdmin(repo);
    const admin = await repo.findAdminByEmail(email);
    const valid = admin ? await verifyPassword(password, admin.password_hash) : false;
    if (!valid) {
      return res.status(401).json({ error: "invalid email or password" });
    }

    const token = createSessionToken({ id: admin.id, email: admin.email });
    res.setHeader(
      "Set-Cookie",
      serializeSessionCookie(token, { secure: isHttpsRequest(req) })
    );
    return res.json({ ok: true, id: admin.id, email: admin.email });
  });

  app.post("/api/auth/register", async (req, res) => {
    const body = req.body || {};
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: "valid email address is required" });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: "password must be at least 8 characters" });
    }

    if (typeof repo.initSchema === "function") {
      await repo.initSchema();
    }
    const existing = await repo.findAdminByEmail(email);
    if (existing) {
      return res.status(409).json({ error: "an account with this email already exists" });
    }

    const passwordHash = await hashPassword(password);
    const admin = await repo.createAdminIfMissing(email, passwordHash);
    const token = createSessionToken({ id: admin.id, email: admin.email });
    res.setHeader(
      "Set-Cookie",
      serializeSessionCookie(token, { secure: isHttpsRequest(req) })
    );
    return res.status(201).json({ ok: true, id: admin.id, email: admin.email });
  });

  app.post("/api/auth/logout", (req, res) => {
    res.setHeader(
      "Set-Cookie",
      serializeClearSessionCookie(isHttpsRequest(req))
    );
    return res.json({ ok: true });
  });

  app.get("/api/auth/me", async (req, res) => {
    const session = getAuthenticatedAdmin(req);
    if (!session) {
      return res.status(401).json({ error: "unauthorized" });
    }
    if (typeof repo.initSchema === "function") {
      await repo.initSchema();
    }
    const user = await repo.findAdminByEmail(session.email);
    if (!user || user.id !== session.id) {
      return res.status(401).json({ error: "unauthorized" });
    }
    return res.json({ authenticated: true, id: user.id, email: user.email });
  });

  app.get(["/", "/index.html"], (req, res) => {
    if (!getAuthenticatedAdmin(req)) {
      return res.redirect("/login");
    }
    return res.sendFile(path.join(publicDir, "index.html"));
  });

  app.use(express.static(publicDir, { index: false }));

  app.use("/api", async (req, res, next) => {
    const session = getAuthenticatedAdmin(req);
    if (!session) {
      return res.status(401).json({ error: "unauthorized" });
    }
    if (typeof repo.initSchema === "function") {
      await repo.initSchema();
    }
    const user = await repo.findAdminByEmail(session.email);
    if (!user || user.id !== session.id) {
      return res.status(401).json({ error: "unauthorized" });
    }
    req.user = { id: user.id, email: user.email };
    return next();
  });

  app.get("/api/expenses", async (req, res) => {
    const { error, filters } = parseExpenseFilters(req.query);
    if (error) return res.status(400).json({ error });

    const expenses = await repo.listExpenses(req.user.id, filters);
    res.json(expenses);
  });

  app.post("/api/expenses", async (req, res) => {
    const { error, value } = validateExpenseBody(req.body);
    if (error) return res.status(400).json({ error });

    const expense = await repo.createExpense(req.user.id, value);
    res.status(201).json(expense);
  });

  app.put("/api/expenses/:id", async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "invalid expense id" });
    }

    const existing = await repo.getExpenseById(req.user.id, id);
    if (!existing) {
      return res.status(404).json({ error: "expense not found" });
    }

    const { error, value } = validateExpenseBody(req.body, existing);
    if (error) return res.status(400).json({ error });

    const updated = await repo.updateExpense(req.user.id, id, value);
    res.json(updated);
  });

  app.delete("/api/expenses/:id", async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "invalid expense id" });
    }

    const deleted = await repo.deleteExpense(req.user.id, id);
    if (!deleted) {
      return res.status(404).json({ error: "expense not found" });
    }

    res.status(204).send();
  });

  app.get("/api/summary", async (req, res) => {
    const { error, filters } = parseExpenseFilters({
      from: req.query.from,
      to: req.query.to,
    });
    if (error) return res.status(400).json({ error });

    const summary = await repo.getSummary(req.user.id, {
      from: filters.from,
      to: filters.to,
    });
    res.json(summary);
  });

  app.get("/api/summary/monthly", async (req, res) => {
    const monthly = await repo.getMonthlySummary(req.user.id);
    res.json(monthly);
  });

  app.get("/api/budgets", async (req, res) => {
    const budgets = await repo.listBudgets(req.user.id);
    res.json(budgets);
  });

  app.get("/api/budgets/status", async (req, res) => {
    const status = await repo.getBudgetStatus(req.user.id, currentMonthISO());
    res.json(status);
  });

  app.put("/api/budgets/:category", async (req, res) => {
    const category = req.params.category;
    if (!CATEGORIES.includes(category)) {
      return res.status(400).json({ error: "invalid category" });
    }

    const body = req.body || {};
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount < 0) {
      return res
        .status(400)
        .json({ error: "amount must be a number greater than or equal to 0" });
    }

    const budget = await repo.upsertBudget(req.user.id, category, round2(amount));
    res.json(budget);
  });

  app.get("/api/export.csv", async (req, res) => {
    const { error, filters } = parseExpenseFilters(req.query);
    if (error) return res.status(400).json({ error });

    const expenses = await repo.listExpenses(req.user.id, filters);
    const csv = expensesToCsv(expenses);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="expenses.csv"');
    res.status(200).send(csv);
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) {
      return next(err);
    }
    if (err && err.type === "entity.parse.failed") {
      return res.status(400).json({ error: "invalid JSON body" });
    }
    console.error(err);
    res.status(500).json({ error: "internal server error" });
  });

  return app;
}

const defaultApp = createApp();
defaultApp.createApp = createApp;
defaultApp.createDefaultRepository = createDefaultRepository;

module.exports = defaultApp;
