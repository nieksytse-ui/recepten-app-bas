require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const session = require('express-session');
const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const { stmts, saveRecipeWithIngredients, updateRecipeWithIngredients } = require('./db');
const { fetchPricesForList } = require('./prices');

const app = express();
const PORT = process.env.PORT || 3000;

// ── Session + Passport ──────────────────────────────────────────────────────

app.use(session({
  secret: process.env.SESSION_SECRET || 'recepten-geheim',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 30 * 24 * 60 * 60 * 1000 } // 30 dagen
}));

app.use(passport.initialize());
app.use(passport.session());

passport.use(new GoogleStrategy({
  clientID: process.env.GOOGLE_CLIENT_ID,
  clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  callbackURL: '/auth/google/callback',
}, (accessToken, refreshToken, profile, done) => {
  const user = stmts.findOrCreateUser.get(
    profile.id,
    profile.displayName,
    profile.emails?.[0]?.value || '',
    profile.photos?.[0]?.value || ''
  );
  done(null, user);
}));

passport.serializeUser((user, done) => done(null, user.id));
passport.deserializeUser((id, done) => {
  const user = stmts.getUserById.get(id);
  done(null, user || false);
});

app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// ── Auth routes ─────────────────────────────────────────────────────────────

app.get('/auth/google', passport.authenticate('google', { scope: ['profile', 'email'] }));

app.get('/auth/google/callback',
  passport.authenticate('google', { failureRedirect: '/login' }),
  (req, res) => res.redirect('/recipes')
);

app.get('/logout', (req, res) => {
  req.logout(() => res.redirect('/login'));
});

// ── Auth middleware ──────────────────────────────────────────────────────────

function ensureAuth(req, res, next) {
  if (req.isAuthenticated()) return next();
  if (req.headers['hx-request']) {
    res.header('HX-Redirect', '/login');
    return res.send('');
  }
  res.redirect('/login');
}

// ── Template helper ─────────────────────────────────────────────────────────

function readView(name) {
  return fs.readFileSync(path.join(__dirname, 'views', name), 'utf-8');
}

function layout(title, bodyHtml, user) {
  let html = readView('layout.html')
    .replace('{{title}}', title)
    .replace('{{body}}', bodyHtml);

  if (user) {
    html = html.replace('{{user_nav}}', `
      <span class="user-info">
        ${user.picture ? `<img src="${escHtml(user.picture)}" alt="" class="avatar">` : ''}
        <span class="user-name">${escHtml(user.name)}</span>
      </span>
      <a href="/logout" class="nav-link">Uitloggen</a>
    `);
  } else {
    html = html.replace('{{user_nav}}', '<a href="/login" class="nav-link">Inloggen</a>');
  }
  return html;
}

function escHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ── Format helpers ──────────────────────────────────────────────────────────

function formatAmount(n) {
  if (n == null) return '';
  const rounded = Math.round(n * 100) / 100;
  return rounded % 1 === 0 ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

// ── LOGIN PAGE ──────────────────────────────────────────────────────────────

app.get('/login', (req, res) => {
  if (req.isAuthenticated()) return res.redirect('/recipes');
  const html = `
    <div class="login-page">
      <h1>🍳 Recepten App</h1>
      <p>Log in om je recepten, menu's en boodschappenlijsten te beheren.</p>
      <a href="/auth/google" class="btn google-btn">
        <svg width="18" height="18" viewBox="0 0 18 18" style="vertical-align:middle;margin-right:8px"><path fill="#4285F4" d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615Z"/><path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18Z"/><path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.997 8.997 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332Z"/><path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 6.29C4.672 4.163 6.656 2.58 9 2.58Z"/></svg>
        Inloggen met Google
      </a>
    </div>`;
  res.send(layout('Inloggen', html, null));
});

// ── RECIPE ROUTES ───────────────────────────────────────────────────────────

app.get('/', (_req, res) => res.redirect('/recipes'));

app.get('/recipes', ensureAuth, (req, res) => {
  const userId = req.user.id;
  const recipes = stmts.getAllRecipes.all(userId);
  const isHtmx = req.headers['hx-request'];

  let html = `<h1>Recepten</h1>
    <a href="/recipes/new" class="btn" hx-get="/recipes/new" hx-target="#main" hx-push-url="true">+ Nieuw recept</a>
    <ul class="recipe-list">
      ${recipes.map(r => `
        <li>
          <a href="/recipes/${r.id}" hx-get="/recipes/${r.id}" hx-target="#main" hx-push-url="true">
            ${escHtml(r.name)}
          </a>
          <small>${r.base_servings} personen</small>
        </li>
      `).join('')}
      ${recipes.length === 0 ? '<li class="empty">Nog geen recepten. Maak er een aan!</li>' : ''}
    </ul>`;

  if (isHtmx) return res.send(html);
  res.send(layout('Recepten', html, req.user));
});

app.get('/recipes/new', ensureAuth, (req, res) => {
  const html = recipeForm({}, []);
  if (req.headers['hx-request']) return res.send(html);
  res.send(layout('Nieuw recept', html, req.user));
});

app.post('/recipes', ensureAuth, (req, res) => {
  const userId = req.user.id;
  const { name, description, base_servings } = req.body;
  const ingredients = parseIngredients(req.body);
  const id = saveRecipeWithIngredients(
    userId,
    { name, description, base_servings: parseInt(base_servings) || 4 },
    ingredients
  );
  if (req.headers['hx-request']) {
    res.header('HX-Redirect', `/recipes/${id}`);
    return res.send('');
  }
  res.redirect(303, `/recipes/${id}`);
});

app.get('/recipes/:id', ensureAuth, (req, res) => {
  const userId = req.user.id;
  const recipe = stmts.getRecipe.get(req.params.id, userId);
  if (!recipe) return res.status(404).send('<p>Recept niet gevonden.</p>');

  const servings = parseInt(req.query.servings) || recipe.base_servings;
  const ingredients = stmts.getIngredients.all(recipe.id);
  const scale = servings / recipe.base_servings;

  const isHtmx = req.headers['hx-request'];
  const onlyIngredients = req.query.partial === 'ingredients';

  const ingredientsHtml = `
    <ul class="ingredients-list" id="ingredients-list">
      ${ingredients.map(i => `
        <li><strong>${formatAmount(i.amount * scale)}</strong> ${escHtml(i.unit)} ${escHtml(i.name)}</li>
      `).join('')}
    </ul>`;

  if (onlyIngredients && isHtmx) return res.send(ingredientsHtml);

  const html = `
    <a href="/recipes" hx-get="/recipes" hx-target="#main" hx-push-url="true" class="back-link">← Terug</a>
    <article class="recipe-detail">
      <h1>${escHtml(recipe.name)}</h1>
      <p class="description">${escHtml(recipe.description)}</p>

      <div class="servings-control">
        <label for="servings">Aantal personen:</label>
        <input type="number" id="servings" name="servings" value="${servings}" min="1" max="100"
               hx-get="/recipes/${recipe.id}?partial=ingredients"
               hx-target="#ingredients-list"
               hx-swap="outerHTML"
               hx-include="this"
               hx-trigger="change, keyup changed delay:300ms">
        <small>(basis: ${recipe.base_servings})</small>
      </div>

      <h2>Ingrediënten</h2>
      ${ingredientsHtml}

      <div class="recipe-actions">
        <a href="/recipes/${recipe.id}/edit" hx-get="/recipes/${recipe.id}/edit" hx-target="#main" hx-push-url="true" class="btn">Bewerken</a>
        <button hx-delete="/recipes/${recipe.id}" hx-target="#main" hx-push-url="/recipes" hx-confirm="Weet je zeker dat je dit recept wilt verwijderen?" class="btn btn-danger">Verwijderen</button>
      </div>
    </article>`;

  if (isHtmx) return res.send(html);
  res.send(layout(recipe.name, html, req.user));
});

app.get('/recipes/:id/edit', ensureAuth, (req, res) => {
  const recipe = stmts.getRecipe.get(req.params.id, req.user.id);
  if (!recipe) return res.status(404).send('<p>Recept niet gevonden.</p>');
  const ingredients = stmts.getIngredients.all(recipe.id);

  const html = recipeForm(recipe, ingredients);
  if (req.headers['hx-request']) return res.send(html);
  res.send(layout(`Bewerk: ${recipe.name}`, html, req.user));
});

app.post('/recipes/:id', ensureAuth, (req, res) => {
  const id = parseInt(req.params.id);
  const userId = req.user.id;
  const { name, description, base_servings } = req.body;
  const ingredients = parseIngredients(req.body);
  updateRecipeWithIngredients(id, userId, { name, description, base_servings: parseInt(base_servings) || 4 }, ingredients);
  if (req.headers['hx-request']) {
    res.header('HX-Redirect', `/recipes/${id}`);
    return res.send('');
  }
  res.redirect(303, `/recipes/${id}`);
});

app.delete('/recipes/:id', ensureAuth, (req, res) => {
  const userId = req.user.id;
  stmts.deleteRecipe.run(req.params.id, userId);
  const recipes = stmts.getAllRecipes.all(userId);
  let html = `<h1>Recepten</h1>
    <a href="/recipes/new" class="btn" hx-get="/recipes/new" hx-target="#main" hx-push-url="true">+ Nieuw recept</a>
    <ul class="recipe-list">
      ${recipes.map(r => `
        <li>
          <a href="/recipes/${r.id}" hx-get="/recipes/${r.id}" hx-target="#main" hx-push-url="true">
            ${escHtml(r.name)}
          </a>
          <small>${r.base_servings} personen</small>
        </li>
      `).join('')}
      ${recipes.length === 0 ? '<li class="empty">Nog geen recepten.</li>' : ''}
    </ul>`;
  res.send(html);
});

// ── MENU ROUTES ─────────────────────────────────────────────────────────────

app.get('/menus', ensureAuth, (req, res) => {
  const userId = req.user.id;
  const menus = stmts.getAllMenus.all(userId);
  const isHtmx = req.headers['hx-request'];

  let html = `<h1>Menu's</h1>
    <a href="/menus/new" hx-get="/menus/new" hx-target="#main" hx-push-url="true" class="btn">+ Nieuw menu</a>
    <ul class="menu-list">
      ${menus.map(m => `
        <li>
          <a href="/menus/${m.id}" hx-get="/menus/${m.id}" hx-target="#main" hx-push-url="true">
            ${escHtml(m.name)}
          </a>
          <small>${m.created_at}</small>
        </li>
      `).join('')}
      ${menus.length === 0 ? '<li class="empty">Nog geen menu\'s.</li>' : ''}
    </ul>`;

  if (isHtmx) return res.send(html);
  res.send(layout("Menu's", html, req.user));
});

app.get('/menus/new', ensureAuth, (req, res) => {
  const recipes = stmts.getAllRecipes.all(req.user.id);
  const isHtmx = req.headers['hx-request'];

  let html = `
    <a href="/menus" hx-get="/menus" hx-target="#main" hx-push-url="true" class="back-link">← Terug</a>
    <h1>Nieuw menu</h1>
    <form method="post" action="/menus" hx-post="/menus" hx-target="#main">
      <div class="form-group">
        <label for="menu-name">Naam</label>
        <input type="text" id="menu-name" name="name" required placeholder="Bijv. Weekmenu week 16">
      </div>

      <h2>Kies recepten</h2>
      ${recipes.length === 0 ? '<p>Maak eerst recepten aan.</p>' : ''}
      <div class="menu-recipe-select">
        ${recipes.map(r => `
          <label class="recipe-checkbox">
            <input type="checkbox" name="recipe_${r.id}" value="1">
            ${escHtml(r.name)}
            <input type="number" name="servings_${r.id}" value="${r.base_servings}" min="1" class="servings-input" placeholder="personen">
          </label>
        `).join('')}
      </div>

      <button type="submit" class="btn">Menu opslaan</button>
    </form>`;

  if (isHtmx) return res.send(html);
  res.send(layout('Nieuw menu', html, req.user));
});

app.post('/menus', ensureAuth, (req, res) => {
  const userId = req.user.id;
  const { name } = req.body;
  const info = stmts.insertMenu.run(userId, name || 'Naamloos menu');
  const menuId = info.lastInsertRowid;

  const recipes = stmts.getAllRecipes.all(userId);
  for (const r of recipes) {
    if (req.body[`recipe_${r.id}`]) {
      const servings = parseInt(req.body[`servings_${r.id}`]) || r.base_servings;
      stmts.insertMenuRecipe.run(menuId, r.id, servings);
    }
  }

  if (req.headers['hx-request']) {
    res.header('HX-Redirect', `/menus/${menuId}`);
    return res.send('');
  }
  res.redirect(303, `/menus/${menuId}`);
});

app.get('/menus/:id', ensureAuth, (req, res) => {
  const menu = stmts.getMenu.get(req.params.id, req.user.id);
  if (!menu) return res.status(404).send('<p>Menu niet gevonden.</p>');
  const menuRecipes = stmts.getMenuRecipes.all(menu.id);
  const isHtmx = req.headers['hx-request'];

  let html = `
    <a href="/menus" hx-get="/menus" hx-target="#main" hx-push-url="true" class="back-link">← Terug</a>
    <article class="menu-detail">
      <h1>${escHtml(menu.name)}</h1>
      <p class="meta">Aangemaakt: ${menu.created_at}</p>

      <h2>Recepten in dit menu</h2>
      <ul class="menu-recipes-list">
        ${menuRecipes.map(mr => `
          <li>
            <a href="/recipes/${mr.recipe_id}" hx-get="/recipes/${mr.recipe_id}" hx-target="#main" hx-push-url="true">
              ${escHtml(mr.name)}
            </a>
            – ${mr.servings} personen
          </li>
        `).join('')}
        ${menuRecipes.length === 0 ? '<li class="empty">Geen recepten in dit menu.</li>' : ''}
      </ul>

      <div class="menu-actions">
        <a href="/menus/${menu.id}/shopping-list" hx-get="/menus/${menu.id}/shopping-list" hx-target="#main" hx-push-url="true" class="btn">🛒 Boodschappenlijst</a>
        <button hx-delete="/menus/${menu.id}" hx-target="#main" hx-push-url="/menus" hx-confirm="Weet je zeker dat je dit menu wilt verwijderen?" class="btn btn-danger">Verwijderen</button>
      </div>
    </article>`;

  if (isHtmx) return res.send(html);
  res.send(layout(menu.name, html, req.user));
});

app.delete('/menus/:id', ensureAuth, (req, res) => {
  const userId = req.user.id;
  stmts.deleteMenu.run(req.params.id, userId);
  const menus = stmts.getAllMenus.all(userId);
  let html = `<h1>Menu's</h1>
    <a href="/menus/new" hx-get="/menus/new" hx-target="#main" hx-push-url="true" class="btn">+ Nieuw menu</a>
    <ul class="menu-list">
      ${menus.map(m => `
        <li>
          <a href="/menus/${m.id}" hx-get="/menus/${m.id}" hx-target="#main" hx-push-url="true">${escHtml(m.name)}</a>
          <small>${m.created_at}</small>
        </li>
      `).join('')}
      ${menus.length === 0 ? '<li class="empty">Nog geen menu\'s.</li>' : ''}
    </ul>`;
  res.send(html);
});

// ── SHOPPING LIST ───────────────────────────────────────────────────────────

app.get('/menus/:id/shopping-list', ensureAuth, (req, res) => {
  const menu = stmts.getMenu.get(req.params.id, req.user.id);
  if (!menu) return res.status(404).send('<p>Menu niet gevonden.</p>');
  const items = stmts.getMenuIngredients.all(menu.id);
  const isHtmx = req.headers['hx-request'];

  let html = `
    <a href="/menus/${menu.id}" hx-get="/menus/${menu.id}" hx-target="#main" hx-push-url="true" class="back-link">← Terug naar menu</a>
    <article class="shopping-list">
      <h1>🛒 Boodschappenlijst: ${escHtml(menu.name)}</h1>

      <table class="shopping-table">
        <thead>
          <tr><th>Ingrediënt</th><th>Hoeveelheid</th><th>Eenheid</th></tr>
        </thead>
        <tbody>
          ${items.map(i => `
            <tr>
              <td>${escHtml(i.name)}</td>
              <td>${formatAmount(i.total_amount)}</td>
              <td>${escHtml(i.unit)}</td>
            </tr>
          `).join('')}
          ${items.length === 0 ? '<tr><td colspan="3">Geen ingrediënten.</td></tr>' : ''}
        </tbody>
      </table>

      <div class="shopping-actions">
        <button hx-get="/menus/${menu.id}/shopping-list/prices" hx-target="#price-results" hx-swap="innerHTML" hx-indicator="#price-spinner" class="btn">💰 Prijzen ophalen (AH)</button>
        <button onclick="window.print()" class="btn btn-secondary">🖨️ Afdrukken</button>
        <button onclick="exportList()" class="btn btn-secondary">📋 Exporteren</button>
      </div>

      <div id="price-spinner" class="htmx-indicator">Prijzen ophalen...</div>
      <div id="price-results"></div>
    </article>

    <script>
    function exportList() {
      const rows = document.querySelectorAll('.shopping-table tbody tr');
      let text = 'Boodschappenlijst: ${escHtml(menu.name)}\\n\\n';
      rows.forEach(r => {
        const cells = r.querySelectorAll('td');
        if (cells.length >= 3) {
          text += cells[1].textContent.trim() + ' ' + cells[2].textContent.trim() + ' ' + cells[0].textContent.trim() + '\\n';
        }
      });
      navigator.clipboard.writeText(text).then(() => alert('Gekopieerd naar klembord!'));
    }
    </script>`;

  if (isHtmx) return res.send(html);
  res.send(layout('Boodschappenlijst', html, req.user));
});

app.get('/menus/:id/shopping-list/prices', ensureAuth, async (req, res) => {
  const menu = stmts.getMenu.get(req.params.id, req.user.id);
  if (!menu) return res.status(404).send('<p>Menu niet gevonden.</p>');
  const items = stmts.getMenuIngredients.all(menu.id);

  const priced = await fetchPricesForList(items);
  const total = priced.reduce((sum, i) => sum + (i.ah_price || 0), 0);

  let html = `
    <h2>Prijsindicatie Albert Heijn</h2>
    <table class="shopping-table price-table">
      <thead>
        <tr><th>Ingrediënt</th><th>AH Product</th><th>Prijs</th></tr>
      </thead>
      <tbody>
        ${priced.map(i => `
          <tr>
            <td>${escHtml(i.name)}</td>
            <td>${i.ah_link ? `<a href="${escHtml(i.ah_link)}" target="_blank">${escHtml(i.ah_name)}</a>` : escHtml(i.ah_name)}${i.ah_unit ? ` <small>(${escHtml(i.ah_unit)})</small>` : ''}</td>
            <td>${i.ah_price != null ? `€${i.ah_price.toFixed(2)}` : '<span class="no-price">Niet gevonden</span>'}</td>
          </tr>
        `).join('')}
      </tbody>
      <tfoot>
        <tr><td colspan="2"><strong>Geschatte totaalprijs</strong></td><td><strong>€${total.toFixed(2)}</strong></td></tr>
      </tfoot>
    </table>
    <p class="disclaimer">Prijzen zijn indicatief en kunnen afwijken.</p>`;

  res.send(html);
});

// ── Helpers ─────────────────────────────────────────────────────────────────

function parseIngredients(body) {
  // extended: true parst "ing_name[]" als key "ing_name" (array)
  const names = [].concat(body['ing_name'] || body['ing_name[]'] || []);
  const amounts = [].concat(body['ing_amount'] || body['ing_amount[]'] || []);
  const units = [].concat(body['ing_unit'] || body['ing_unit[]'] || []);
  const ingredients = [];
  for (let i = 0; i < names.length; i++) {
    if (names[i] && names[i].trim()) {
      ingredients.push({
        name: names[i].trim(),
        amount: parseFloat(amounts[i]) || 0,
        unit: (units[i] || '').trim(),
      });
    }
  }
  return ingredients;
}

const UNITS = ['gram', 'eetlepel', 'theelepel', 'snuf', 'ml', 'liter', 'stuk(s)'];

function unitSelect(selected) {
  return `<select name="ing_unit[]">${UNITS.map(u =>
    `<option value="${u}"${u === selected ? ' selected' : ''}>${u}</option>`
  ).join('')}</select>`;
}

function recipeForm(recipe, ingredients) {
  const isEdit = !!recipe.id;
  return `
    <a href="${isEdit ? `/recipes/${recipe.id}` : '/recipes'}"
       hx-get="${isEdit ? `/recipes/${recipe.id}` : '/recipes'}"
       hx-target="#main" hx-push-url="true" class="back-link">← Terug</a>
    <h1>${isEdit ? 'Recept bewerken' : 'Nieuw recept'}</h1>
    <form method="post" action="${isEdit ? `/recipes/${recipe.id}` : '/recipes'}"
          hx-post="${isEdit ? `/recipes/${recipe.id}` : '/recipes'}" hx-target="#main">
      <div class="form-group">
        <label for="name">Naam</label>
        <input type="text" id="name" name="name" value="${escHtml(recipe.name || '')}" required>
      </div>
      <div class="form-group">
        <label for="description">Beschrijving</label>
        <textarea id="description" name="description" rows="3">${escHtml(recipe.description || '')}</textarea>
      </div>
      <div class="form-group">
        <label for="base_servings">Aantal personen (basis)</label>
        <input type="number" id="base_servings" name="base_servings" value="${recipe.base_servings || 4}" min="1" required>
      </div>

      <h2>Ingrediënten</h2>
      <div id="ingredients-container">
        ${(ingredients.length > 0 ? ingredients : [{ name: '', amount: '', unit: 'gram' }]).map(ing => `
          <div class="ingredient-row">
            <input type="text" name="ing_name[]" placeholder="Ingrediënt" value="${escHtml(ing.name)}" required>
            <input type="number" name="ing_amount[]" placeholder="Hoev." value="${ing.amount || ''}" step="any" min="0" required>
            ${unitSelect(ing.unit)}
            <button type="button" class="btn-remove" onclick="this.closest('.ingredient-row').remove()">✕</button>
          </div>
        `).join('')}
      </div>
      <button type="button" class="btn btn-secondary" onclick="addIngredientRow()">+ Ingrediënt</button>

      <div class="form-actions">
        <button type="submit" class="btn">${isEdit ? 'Opslaan' : 'Recept aanmaken'}</button>
      </div>
    </form>

    <script>
    function addIngredientRow() {
      const container = document.getElementById('ingredients-container');
      const row = document.createElement('div');
      row.className = 'ingredient-row';
      row.innerHTML = \`
        <input type="text" name="ing_name[]" placeholder="Ingrediënt" required>
        <input type="number" name="ing_amount[]" placeholder="Hoev." step="any" min="0" required>
        <select name="ing_unit[]">${UNITS.map(u => `<option value="${u}">${u}</option>`).join('')}</select>
        <button type="button" class="btn-remove" onclick="this.closest('.ingredient-row').remove()">✕</button>
      \`;
      container.appendChild(row);
      row.querySelector('input').focus();
    }
    </script>`;
}

// ── Start ───────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`🍳 Recepten-app draait op http://localhost:${PORT}`);
});
