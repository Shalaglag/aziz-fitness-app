# Food stock (modules/food-stock)

Packs left of the packaged foods Aziz buys (the "Your usual" quick foods, e.g. Legendary pasta and chips), with a
reorder warning (Aziz, Dec 13 2026 round 2, idea 7). Food › Add food › Quick › "Stock of your usual foods".

- Type how many packs are at home; each eaten row of that food since then counts one down.
- Low when 2 or fewer are left, or 7 days or fewer remain at the last 14 days' pace. The Food tab (today) shows a
  note, and the 10:00 "running low" nudge (daily-nudges) lists it next to supplements.
- Data: `prefs/main.foodStock = {key: {n, since, used0}}`. Items = shell `fsItems()` (FIXED minus eggs, Adonis, Gatorade).

API: `status(days, items, stock, today)` → `[{key, name, left, perDay, daysLeft, low}]`, `save(stock, key, packs, days, name, today)`,
`lowText(list)`, `html(list, items)`, `css`. Tests: `node --test modules/food-stock/food-stock.test.js`.
