const { createApp, createDefaultRepository } = require("./app");
const { ensureInitialAdmin } = require("./auth");

const PORT = process.env.PORT || 3000;
const repo = createDefaultRepository();
const app = createApp(repo);

ensureInitialAdmin(repo).catch((err) => {
  console.error("Failed to seed initial admin:", err.message);
});

app.listen(PORT, () => console.log(`Running on port ${PORT}`));
