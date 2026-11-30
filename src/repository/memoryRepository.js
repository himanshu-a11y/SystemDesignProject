const { CATEGORIES, round2 } = require("../utils");

function createMemoryRepository() {
  let expenses = [];
  let nextId = 1;
  const budgets = new Map();
  const admins = new Map();
  let nextAdminId = 1;

  function budgetKey(userId, category) {
    return `${userId}:${category}`;
  }

  async function listExpenses(userId, { category, from, to, sort = "date_desc" } = {}) {
    let result = expenses.filter((e) => {
      if (e.user_id !== userId) return false;
      if (category && e.category !== category) return false;
      if (from && e.date < from) return false;
      if (to && e.date > to) return false;
      return true;
    });

    result = [...result].sort((a, b) => {
      if (sort === "date_asc") {
        return a.date.localeCompare(b.date) || a.id - b.id;
      }
      if (sort === "amount_desc") {
        return b.amount - a.amount || b.id - a.id;
      }
      if (sort === "amount_asc") {
        return a.amount - b.amount || a.id - b.id;
      }
      return b.date.localeCompare(a.date) || b.id - a.id;
    });

    return result.map((e) => ({ ...e }));
  }

  async function getExpenseById(userId, id) {
    const found = expenses.find((e) => e.id === id && e.user_id === userId);
    return found ? { ...found } : null;
  }

  async function createExpense(userId, { title, amount, category, date }) {
    const expense = {
      id: nextId++,
      user_id: userId,
      title,
      amount: round2(amount),
      category,
      date,
      created_at: new Date().toISOString(),
    };
    expenses.push(expense);
    return { ...expense };
  }

  async function updateExpense(userId, id, { title, amount, category, date }) {
    const index = expenses.findIndex((e) => e.id === id && e.user_id === userId);
    if (index === -1) return null;
    const updated = {
      ...expenses[index],
      title,
      amount: round2(amount),
      category,
      date,
    };
    expenses[index] = updated;
    return { ...updated };
  }

  async function deleteExpense(userId, id) {
    const before = expenses.length;
    expenses = expenses.filter((e) => !(e.id === id && e.user_id === userId));
    return expenses.length !== before;
  }

  async function getSummary(userId, { from, to } = {}) {
    const filtered = expenses.filter((e) => {
      if (e.user_id !== userId) return false;
      if (from && e.date < from) return false;
      if (to && e.date > to) return false;
      return true;
    });

    const byCategory = {};
    let total = 0;
    for (const e of filtered) {
      byCategory[e.category] = round2((byCategory[e.category] || 0) + e.amount);
      total = round2(total + e.amount);
    }

    return { total, count: filtered.length, byCategory };
  }

  async function getMonthlySummary(userId) {
    const byMonth = new Map();
    for (const e of expenses) {
      if (e.user_id !== userId) continue;
      const month = e.date.slice(0, 7);
      const entry = byMonth.get(month) || { month, total: 0, count: 0 };
      entry.total = round2(entry.total + e.amount);
      entry.count += 1;
      byMonth.set(month, entry);
    }
    return Array.from(byMonth.values()).sort((a, b) =>
      a.month.localeCompare(b.month)
    );
  }

  async function listBudgets(userId) {
    return CATEGORIES.filter((cat) => budgets.has(budgetKey(userId, cat))).map((cat) => ({
      ...budgets.get(budgetKey(userId, cat)),
    }));
  }

  async function upsertBudget(userId, category, amount) {
    const record = {
      user_id: userId,
      category,
      amount: round2(amount),
      updated_at: new Date().toISOString(),
    };
    budgets.set(budgetKey(userId, category), record);
    return { ...record };
  }

  async function getBudgetStatus(userId, month) {
    const spentByCat = {};
    for (const e of expenses) {
      if (e.user_id === userId && e.date.startsWith(month)) {
        spentByCat[e.category] = round2((spentByCat[e.category] || 0) + e.amount);
      }
    }

    const categories = CATEGORIES.map((cat) => {
      const spent = spentByCat[cat] || 0;
      const budgetRecord = budgets.get(budgetKey(userId, cat));
      const budget = budgetRecord ? budgetRecord.amount : null;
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
    const admin = admins.get(normalized);
    return admin ? { ...admin } : null;
  }

  async function createAdminIfMissing(email, passwordHash) {
    const normalized = String(email || "").trim().toLowerCase();
    if (admins.has(normalized)) {
      return { ...admins.get(normalized) };
    }
    const admin = {
      id: nextAdminId++,
      email: normalized,
      password_hash: passwordHash,
      created_at: new Date().toISOString(),
    };
    admins.set(normalized, admin);
    return { ...admin };
  }

  return {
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

module.exports = { createMemoryRepository };
