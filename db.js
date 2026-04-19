const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, 'recepten.db'));

// Enable WAL mode for better performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ── Schema ──────────────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    google_id TEXT UNIQUE NOT NULL,
    name TEXT,
    email TEXT,
    picture TEXT
  );

  CREATE TABLE IF NOT EXISTS recipes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    base_servings INTEGER NOT NULL DEFAULT 4,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS ingredients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipe_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    amount REAL NOT NULL,
    unit TEXT NOT NULL,
    FOREIGN KEY (recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS menus (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS menu_recipes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    menu_id INTEGER NOT NULL,
    recipe_id INTEGER NOT NULL,
    servings INTEGER NOT NULL DEFAULT 4,
    FOREIGN KEY (menu_id) REFERENCES menus(id) ON DELETE CASCADE,
    FOREIGN KEY (recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
  );
`);

// ── Prepared statements ─────────────────────────────────────────────────────

// Recipes
const stmts = {
  // Users
  findOrCreateUser: db.prepare(`INSERT INTO users (google_id, name, email, picture) VALUES (?, ?, ?, ?)
    ON CONFLICT(google_id) DO UPDATE SET name=excluded.name, email=excluded.email, picture=excluded.picture
    RETURNING *`),
  getUserById: db.prepare('SELECT * FROM users WHERE id = ?'),

  // Recipes (filtered by user_id)
  getAllRecipes: db.prepare('SELECT * FROM recipes WHERE user_id = ? ORDER BY name'),
  getRecipe: db.prepare('SELECT * FROM recipes WHERE id = ? AND user_id = ?'),
  insertRecipe: db.prepare('INSERT INTO recipes (user_id, name, description, base_servings) VALUES (?, ?, ?, ?)'),
  updateRecipe: db.prepare('UPDATE recipes SET name = ?, description = ?, base_servings = ? WHERE id = ? AND user_id = ?'),
  deleteRecipe: db.prepare('DELETE FROM recipes WHERE id = ? AND user_id = ?'),

  // Ingredients
  getIngredients: db.prepare('SELECT * FROM ingredients WHERE recipe_id = ? ORDER BY id'),
  insertIngredient: db.prepare('INSERT INTO ingredients (recipe_id, name, amount, unit) VALUES (?, ?, ?, ?)'),
  deleteIngredientsByRecipe: db.prepare('DELETE FROM ingredients WHERE recipe_id = ?'),

  // Menus (filtered by user_id)
  getAllMenus: db.prepare('SELECT * FROM menus WHERE user_id = ? ORDER BY created_at DESC'),
  getMenu: db.prepare('SELECT * FROM menus WHERE id = ? AND user_id = ?'),
  insertMenu: db.prepare('INSERT INTO menus (user_id, name) VALUES (?, ?)'),
  deleteMenu: db.prepare('DELETE FROM menus WHERE id = ? AND user_id = ?'),

  // Menu recipes
  getMenuRecipes: db.prepare(`
    SELECT mr.id, mr.servings, r.id AS recipe_id, r.name, r.base_servings
    FROM menu_recipes mr
    JOIN recipes r ON r.id = mr.recipe_id
    WHERE mr.menu_id = ?
  `),
  insertMenuRecipe: db.prepare('INSERT INTO menu_recipes (menu_id, recipe_id, servings) VALUES (?, ?, ?)'),
  deleteMenuRecipe: db.prepare('DELETE FROM menu_recipes WHERE id = ?'),
  updateMenuRecipeServings: db.prepare('UPDATE menu_recipes SET servings = ? WHERE id = ?'),

  // Shopping list: get all ingredients for a menu, scaled
  getMenuIngredients: db.prepare(`
    SELECT i.name, i.unit,
           SUM(i.amount * (CAST(mr.servings AS REAL) / r.base_servings)) AS total_amount
    FROM menu_recipes mr
    JOIN recipes r ON r.id = mr.recipe_id
    JOIN ingredients i ON i.recipe_id = r.id
    WHERE mr.menu_id = ?
    GROUP BY LOWER(i.name), LOWER(i.unit)
    ORDER BY i.name
  `),
};

// ── Transaction helpers ─────────────────────────────────────────────────────

const saveRecipeWithIngredients = db.transaction((userId, recipe, ingredients) => {
  const info = stmts.insertRecipe.run(userId, recipe.name, recipe.description, recipe.base_servings);
  const recipeId = info.lastInsertRowid;
  for (const ing of ingredients) {
    stmts.insertIngredient.run(recipeId, ing.name, ing.amount, ing.unit);
  }
  return recipeId;
});

const updateRecipeWithIngredients = db.transaction((id, userId, recipe, ingredients) => {
  stmts.updateRecipe.run(recipe.name, recipe.description, recipe.base_servings, id, userId);
  stmts.deleteIngredientsByRecipe.run(id);
  for (const ing of ingredients) {
    stmts.insertIngredient.run(id, ing.name, ing.amount, ing.unit);
  }
});

module.exports = {
  db,
  stmts,
  saveRecipeWithIngredients,
  updateRecipeWithIngredients,
};
