// Whole-app checks on phone-sized screens: calorie math, the 7-day weight average, and every tab
// rendering without errors or sideways scrolling. Uses the built app/index.html in Chromium.
// Run: node --test tests/app-phone.test.js
const test = require("node:test");
const assert = require("assert");
const path = require("path");

let chromium;
try { ({ chromium } = require("playwright")); } catch (e) { /* skipped below when not installed */ }
const APP = "file://" + path.join(__dirname, "../app/index.html");
const PHONES = [{ name: "Android 360×800", width: 360, height: 800 }, { name: "iPhone 390×844", width: 390, height: 844 }];
const TABS = ["today", "train", "food", "progress", "friends", "guide"];

const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

// Seven daily weigh-ins ending today (avg 91.0) and three food items, two of them eaten.
function seed(today) {
  const kgs = [91.9, 91.5, 91.2, 90.8, 90.9, 90.6, 90.1];
  const weights = {};
  kgs.forEach((kg, i) => { const date = addDays(today, i - 6); weights[date] = { date, kg }; });
  const food = [
    { id: "a", name: "Meal 1", slot: "Meal 1", kcal: 650, p: 55, c: 60, f: 18, eaten: true },
    { id: "b", name: "Snack", slot: "Snack", kcal: 220, p: 20, c: 25, f: 4, eaten: true },
    { id: "c", name: "Meal 2", slot: "Meal 2", kcal: 700, p: 50, c: 70, f: 20, eaten: false }
  ];
  return { days: { [today]: { date: today, food, water: 1000, supps: {}, treadmill: false } }, weights, workouts: {}, prefs: {} };
}

// Train with the Push / Pull / Lower templates loaded. Nothing is loaded for a new account any more (Nov 7): the
// person picks a programme; these checks load Aziz's.
async function openTrain(page) {
  await go(page, "train");
  await page.waitForFunction(() => !document.getElementById("lbHost").hidden && /Templates/.test(document.getElementById("lbHost").textContent));
  await page.evaluate(() => { const b = document.querySelector('#lbHost [data-a="loadProgram"]'); if (b) b.click(); });
  await page.waitForSelector('#lbHost [data-a="tplPreview"]');
}

// Sections live in a side drawer (☰) since Oct 31: open it, then tap the section.
// The bottom bar is the default since Nov 1; its More button opens the same drawer when ☰ is hidden.
async function go(page, tab) { await page.evaluate(() => { const m = document.getElementById("menuBtn"); (getComputedStyle(m).display === "none" ? document.querySelector("#bottomNav button[data-more]") : m).click(); }); await page.click(tab === "settings" ? "#openSettings" : `#tabs button[data-tab="${tab}"]`); await page.waitForTimeout(150);
  // Settings opens on a short list of pages (Dec 6); the older checks want every setting, so open the one-page view.
  if (tab === "settings") { await page.evaluate(() => document.querySelector('#main [data-act="setpage"][data-p="all"]').click()); await page.waitForTimeout(100); } }

const SHOTS = process.env.MIZAN_SHOTS || require("os").tmpdir();
async function openApp(browser, phone, data, opts = {}) {
  const page = await browser.newPage({ viewport: { width: phone.width, height: phone.height }, isMobile: true, hasTouch: true });
  // opts.fixedTime pins the page clock (Date only; timers keep running) for checks whose result depends on the weekday.
  if (opts.fixedTime) await page.clock.setFixedTime(opts.fixedTime);
  // opts.init runs in the page before the app starts (for a pretend native plugin).
  if (opts.init) await page.addInitScript(opts.init);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route(/^https:\/\/(fonts\.|www\.gstatic\.com)/, r => r.fulfill({ body: "" }));
  // The app ships Firebase in app/vendor; blank it too so these checks run in device-only mode with no sign-in sheet.
  await page.route(/\/vendor\/firebase-/, r => r.fulfill({ body: "" }));
  await page.goto(APP);
  if (data) {
    const today = await page.evaluate(() => TODAY);
    await page.evaluate(d => localStorage.setItem("aziz-cut", JSON.stringify(d)), data(today));
    await page.reload();
  }
  await page.waitForFunction(() => document.querySelector("#main").children.length > 0);
  // A brand-new install opens the goal questionnaire first; most checks here want the plain app.
  if (!opts.keepSetup) await page.evaluate(() => { const b = document.querySelector('.gs-wrap [data-gs="skip"]'); if (b) b.click(); });
  return { page, errors };
}

test("phone checks", { skip: !chromium && "playwright not installed" }, async t => {
  const browser = await chromium.launch();
  try {
    await t.test("messages stack instead of covering each other, and the Food ring numbers stay clear of the ring", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      const r = await page.evaluate(() => {
        document.querySelectorAll(".toast").forEach(t => t.remove());
        toast("First message that is fairly long so it wraps on a small phone screen"); toast("Second message"); toast("Second message");
        const b = [...document.querySelectorAll(".toast")].map(t => t.getBoundingClientRect());
        return { n: b.length, gap: b[1].top - b[0].bottom, right: Math.max(...b.map(x => x.right)), left: Math.min(...b.map(x => x.left)), vw: innerWidth };
      });
      assert.strictEqual(r.n, 2, "the repeated message is shown once");
      assert.ok(r.gap >= 0, "the second message sits below the first: " + r.gap);
      assert.ok(r.left >= 0 && r.right <= r.vw, "messages stay on screen");
      await go(page, "food");
      const f = await page.evaluate(() => { const ring = document.querySelector(".fsum .fs-ring").getBoundingClientRect();
        return [...document.querySelectorAll(".fsum .fs-side .v")].map(v => { const g = document.createRange(); g.selectNodeContents(v); const b = g.getBoundingClientRect(); return b.right <= ring.left + 1 || b.left >= ring.right - 1; }); });
      assert.deepStrictEqual(f, [true, true], "Remaining and Target do not touch the ring at 360 px");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });
    await t.test("sleep and weight fill in from Samsung Health, typed numbers win, a removed weigh-in stays removed", async () => {
      const init = () => {
        const today = new Date(); const ms = (h, back = 0) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - back, h).getTime();
        const SH = "com.sec.android.app.shealth";
        window.Capacitor = { isNativePlatform: () => true, getPlatform: () => "android", Plugins: { HealthConnect: {
          isAvailable: async () => ({ status: "available" }), hasStepsAccess: async () => ({ granted: false }), hasHydrationAccess: async () => ({ granted: false }),
          hasBodyAccess: async () => ({ sleep: true, weight: true, granted: true }), requestBodyAccess: async () => ({ granted: true }),
          readSleep: async () => ({ sessions: [{ startMs: ms(23, 1), endMs: ms(6), asleepMs: 6.5 * 3600000, origin: SH }] }),
          readWeight: async () => ({ records: [{ timeMs: ms(6), kg: 89.6, origin: SH }] }), openSettings: async () => {} } } };
      };
      const noToday = today => { const d = seed(today); delete d.weights[today]; return d; };
      const { page, errors } = await openApp(browser, PHONES[0], noToday, { init });
      await page.waitForFunction(() => S.docs.weights[TODAY] && S.docs.days[TODAY].sleep != null, null, { timeout: 8000 });
      const r = await page.evaluate(() => ({ w: S.docs.weights[TODAY], sleep: S.docs.days[TODAY].sleep, box: document.getElementById("sleepH").value + ":" + document.getElementById("sleepM").value, kg: document.getElementById("wkg").value, notes: [...document.querySelectorAll(".hcb-note")].map(n => n.textContent) }));
      assert.strictEqual(r.w.kg, 89.6); assert.strictEqual(r.w.source, "health-connect"); assert.strictEqual(r.sleep, 6.5);
      assert.strictEqual(r.box, "6:30", "shown as hours and minutes"); assert.strictEqual(r.kg, "89.6");
      assert.strictEqual(r.notes.filter(n => /From Samsung Health/.test(n)).length, 2);
      // typing sleep by hand wins over the next sync; removing the synced weigh-in keeps it removed
      await page.fill("#sleepH", "8"); await page.dispatchEvent("#sleepH", "change");
      await page.click('[data-act="delweight"]');
      const after = await page.evaluate(async () => { const r = await hcBody.syncNow(); return { r, sleep: S.docs.days[TODAY].sleep, w: S.docs.weights[TODAY] || null }; });
      assert.strictEqual(after.sleep, 8.5, "hours changed to 8, the 30 minutes stay"); assert.strictEqual(after.w, null); assert.strictEqual(after.r.changed, 0);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });
    await t.test("sleep estimated from phone use: off until switched on, fills the box, typed hours win", async () => {
      const init = () => {
        const n = new Date(), at = (h, m, back = 0) => new Date(n.getFullYear(), n.getMonth(), n.getDate() - back, h, m).getTime();
        const use = (s, min) => [{ t: s, k: "unlock" }, { t: s + min * 60000, k: "off" }];
        window.__ps = { opened: 0, granted: false };
        window.Capacitor = { isNativePlatform: () => true, getPlatform: () => "android", Plugins: { PhoneSleep: {
          hasAccess: async () => ({ granted: window.__ps.granted }), openAccess: async () => { window.__ps.opened++; window.__ps.granted = true; },
          screenEvents: async () => ({ events: [...use(at(23, 40, 1), 30), ...use(at(3, 0), 20), ...use(at(7, 0), 5)] }) } } };
      };
      const { page, errors } = await openApp(browser, PHONES[0], seed, { init, fixedTime: (() => { const d = new Date(); d.setHours(8, 0, 0, 0); return d; })() });
      await page.waitForTimeout(3800);
      assert.strictEqual(await page.evaluate(() => S.docs.days[TODAY].sleep ?? null), null, "nothing is read while it is off");
      await page.click('[data-act="pson"]');
      assert.strictEqual(await page.evaluate(() => window.__ps.opened), 1, "the system page is opened once");
      await page.evaluate(() => phoneSleep.syncNow().then(() => render()));
      const r = await page.evaluate(() => ({ sleep: S.docs.days[TODAY].sleep, src: S.docs.days[TODAY].sleepSrc.source, box: document.getElementById("sleepH").value + ":" + document.getElementById("sleepM").value, note: document.querySelector(".ps-note").textContent }));
      assert.deepStrictEqual([r.sleep, r.src, r.box], [6.5, "phone-estimate", "6:30"]);
      assert.match(r.note, /Estimated from phone use: 12:10 AM to 7:00 AM, minus 20 min on the phone/);
      await page.fill("#sleepH", "7"); await page.fill("#sleepM", "20"); await page.dispatchEvent("#sleepM", "change");
      const after = await page.evaluate(async () => { await phoneSleep.syncNow(); render(); return { sleep: S.docs.days[TODAY].sleep, box: document.getElementById("sleepH").value + ":" + document.getElementById("sleepM").value, text: document.querySelector("#main").textContent }; });
      assert.strictEqual(after.sleep, 7.33, "7 h 20 m typed is kept, stored as hours");
      assert.strictEqual(after.box, "7:20");
      assert.match(after.text, /slept 7 h 20 m/, "the Today summary shows hours and minutes");
      assert.doesNotMatch(after.text, /7\.33/);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });
    await t.test("finishing a workout ticks Gatorade once; the Settings switch turns it off; the target stays 2,000", async () => {
      // Aziz, Dec 8: "every time when I finish the workout, Gatorade should always tick it on".
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      const gat = () => page.evaluate(() => { const rows = (S.docs.days[TODAY].food || []).filter(i => i.drink && i.drink.key === "gatorade"); return { n: rows.length, eaten: rows.filter(i => i.eaten).length, target: kcalTarget(TODAY) }; });
      const finish = async () => {
        await openTrain(page);
        await page.evaluate(async () => {
          const b = document.createElement("button"); b.dataset.a = "startTpl"; b.dataset.id = "push-a"; document.getElementById("lbHost").appendChild(b); b.click(); b.remove(); await new Promise(r => setTimeout(r, 300));
          document.querySelectorAll(".lb-live-body .lb-setrow:not(.head)").forEach(r => [["w", "60"], ["r", "10"]].forEach(([k, v]) => { const i = r.querySelector(`input[data-k="${k}"]`); if (i) { i.value = v; i.dispatchEvent(new Event("input", { bubbles: true })); } }));
          for (const c of [...document.querySelectorAll(".lb-live-body .lb-chk")]) { const x = document.querySelector(`.lb-chk[data-ei="${c.dataset.ei}"][data-si="${c.dataset.si}"]`); if (x && x.getAttribute("aria-pressed") !== "true") x.click(); }
          document.querySelector('[data-a="finish"]').click(); await new Promise(r => setTimeout(r, 200));
          const keep = document.querySelector('[data-a="finishSave"][data-upd="0"]'); if (keep) keep.click(); await new Promise(r => setTimeout(r, 300));
          document.querySelectorAll('[data-a="closeSheet"]').forEach(b => b.click());
        });
      };
      // Someone who never ticked Gatorade: nothing is counted for them.
      assert.strictEqual(await page.evaluate(() => afWorkoutOn()), false, "off for someone who never used Gatorade");
      await finish();
      assert.strictEqual((await gat()).eaten, 0);
      // Switch it on in Settings > Workout, finish again: ticked once.
      await go(page, "settings");
      await page.click('[data-act="afworkout"]');
      await page.waitForTimeout(100);
      assert.strictEqual(await page.evaluate(() => S.docs.prefs.main.autoFoodsAfterWorkout), true);
      await finish();
      let g = await gat();
      assert.deepStrictEqual([g.n, g.eaten, g.target], [1, 1, 2000]);
      // Untick it, finish again the same day: it stays unticked and there is still one row.
      await page.evaluate(() => { const d = getDay(TODAY); d.food.find(i => i.drink && i.drink.key === "gatorade").eaten = false; saveDay(d); });
      await finish();
      g = await gat();
      assert.deepStrictEqual([g.n, g.eaten], [1, 0]);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });
    await t.test("calorie target and eaten totals", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      const r = await page.evaluate(() => {
        const items = S.docs.days[TODAY].food;
        // Auto foods (Adonis, Gatorade) add planned rows on first open; they must stay un-eaten and out of the seeded totals.
        return { target: kcalTarget(TODAY), eaten: sum(items.filter(i => i.eaten)), all: sum(items.filter(i => !i.auto)), autoEaten: items.filter(i => i.auto && i.eaten).length };
      });
      assert.strictEqual(r.target, 2000, "default cut target is 2,000 kcal");
      assert.deepStrictEqual([r.eaten.kcal, r.eaten.p, r.eaten.c, r.eaten.f], [870, 75, 85, 22]);
      assert.strictEqual(r.all.kcal, 1570);
      assert.strictEqual(r.autoEaten, 0, "auto-food rows are planned, never counted as eaten");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("entries saved on the phone without an account are added to the account once, never overwriting", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], null);
      const r = await page.evaluate(() => {
        S.docs.weights = { "2026-01-02": { date: "2026-01-02", kg: 90 } };            // already in the account
        const local = { weights: { "2026-01-01": { date: "2026-01-01", kg: 91 }, "2026-01-02": { date: "2026-01-02", kg: 99 } } };
        localStorage.setItem("aziz-cut-localAt", String(Date.now())); localStorage.removeItem("aziz-cut-uploadedAt");
        uploadLocalOnly(local);
        const first = JSON.parse(JSON.stringify(S.docs.weights));
        S.docs.weights = { "2026-01-02": { date: "2026-01-02", kg: 90 } };
        uploadLocalOnly(local);                                                        // second time: already uploaded
        return { first, second: S.docs.weights };
      });
      assert.strictEqual(r.first["2026-01-01"].kg, 91, "missing entry added");
      assert.strictEqual(r.first["2026-01-02"].kg, 90, "account copy kept");
      assert.strictEqual(r.second["2026-01-01"], undefined, "not uploaded twice");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("suggestions explain themselves: protein gap Why row, Ignore hides it for the day and leaves targets alone", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      const r = await page.evaluate(async () => {
        const day = S.docs.days[TODAY], html = proteinGapHtml(day);
        const host = document.createElement("div"); host.innerHTML = html; document.getElementById("main").appendChild(host);
        const text = host.textContent, btn = host.querySelector("[data-sw-ignore]");
        btn.click(); await new Promise(r => setTimeout(r, 150));
        return { text, key: btn.dataset.swIgnore, saved: (S.docs.prefs.main || {}).suggestIgnore || {}, after: proteinGapHtml(S.docs.days[TODAY]), target: kcalTarget(TODAY), tomorrow: SuggestWhy.isIgnored(S.docs.prefs.main.suggestIgnore, btn.dataset.swIgnore, addDays(TODAY, 1)) };
      });
      assert.match(r.text, /Why this\?/);
      assert.match(r.text, /\d+ food items on this day \(eaten and planned\): \d+ g protein, [\d,]+ kcal/, "names what was logged: " + r.text);
      assert.match(r.text, /Your protein minimum is 160 g/);
      assert.strictEqual(r.saved[r.key], await page.evaluate(() => TODAY), "ignored for today only");
      assert.strictEqual(r.after, "", "the card is gone for the day");
      assert.strictEqual(r.tomorrow, false, "and back tomorrow");
      assert.strictEqual(r.target, 2000, "targets unchanged");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("one calorie target everywhere: change it in Your numbers and no card still says 2,000", async () => {
      const seed2200 = today => { const d = seed(today); d.prefs = { main: { profile: { cutKcal: 2200 } } }; return d; };
      const { page, errors } = await openApp(browser, PHONES[0], seed2200);
      const r = await page.evaluate(() => ({ target: kcalTarget(TODAY), base: TARGET.kcal, tdee: tdeeOpts().kcal, coachFloor: coachOpts().rules.floor, ramadan: dayTargets(TODAY).kcal }));
      assert.deepStrictEqual(r, { target: 2200, base: 2200, tdee: 2200, coachFloor: 1800, ramadan: 2200 });
      const stale = [];
      for (const tab of TABS) {
        await go(page, tab);
        const hits = await page.evaluate(() => (document.querySelector("#main").innerText.match(/[^\n]{0,40}\b2,?000\b(?! IU)[^\n]{0,30}/g) || []));
        // The "Your numbers" help names the plan default on purpose ("leave a box empty to keep your plan's value").
        hits.filter(h => !/plan's value/.test(h)).forEach(h => stale.push(tab + ": " + h));
      }
      assert.deepStrictEqual(stale, [], "cards still showing the old 2,000 target");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("calorie rule: cardio, steps and an over-budget day never change the 2,000 target on their own", async () => {
      const busy = today => {
        const d = seed(today);
        d.days[today].steps = 14000;                                                    // a big step day
        d.cardio = { [today]: { date: today, sessions: [{ id: "c1", kind: "treadmill", min: 40, kcal: 450, kcalSrc: "manual", source: "manual" }] } };
        const y = addDays(today, -1);                                                   // yesterday 1,000 over, recovery not accepted
        d.days[y] = { date: y, food: [{ id: "big", name: "Feast", slot: "Meal 2", kcal: 3000, p: 120, c: 300, f: 120, eaten: true }], water: 0, supps: {} };
        return d;
      };
      const { page, errors } = await openApp(browser, PHONES[0], busy);
      const r = await page.evaluate(() => {
        const next = Array.from({ length: 15 }, (_, i) => kcalTarget(addDays(TODAY, i)));
        return { base: TARGET.kcal, next: [...new Set(next)], profile: (S.docs.prefs.main || {}).profile || null, cardio: (S.docs.cardio[TODAY].sessions[0] || {}).kcal };
      });
      assert.strictEqual(r.cardio, 450, "the treadmill session is logged");
      assert.strictEqual(r.base, 2000);
      assert.deepStrictEqual(r.next, [2000], "today and the next 14 days all stay at 2,000");
      assert.strictEqual((r.profile || {}).cutKcal, undefined, "nothing wrote a new calorie target");
      await go(page, "food");
      const v = await page.evaluate(() => [...document.querySelectorAll(".fsum .v")].map(e => e.textContent.trim()));
      assert.deepStrictEqual(v, ["1,130", "870", "2,000"], "remaining, eaten, target: budget ignores the 450 kcal treadmill and 14k steps");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("7-day average needs 7 weigh-ins and averages them", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      const r = await page.evaluate(() => ({ a7: avg7(TODAY), yesterday: avg7(addDays(TODAY, -1)) }));
      assert.ok(Math.abs(r.a7 - 91.0) < 1e-9, "average of the seven readings is 91.0, got " + r.a7);
      assert.strictEqual(r.yesterday, null, "only 6 readings up to yesterday, so no average yet");
      const shown = await page.evaluate(() => (/7-day avg\s*([\d.]+)/.exec(document.querySelector("#main").textContent) || [])[1]);
      assert.strictEqual(shown, "91.0", "Today's weigh-in card shows the 7-day average once");
      await go(page, "progress");
      const hero = await page.evaluate(() => [...document.querySelectorAll(".stat")].find(s => /Avg, last 7 days/.test(s.textContent))?.querySelector(".v").textContent);
      assert.strictEqual(hero, "91.0", "Progress › Weight has the full stats");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("food diary: budget − eaten = remaining, no exercise calories, add sheet adds under the chosen meal and closes", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await go(page, "food");
      const r = await page.evaluate(() => { const v = [...document.querySelectorAll(".fsum .v")].map(e => e.textContent.trim()); return { v, target: kcalTarget(TODAY), labels: [...document.querySelectorAll(".fsum .label")].map(e => e.textContent.trim()) }; });
      assert.deepStrictEqual(r.v, ["1,130", "870", "2,000"], "remaining, eaten, target");
      assert.deepStrictEqual(r.labels, ["Remaining", "Eaten", "Target"]);
      assert.strictEqual(r.target, 2000, "the budget is the chosen target, never lowered on its own");
      // Open the sheet for Meal 2, add a food, and it lands under Meal 2 with the sheet closed
      await page.click('.mealgrp:has(.mh span:text-is("Meal 2")) [data-act="foodadd"]');
      await page.waitForSelector('#foodSheet[role="dialog"]');
      assert.strictEqual(await page.$eval("#foodSheet h2", e => e.textContent), "Add to Meal 2");
      assert.ok(await page.$("#flq"), "the sheet opens on Search, the one front door");
      await page.click('button[data-act="foodtab"][data-k="add"]'); await page.waitForTimeout(150);
      await page.fill("#fname", "Greek yoghurt"); await page.fill("#fk", "150"); await page.fill("#fp", "15"); await page.check("#featen");
      await page.click('#foodSheet button[type="submit"]');
      await page.waitForTimeout(200);
      const after = await page.evaluate(() => ({ sheet: !!document.getElementById("foodSheet"), meal2: [...document.querySelectorAll('.mealgrp')].find(g => /^Meal 2/.test(g.textContent)).textContent, remaining: document.querySelector(".fsum .rem").textContent.trim() }));
      assert.strictEqual(after.sheet, false, "sheet closes after adding");
      assert.ok(/Greek yoghurt/.test(after.meal2), "new food is under Meal 2");
      assert.strictEqual(after.remaining, "980", "remaining drops by the eaten 150 kcal");
      // Edit: tap the item, scale the portion ×2, save
      await page.click('.mealgrp [data-act="foodedit"]:has-text("Greek yoghurt")');
      await page.waitForSelector("#fedit", { state: "attached" }); await page.click('[data-act="portion"][data-m="2"]'); await page.click('#foodSheet button[type="submit"]');
      await page.waitForTimeout(200);
      const it = await page.evaluate(() => getDay(TODAY).food.find(i => i.name === "Greek yoghurt"));
      assert.deepStrictEqual([it.kcal, it.p, it.slot, it.eaten], [300, 30, "Meal 2", true]);
      // Typing survives a background re-render (sync snapshot, water/steps import, deferred render after a pad tap).
      await page.click('.mealgrp:has(.mh span:text-is("Meal 2")) [data-act="foodadd"]');
      await page.waitForSelector('#foodSheet[role="dialog"]');
      await page.click('button[data-act="foodtab"][data-k="add"]'); await page.waitForTimeout(150);
      await page.fill("#fname", "Oat bar"); await page.selectOption("#fslot", "Extra");
      await page.click('[data-act="pad"][data-k="2"]'); await page.click('[data-act="pad"][data-k="1"]'); await page.click('[data-act="pad"][data-k="0"]');
      await page.click('[data-act="padnext"]'); await page.click('[data-act="pad"][data-k="9"]');
      await page.click("#fname"); await page.keyboard.press("End"); await page.keyboard.type("s");
      await page.evaluate(() => { render(); render(); });
      const kept = await page.evaluate(() => ({ name: document.getElementById("fname").value, slot: document.getElementById("fslot").value, k: document.getElementById("fk").value, p: document.getElementById("fp").value, active: document.querySelector(".fa-field.is-active input").id, focus: document.activeElement && document.activeElement.id, head: document.getElementById("fhead").textContent }));
      assert.deepStrictEqual([kept.name, kept.slot, kept.k, kept.p, kept.active, kept.focus], ["Oat bars", "Extra", "210", "9", "fp", "fname"], "re-render keeps the typed food, its numbers, the active tile and the keyboard");
      assert.ok(/210/.test(kept.head), "detail header shows the kept calories");
      await page.click('[data-act="pad"][data-k="5"]'); await page.click('#foodSheet button[type="submit"]');
      await page.waitForTimeout(200);
      const bar = await page.evaluate(() => getDay(TODAY).food.find(i => i.name === "Oat bars"));
      assert.deepStrictEqual([bar.kcal, bar.p, bar.slot, bar.eaten], [210, 95, "Extra", false]);
      await page.click('.mealgrp [data-act="foodadd"]');
      await page.waitForSelector('#foodSheet[role="dialog"]');
      await page.click('button[data-act="foodtab"][data-k="add"]'); await page.waitForTimeout(150);
      assert.strictEqual(await page.$eval("#fname", e => e.value), "", "a fresh sheet starts empty, not with the old draft");
      await page.click('[data-act="foodclose"]');
      // Legendary products (Aziz's iHerb order, Dec 6) are one-tap chips beside Adonis on the Quick tab, with label numbers.
      await page.click('.mealgrp [data-act="foodadd"]');
      await page.waitForSelector('#foodSheet[role="dialog"]');
      await page.click('button[data-act="foodtab"][data-k="quick"]'); await page.waitForTimeout(150);
      assert.strictEqual(await page.$eval('[data-act="quick"][data-k="legchips"]', e => e.textContent), "Protein Chips Nacho Cheese");
      assert.strictEqual(await page.$$eval('#foodSheet .card:has(h3:text-is("Legendary")) [data-act="quick"]', b => b.length), 10, "all ten Legendary foods sit in their own group");
      assert.deepStrictEqual(await page.evaluate(() => { const f = fixedItem("legpastrysmores"); return [f.kcal, f.p, f.c, f.f]; }), [180, 20, 19, 9]);
      await page.click('[data-act="quick"][data-k="legpasta"]'); await page.waitForTimeout(200);
      const leg = await page.evaluate(() => getDay(TODAY).food.find(i => /^Legendary Protein Pasta\+/.test(i.name)));
      assert.deepStrictEqual([leg.kcal, leg.p, leg.c, leg.f, !!leg.est], [300, 48, 18, 6, false]);
      await page.evaluate(() => { const b = document.querySelector('[data-act="foodclose"]'); if (b) b.click(); });
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("Food look setting: Ring by default, Night / Board / Gauge draw their own hero with the same numbers", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await go(page, "food");
      assert.ok(await page.$(".fhero.fh-ring"), "Ring is the default look");
      assert.ok(await page.$('.mealgrp:has(.mh span:text-is("Breakfast"))'), "Breakfast section shows every day, not only Saturdays");
      assert.ok(await page.$('.mealgrp:has(.mh span:text-is("Meal 1"))'), "Meal 1 keeps its name");
      for (const [k, cls] of [["night", ".fh-night .fs-ring"], ["score", ".fh-score .sc-bar"], ["gauge", ".fh-gauge .gg"]]) {
        await page.evaluate(k => { S.docs.prefs.main = Object.assign({}, S.docs.prefs.main, { foodLook: k }); render(); }, k);
        assert.ok(await page.$(cls), k + " look renders");
        const rem = await page.$eval(".fhero .rem", e => e.textContent.trim());
        assert.strictEqual(rem, "1,130", k + " shows the same remaining");
      }
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(wide <= 1, "no sideways scroll at 360 px");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("menu picker sits on the Food page above Food check: most protein by default, leave out fries, reasons shown, plan adds planned items", async () => {
      // Pinned to a Tuesday: on Saturdays the picker adds the eggs breakfast (490 kcal) to every plan, so no meal pair fits 2,000 kcal and this check failed on the real date.
      const { page, errors } = await openApp(browser, PHONES[0], seed, { fixedTime: new Date("2026-11-03T12:00:00") });
      await go(page, "food");
      const order = await page.evaluate(() => { const m = document.getElementById("menuPicker"), f = [...document.querySelectorAll("#main details, #main .fold, #main [data-fold]")].find(e => /Food check/.test(e.textContent)); return { has: !!m, before: !!(m && f && (m.compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING)) }; });
      assert.ok(order.has, "menu picker card is on the Food page");
      assert.ok(order.before, "menu picker comes before Food check");
      // The picker now sits below the taller Food hero, so on CI Playwright's pointer tap kept landing under the fixed header or bottom bar; tap it the way the ticks are tapped above.
      await page.$eval('#menuPicker [data-mi="paste"]', e => e.click());
      await page.fill("#miText", ["Main Meals", "Item  Calories  Protein  Carbs  Fat", "French Tacos Chicken  650  55  60  20", "Buffalo Chicken with Sweet Potato  496  65  41  8",
        "Chicken Masala with Rice  607  67  60  11", "Grilled Steak with Potato  560  52  45  18", "Chicken Burger with Fries  600  70  50  14", "Snacks", "Greek Yogurt Berry Cup  150  15  18  2",
        "Protein Brownie  210  14  22  7", "Fresh Fruit Cup  90  1  22  0"].join("\n"));
      const diagLog = [];
      const diag = async (label) => { for (let i = 0; i < 6; i++) { const d = await page.evaluate(() => { const e = document.querySelector('#menuPicker [data-mi="readtext"]') || document.querySelector('#menuPicker [data-mi="paste"]'); const r = e ? e.getBoundingClientRect() : {}; const at = e && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { scrollY: Math.round(scrollY), ih: innerHeight, dh: document.documentElement.scrollHeight, sw: document.documentElement.scrollWidth, top: Math.round(r.y), left: Math.round(r.x), w: Math.round(r.width), at: at && (at.tagName + "." + at.className), vv: visualViewport && [visualViewport.scale, Math.round(visualViewport.offsetTop), Math.round(visualViewport.height)], anims: document.getAnimations().length, wide: [...document.querySelectorAll("body *")].filter(x => x.getBoundingClientRect().right > innerWidth + 1 && !x.closest(".tablewrap")).slice(0, 10).map(x => (x.id || "") + "." + (typeof x.className === "string" ? x.className : "") + "@" + Math.round(x.getBoundingClientRect().left) + "-" + Math.round(x.getBoundingClientRect().right)), mainCls: document.getElementById("main").className, active: document.activeElement && document.activeElement.id }; }); diagLog.push(label + " " + i + " " + JSON.stringify(d)); await page.waitForTimeout(400); } };
      await diag("before-readtext");
      try { await page.click('#menuPicker [data-mi="readtext"]', { timeout: 8000 }); } catch (e) { await diag("after-fail"); throw new Error("readtext tap failed. " + diagLog.join(" || ") + " || " + e.message.split("\n")[0]); }
      await page.waitForSelector("#menuPicker .mi-opt.best");
      const pressed = await page.$eval('#menuPicker [data-mi="pri"][aria-pressed="true"]', e => e.textContent);
      assert.strictEqual(pressed, "Most protein");
      // On a Saturday the picker adds the breakfast eggs first (menu-import `eggs`), so no two meals fit the 2,000 kcal budget and the reason says so.
      const sat = await page.evaluate(() => dayType(TODAY) === "saturday");
      assert.match(await page.$eval("#menuPicker .mi-opt.best .mi-whys", e => e.textContent), sat ? /Most protein this menu allows; no combination reaches your 2,000 kcal budget/ : /Most protein of the \d+ meal pairs that fit your 2,000 kcal budget/);
      assert.ok(/Chicken Burger with Fries/.test(await page.$eval("#menuPicker .mi-opt.best", e => e.textContent)), "the highest-protein meal is picked first");
      await page.click('#menuPicker [data-mi="avoid"][data-w="fries"]');
      const best = await page.$eval("#menuPicker .mi-opt.best", e => e.textContent);
      assert.ok(!/Fries/.test(best), "no fries after leaving them out");
      assert.match(best, /Nothing with fries, as you asked/);
      assert.deepStrictEqual(await page.evaluate(() => S.docs.prefs.main.menuPick), { priority: "protein", avoid: ["fries"] }, "remembered for the next menu");
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(wide <= 1, "no sideways scroll at 360 px");
      if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
      await page.click('#menuPicker .mi-opt.best [data-mi="use"]');
      const planned = await page.evaluate(() => getDay(TODAY).food.filter(i => !i.eaten).map(i => i.name));
      assert.ok(planned.length >= 4, "the picked day is added as planned food");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("quick log: Strong-style rows, ticking a set fills it from the plan and starts the rest timer, kg/lb per exercise converts what is shown and keeps what was logged", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], today => { const d = seed(today); d.workouts = { [today]: { date: today, session: "Push A", idx: 0, sets: {} } }; return d; });
      await page.evaluate(() => { view.tab = "train"; view.trainMode = "quick"; render(); });
      const head = await page.evaluate(() => [...document.querySelector(".xcard .srow.head").children].map(e => e.textContent.trim()));
      assert.deepStrictEqual(head, ["Set", "Previous", "kg", "Reps", "✓"]);
      await page.click('[data-act="setdone"][data-n="Bench Press (Barbell)"][data-i="0"]');
      await page.waitForTimeout(150);
      let r = await page.evaluate(() => ({ set: S.docs.workouts[TODAY].sets["Bench Press (Barbell)"][0], timer: !document.getElementById("timer").hidden, text: document.getElementById("timer").textContent }));
      assert.deepStrictEqual([r.set.w, r.set.r, r.set.unit, r.set.done], ["90", "8", "kg", true], "ticked set takes the plan's 90 kg × 8");
      assert.ok(r.timer && /Rest/.test(r.text), "rest timer bar shows");
      // Switch this exercise to lb: the column, placeholders and previous values convert; the logged set keeps its kg value and unit
      await page.click('.srow.head .unitbtn[data-n="Bench Press (Barbell)"]');
      await page.waitForTimeout(150);
      r = await page.evaluate(() => ({ unit: exUnit("Bench Press (Barbell)"), head: document.querySelector('.srow.head .unitbtn[data-n="Bench Press (Barbell)"]').textContent, ph: document.querySelector('input[data-set="Bench Press (Barbell)"][data-i="1"][data-k="w"]').placeholder, set: S.docs.workouts[TODAY].sets["Bench Press (Barbell)"][0], eff: programEff()["Push A"][0] }));
      assert.strictEqual(r.unit, "lb"); assert.strictEqual(r.head, "lb");
      assert.strictEqual(r.ph, "198.5", "90 kg baseline shows as 198.5 lb");
      assert.deepStrictEqual([r.set.w, r.set.unit], ["90", "kg"], "logged set untouched");
      assert.deepStrictEqual([r.eff[1], r.eff[4]], [198.5, "lb"], "analytics and imports see the lb baseline");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("full logger is the default Train screen, opens in List view, and Settings can switch it", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await openTrain(page);
      const order = await page.evaluate(() => ({ mode: view.trainMode, above: document.getElementById("lbHost").compareDocumentPosition(document.getElementById("main")) & Node.DOCUMENT_POSITION_FOLLOWING ? "logger-first" : "main-first", gym: WorkoutLogger.settings().gym }));
      assert.deepStrictEqual(order, { mode: "full", above: "logger-first", gym: false });
      await go(page, "settings");
      await page.waitForSelector('[data-act="lbset"][data-s="gym"][data-k="gym"]');
      await page.click('[data-act="lbset"][data-s="gym"][data-k="gym"]');
      await page.waitForTimeout(100);
      assert.strictEqual(await page.evaluate(() => WorkoutLogger.settings().gym), true);
      await page.click('[data-act="tmode"][data-m="quick"]');
      await page.waitForTimeout(100);
      assert.strictEqual(await page.evaluate(() => view.trainMode + ":" + localStorage.getItem("aziz-cut-tmode")), "quick:quick");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("sounds: rest over dings when the timer reaches 0 (quick log and full logger) and Finish plays the finish chime", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await openTrain(page);
      await page.evaluate(() => { window.played = []; GymSounds.play = n => { played.push(n); return true; }; window.cues = []; ["lb:rest", "lb:rest-stop"].forEach(k => addEventListener(k, () => cues.push(k))); });
      // Quick log timer bar
      await page.evaluate(() => startTimer(1));
      await page.waitForFunction(() => played.includes("restDone"), null, { timeout: 4000 });
      assert.deepStrictEqual(await page.evaluate(() => cues), ["lb:rest", "lb:rest-stop"], "quick log tells the Android shell to schedule and cancel the rest notification");
      // Full logger: start a template, tick one set, Finish (through any confirm sheets)
      // Tap the newest visible match (sheets stack on top of the logger)
      const tapA = a => page.evaluate(a => { const b = [...document.querySelectorAll(`[data-a="${a}"]`)].filter(e => e.offsetParent).pop(); if (b) b.click(); return !!b; }, a);
      const finishOne = async () => {
        const tap = tapA;
        await tap("tplPreview"); await page.waitForTimeout(100);
        await tap("startTpl"); await page.waitForSelector('[data-a="check"]');
        await tap("check"); await page.waitForTimeout(100);
        await tap("finish"); await page.waitForTimeout(150);
        for (const a of ["finishConfirm", "finishSave"]) { await tap(a); await page.waitForTimeout(150); }
      };
      await page.evaluate(() => { played.length = 0; WorkoutLogger.setSettings({ sound: true }); });
      await finishOne();
      assert.ok(await page.evaluate(() => played.includes("finish")), "Finish plays the finish chime");
      assert.strictEqual(await page.evaluate(() => played[0]), "check", "ticking a set plays Aziz's Check sound by default");
      await page.evaluate(() => { played.length = 0; WorkoutLogger.setSettings({ sound: false }); });
      await finishOne();
      assert.deepStrictEqual(await page.evaluate(() => played), ["check"], "Beep setting off: no finish sound (the set tick has its own setting)");
      await page.evaluate(() => { played.length = 0; WorkoutLogger.setSettings({ setSound: "off" }); });
      await finishOne();
      assert.deepStrictEqual(await page.evaluate(() => played), [], "set sound Off: ticking is silent");
      // Finish and check remaining: tick one set, leave the rest unchecked, choose the new option -> every fillable set is saved
      await page.evaluate(() => { WorkoutLogger.setSettings({ sound: false }); });
      await tapA("tplPreview"); await page.waitForTimeout(100);
      await tapA("startTpl"); await page.waitForSelector('[data-a="check"]');
      await tapA("check"); await page.waitForTimeout(100);
      const before = await page.evaluate(() => document.querySelectorAll('[data-a="check"]').length);
      await tapA("finish"); await page.waitForTimeout(150);
      assert.ok(await page.evaluate(() => !![...document.querySelectorAll('[data-a="finishCheckAll"]')].find(e => e.offsetParent)), "finish sheet offers Finish and check remaining");
      await tapA("finishCheckAll"); await page.waitForTimeout(150);
      await tapA("finishSave"); await page.waitForTimeout(150);
      const savedSets = await page.evaluate(() => { const w = S.docs.workouts[TODAY]; return w ? Object.values(w.sets).reduce((n, a) => n + a.length, 0) : -1; });
      assert.ok(savedSets > 1 && savedSets <= before, `Finish and check remaining saved ${savedSets} sets (of ${before} rows), not just the one ticked`);
      await page.evaluate(() => WorkoutLogger.setSettings({ setSound: "check", sound: true }));
      // Quick log tick plays it too
      await page.evaluate(() => { played.length = 0; });
      const quick = await page.evaluate(() => { const c = document.querySelector('[data-act="setdone"]'); if (c) c.click(); return !!c; });
      if (quick) assert.ok(await page.evaluate(() => played.includes("check")), "quick log tick plays Check");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("Gym mode keeps the rest timer look picked in Settings", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await openTrain(page);
      const r = await page.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms)), out = {};
        WorkoutLogger.setSettings({ restStyle: "ring", gym: false });
        document.querySelector('#lbHost [data-a="startTplName"],#lbHost [data-a="startTpl"]').click(); await w(400);
        const look = () => { const h = document.querySelector(".lb-rest:not([hidden])"), t = h && h.querySelector(".lb-rest-time"); return { style: h && h.dataset.style, full: !!(h && h.classList.contains("full")), font: t && getComputedStyle(t).fontSize }; };
        document.querySelector('.lb-live [data-a="check"]').click(); await w(200);
        out.list = look(); document.querySelector('[data-a="restSkip"]').click();
        document.querySelector('[data-a="gymToggle"]').click(); await w(200);
        document.querySelector('[data-a="gDone"]').click(); await w(200);
        out.gym = look(); out.setting = WorkoutLogger.settings().restStyle;
        document.querySelector('[data-a="restSkip"]').click();
        return out;
      });
      assert.strictEqual(r.setting, "ring", "Gym mode doesn't change the saved look");
      assert.deepStrictEqual(r.gym, r.list, "the Gym mode rest timer is the same full-screen ring as the List view: " + JSON.stringify(r));
      assert.ok(r.gym.full && r.gym.style === "ring");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("rest timer pill next to Hide: starts a rest, counts down, Skip clears it, header fits a 360 px phone", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await openTrain(page);
      const r = await page.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms)), out = {};
        WorkoutLogger.setSettings({ restStyle: "bar", gym: false });
        document.querySelector('#lbHost [data-a="startTplName"],#lbHost [data-a="startTpl"]').click(); await w(400);
        const pill = () => document.querySelector('.lb-live-head [data-a="restHead"]');
        const hide = document.querySelector('.lb-live-head [data-a="minimize"]');
        out.beside = !!(pill() && hide && pill().parentElement === hide.parentElement);
        out.idle = pill() && pill().textContent.trim();
        pill().click(); await w(150);
        const go = [...document.querySelectorAll('[data-a="restHeadGo"]')].find(b => b.dataset.s === "90"); go.click(); await w(700);
        out.running = pill().textContent.trim(); out.on = pill().classList.contains("on");
        out.bar = !!document.querySelector(".lb-rest:not([hidden])");
        const head = document.querySelector(".lb-live-head"); out.fits = head.scrollWidth <= head.clientWidth + 1;
        pill().click(); await w(150);
        [...document.querySelectorAll('[data-a="restHeadSkip"]')].pop().click(); await w(300);
        out.after = pill().textContent.trim(); out.offAfter = !pill().classList.contains("on");
        return out;
      });
      assert.ok(r.beside, "the pill sits in the same group as Hide");
      assert.match(r.idle, /Rest/);
      assert.match(r.running, /1:2\d|1:30/, "it counts down from 1:30: " + r.running);
      assert.ok(r.on && r.bar, "the pill lights up and the usual rest bar shows");
      assert.ok(r.fits, "the workout header has no overflow at 360 px");
      assert.match(r.after, /Rest/); assert.ok(r.offAfter, "Skip rest clears it");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("rest timer: every look renders, full-screen looks minimise, the picked sound plays", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await go(page, "settings");
      assert.strictEqual(await page.$$eval('[data-act="lbpick"][data-s="restStyle"]', b => b.length), 6, "six looks in Settings");
      assert.ok(await page.$$eval('[data-act="lbpick"][data-s="restSound"]', b => b.length) >= 7, "rest sounds in Settings");
      await page.evaluate(() => { window.played = []; GymSounds.play = n => { played.push(n); return true; }; });
      await page.click('[data-act="lbpick"][data-s="restSound"][data-k="boxing"]');
      assert.strictEqual(await page.evaluate(() => WorkoutLogger.settings().restSound), "boxing");
      assert.ok(await page.evaluate(() => played.includes("boxing")), "tapping a sound previews it");
      const vis = sel => page.evaluate(sel => [...document.querySelectorAll(sel)].some(e => e.offsetParent || getComputedStyle(e).position === "fixed"), sel);
      for (const [look, sel] of [["bar", ".lb-rest-bar"], ["half", ".lb-rest-half"], ["ring", ".lb-rest-ring"], ["fill", ".lb-rest-level"], ["plates", ".lb-rest-plates"], ["blocks", ".lb-rest-blocks"]]) {
        await page.evaluate(l => { WorkoutLogger.setSettings({ restStyle: l }); WorkoutLogger.previewRest(30); }, look);
        await page.waitForTimeout(80);
        assert.ok(await vis(".lb-rest:not([hidden]) " + sel), look + " renders");
        assert.strictEqual(await page.evaluate(() => !!document.querySelector(".lb-rest.full[role=dialog]")), look === "ring" || look === "fill", look + " full screen");
        if (look === "ring") {
          await page.click('.lb-rest.full [data-a="restMini"]');
          assert.ok(await vis(".lb-rest:not([hidden]) .lb-rest-bar") && !(await page.$(".lb-rest.full")), "Minimise drops to the bar");
        }
        await page.evaluate(() => [...document.querySelectorAll('[data-a="restSkip"]')].forEach(b => b.offsetParent && b.click()));
      }
      // Your own sound: a WAV from the phone is kept in IndexedDB and becomes the rest sound
      assert.ok(await page.$$eval('[data-act="lbpick"][data-s="restSound"]', b => b.some(x => /Power-up/.test(x.textContent))), "anime-style pack listed");
      await page.setInputFiles("#restSoundFile", { name: "my-clip.wav", mimeType: "audio/wav", buffer: Buffer.from(require("../modules/gym-sounds/gym-sounds.js").wav("knock", 22050)) });
      await page.waitForFunction(() => WorkoutLogger.settings().restSound === "custom", null, { timeout: 5000 });
      assert.ok(await page.$('[data-act="lbpick"][data-k="custom"]'), "Use my sound chip appears");
      assert.strictEqual(await page.evaluate(() => GymSounds.customInfo().name), "my-clip.wav");
      await page.click('[data-act="lbsndclear"]');
      await page.waitForFunction(() => !GymSounds.customInfo() && WorkoutLogger.settings().restSound === "restDone", null, { timeout: 5000 });
      await page.evaluate(() => WorkoutLogger.setSettings({ restSound: "boxing" }));
      await page.evaluate(() => { played.length = 0; window.buzz = []; navigator.vibrate = ms => { if (typeof ms === "number") buzz.push(ms); return true; }; WorkoutLogger.setSettings({ restStyle: "plates", sound: true, vibrate: false }); WorkoutLogger.previewRest(5); });
      await page.waitForFunction(() => played.length > 0, null, { timeout: 8000 });
      assert.deepStrictEqual(await page.evaluate(() => played), ["boxing"], "rest over plays the picked sound");
      assert.deepStrictEqual(await page.evaluate(() => buzz), [120, 120, 220], "buzz at 3, 2 and 1 before the sound");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("settings and friends: the sign-in button opens the sign-in sheet (build 119-137 shipped it dead)", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      // Device-only mode with a cloud config present: Settings and Friends offer "Sign in or create account".
      await page.evaluate(() => { window.connectCalls = 0; CloudStore.connect = () => { connectCalls++; return Promise.resolve(null); }; });
      for (const tab of ["settings", "friends"]) {
        await go(page, tab);
        const btn = await page.$('#main [data-act="cloudsignin"]');
        assert.ok(btn, tab + " shows the sign-in button");
        await btn.click();
        await page.waitForTimeout(100);
      }
      assert.strictEqual(await page.evaluate(() => connectCalls), 2, "each tap opens the sign-in flow");
      assert.strictEqual(await page.$eval('#main [data-act="cloudsignin"]', b => b.disabled), false, "button is usable again after 'Use without an account'");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("guide: search filters sections and jump chips exist; progress has five sections", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await go(page, "guide");
      assert.ok((await page.$$('.jump .chip')).length >= 7, "jump chips");
      await page.fill("#libq", "creatine"); await page.waitForTimeout(150);
      const cards = await page.$$eval('#main .card.guide h3', els => els.map(e => e.textContent));
      assert.deepStrictEqual(cards, ["Supplements"]);
      await go(page, "progress");
      const tabs = await page.$$eval('.subnav [data-act="ptab"]', els => els.map(e => e.textContent));
      assert.deepStrictEqual(tabs, ["Your day", "Weight", "Lifts", "Food", "Reviews"]);
      await page.click('[data-act="ptab"][data-k="reviews"]'); await page.waitForTimeout(100);
      assert.ok(await page.$('details.fold[data-keep="f:wr"]'), "weekly report folded under Reviews");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("warm light look: coral accent by default, warm neutrals in light and dark, cards rise in on a tab change", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      const read = () => page.evaluate(() => { const cs = getComputedStyle(document.documentElement); return { accent: document.documentElement.dataset.accent, bg: cs.getPropertyValue("--bg").trim(), protein: cs.getPropertyValue("--protein").trim(), rise: document.querySelectorAll("#main > .anim-rise").length }; });
      const light = await read();
      assert.strictEqual(light.accent, "coral");
      assert.strictEqual(light.bg.toUpperCase(), "#F7F5F0");
      assert.strictEqual(light.protein.toUpperCase(), "#0F8B8D");
      await page.emulateMedia({ colorScheme: "dark" }); await page.waitForTimeout(50);
      const dark = await read();
      assert.strictEqual(dark.bg.toUpperCase(), "#15120F");
      await go(page, "food");
      assert.ok((await read()).rise > 0, "cards get the rise animation after a tab change");
      await go(page, "settings");
      const chips = await page.$$eval('[data-act="accent"]', els => els.map(e => e.dataset.k));
      assert.deepStrictEqual(chips, ["coral", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "white"]);
      const labels = await page.$$eval('[data-act="accent"]', els => els.map(e => e.textContent.trim()));
      assert.strictEqual(labels[0], "Default", "the warm brown stays the default choice");
      assert.ok(labels.every(l => !/kg/.test(l)), "colour names, not plate weights: " + labels.join(", "));
      await page.click('[data-act="accent"][data-k="blue"]');
      await page.waitForTimeout(300);
      const blue = await page.evaluate(() => ({ a: document.documentElement.dataset.accent, v: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(), on: document.querySelector('[data-act="accent"][data-k="blue"]').getAttribute("aria-pressed") }));
      assert.strictEqual(blue.a, "blue");
      assert.ok(["#1F5FD1", "#6B9BF5"].includes(blue.v.toUpperCase()), "accent recolours the app: " + blue.v);
      assert.strictEqual(blue.on, "true");
      await page.click('[data-act="accent"][data-k="coral"]');
      await page.waitForTimeout(300);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("new account: Today and Quick log offer no plan of ours; a picked template is next and Today does not crash on its name", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      const today = await page.evaluate(() => document.getElementById("main").textContent);
      assert.ok(/No workout plan yet/.test(today) && !/Which session is today|Push A/.test(today), "Today has no Push / Pull / Lower chips: " + today.slice(0, 160));
      // Quick log with no templates: no Push / Pull / Lower picker either
      await page.evaluate(() => { view.trainMode = "quick"; view.tab = "train"; render(); });
      const quick = await page.evaluate(() => document.getElementById("main").textContent);
      assert.ok(/No templates yet/.test(quick) && !/Push A/.test(quick), "Quick log has no picker of ours: " + quick.slice(0, 160));
      // One template of their own (Upper), never trained: it is what Today and Train suggest, and Today renders it (no PROGRAM lookup).
      await page.evaluate(() => { const t = { id: "upper", name: "Upper", folder: "My templates", order: 1, notes: "", exercises: [{ exId: "bench-press-barbell", unit: "kg", notes: "", sets: [{ t: "n", w: 60, r: 10 }] }] }; localStorage.setItem("lb:lb_templates", JSON.stringify({ upper: t })); localStorage.setItem("aziz-cut-tmode", "full"); localStorage.setItem("aziz-cut-tab", "today"); });
      await page.reload(); await page.waitForFunction(() => document.querySelector("#main").children.length > 0);
      await page.evaluate(() => { const b = document.querySelector('.gs-wrap [data-gs="skip"]'); if (b) b.click(); });
      await go(page, "train");
      await page.waitForFunction(() => document.querySelectorAll('#lbHost [data-a="tplPreview"]').length === 1);
      assert.strictEqual(await page.$eval("#lbHost .lb-next h3", e => e.textContent), "Upper", "Train: the template they added is up next");
      await go(page, "today");
      const t2 = await page.evaluate(() => document.getElementById("main").textContent);
      assert.ok(/Upper/.test(t2) && /1 exercises|Your template/.test(t2) && !/Push A/.test(t2), "Today shows their template: " + JSON.stringify({ upper: /Upper/.test(t2), count: /1 exercises|Your template/.test(t2), ppl: /Push A/.test(t2), around: t2.slice(Math.max(0, t2.indexOf("Upper") - 80), t2.indexOf("Upper") + 120) }));
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("rest timer setting: exercises with their own rest time are listed in Settings and one tap puts them on the Settings times", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await page.evaluate(() => { const t = { id: "upper", name: "Upper", folder: "My templates", order: 1, notes: "", exercises: [{ exId: "bench-press-barbell", unit: "kg", notes: "", rest: 60, sets: [{ t: "n", w: 60, r: 10 }, { t: "n", w: 60, r: 8, rest: 45 }] }, { exId: "bicep-curl-dumbbell", unit: "kg", notes: "", sets: [{ t: "n", w: 12, r: 10 }] }] }; localStorage.setItem("lb:lb_templates", JSON.stringify({ upper: t })); localStorage.setItem("aziz-cut-tmode", "full"); });
      await page.reload(); await page.waitForFunction(() => document.querySelector("#main").children.length > 0);
      await page.evaluate(() => { const b = document.querySelector('.gs-wrap [data-gs="skip"]'); if (b) b.click(); });
      await go(page, "settings");
      await page.waitForFunction(() => !!document.querySelector('[data-act="restown"]'));
      assert.ok(/1 exercise keeps its own rest time/.test(await page.evaluate(() => document.getElementById("main").textContent)), "Settings names the exercise that ignores the times");
      page.once("dialog", d => d.accept());
      await page.evaluate(() => document.querySelector('[data-act="restown"]').click());
      await page.waitForFunction(() => !document.querySelector('[data-act="restown"]'));
      await page.waitForFunction(() => { const t = JSON.parse(localStorage.getItem("lb:lb_templates") || "{}").upper; return t && t.exercises[0].rest === undefined; });
      const tpl = await page.evaluate(() => JSON.parse(localStorage.getItem("lb:lb_templates")).upper);
      assert.deepStrictEqual(tpl.exercises[0].sets, [{ t: "n", w: 60, r: 10 }, { t: "n", w: 60, r: 8 }], "weights and reps are kept, only the rest times go");
      assert.strictEqual(tpl.exercises.length, 2);
      assert.strictEqual(await page.evaluate(() => WorkoutLogger.restOwn().count), 0);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("ticking sets never hides a row: every template, every set (Aziz's bench warm-ups vanished after the 4th tick)", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await openTrain(page);
      const tap = (a, id) => page.evaluate(([a, id]) => { const b = [...document.querySelectorAll(`[data-a="${a}"]` + (id ? `[data-id="${id}"]` : ""))].filter(e => e.offsetParent).pop(); if (b) b.click(); return !!b; }, [a, id]);
      const tpls = await page.$$eval('[data-a="tplPreview"]', b => [...new Set(b.map(e => e.dataset.id))]);
      assert.ok(tpls.length >= 6, "all program templates listed (" + tpls.length + ")");
      let checked = 0;
      for (const id of tpls) {
        await tap("tplPreview", id); await page.waitForTimeout(80);
        await tap("startTpl"); await page.waitForSelector('[data-a="check"]');
        const rows = () => page.$$eval('.lb-setrow[data-si]', r => r.filter(e => e.offsetParent).map(e => e.dataset.ei + ":" + e.dataset.si));
        const all = await rows();
        assert.ok(all.length > 0, id + " has sets");
        for (const key of all) {
          const [ei, si] = key.split(":");
          await page.evaluate(([ei, si]) => {
            const row = document.querySelector(`.lb-setrow[data-ei="${ei}"][data-si="${si}"]`);
            row.querySelectorAll("input.lb-cell").forEach(c => { if (!c.value && !c.placeholder) { c.value = "1"; c.dispatchEvent(new Event("input", { bubbles: true })); } });
            row.querySelector('[data-a="check"]').click();
          }, [ei, si]);
          await page.waitForTimeout(20);
          const now = await rows();
          assert.deepStrictEqual(now, all, `${id}: ticking set ${key} changed the visible rows`);
          assert.ok(await page.evaluate(([ei, si]) => document.querySelector(`.lb-setrow[data-ei="${ei}"][data-si="${si}"]`).classList.contains("done"), [ei, si]), `${id}: set ${key} shows as done`);
          checked++;
        }
        await page.evaluate(() => [...document.querySelectorAll('[data-a="restSkip"]')].forEach(b => b.offsetParent && b.click()));
        await page.evaluate(() => WorkoutLogger && document.querySelector('[data-a="askCancel"]').click());
        await tap("cancelLive"); await page.waitForTimeout(100);
        await page.waitForSelector('[data-a="tplPreview"]');
      }
      assert.ok(checked > 50, "ticked " + checked + " sets");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("Today tiles take you to their section: Water tile scrolls to the Water card, its chips still add water", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      const visible = sel => page.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight - 100; }, sel);
      assert.ok(!(await visible("#waterCard")), "Water card starts below the fold");
      await page.click(".dd-water .dd-cap1");
      await page.waitForTimeout(900);
      assert.ok(await visible("#waterCard"), "tapping the Water tile scrolls to the Water card");
      const before = await page.evaluate(() => getDay(TODAY).water);
      await page.click('.dd-water [data-act="water"][data-ml="250"]');
      assert.strictEqual(await page.evaluate(() => getDay(TODAY).water), before + 250, "the cell's + button still adds water");
      for (const [tile, target] of [[".dd-weight", "#wkg"], ['[data-act="dd-focus"][data-target="sleepH"]', "#sleepH"]]) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.click(tile);
        await page.waitForTimeout(900);
        assert.ok(await visible(target), `${tile} scrolls to ${target}`);
      }
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("navigation setting: bottom bar and both, flashes after a change, demos start collapsed, list view once", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await go(page, "settings");
      assert.strictEqual(await page.evaluate(() => document.documentElement.dataset.nav), "bottom", "bottom bar is the default");
      await page.click('[data-act="navset"][data-k="drawer"]'); await page.waitForTimeout(100);
      const dr = await page.evaluate(() => ({ nav: document.documentElement.dataset.nav, menu: getComputedStyle(document.getElementById("menuBtn")).display }));
      assert.strictEqual(dr.nav, undefined); assert.notStrictEqual(dr.menu, "none", "Side menu brings the ☰ button back");
      await page.click('[data-act="navset"][data-k="bottom"]'); await page.waitForTimeout(150);
      const b = await page.evaluate(() => ({ nav: document.documentElement.dataset.nav, bar: getComputedStyle(document.getElementById("bottomNav")).display, menu: getComputedStyle(document.getElementById("menuBtn")).display, pref: S.docs.prefs.main.nav }));
      assert.deepStrictEqual(b, { nav: "bottom", bar: "flex", menu: "none", pref: "bottom" });
      await page.click('#bottomNav button[data-tab="food"]'); await page.waitForTimeout(200);
      assert.strictEqual(await page.evaluate(() => view.tab + ":" + document.querySelector('#bottomNav button[aria-current="page"]').dataset.tab), "food:food");
      await page.evaluate(() => document.querySelector('[data-act="eat"]').click()); await page.waitForTimeout(80);
      assert.ok(await page.evaluate(() => document.querySelectorAll(".mbar .eaten.flash").length) >= 1, "macro bars glow after ticking food");
      await page.click('#bottomNav button[data-more]'); await page.waitForTimeout(100);
      assert.strictEqual(await page.evaluate(() => document.getElementById("drawer").hidden), false, "More opens the menu");
      // The ☰ button is hidden in bottom mode, so Settings is reached through More.
      await page.click("#openSettings"); await page.waitForTimeout(150);
      await page.click('#main .setnav [data-p="appearance"]'); await page.waitForTimeout(100);
      await page.click('[data-act="navset"][data-k="both"]'); await page.waitForTimeout(100);
      const both = await page.evaluate(() => ({ nav: document.documentElement.dataset.nav, menu: getComputedStyle(document.getElementById("menuBtn")).display, guide: getComputedStyle(document.querySelector('#bottomNav button[data-tab="guide"]')).display, more: getComputedStyle(document.querySelector('#bottomNav button[data-more]')).display }));
      assert.strictEqual(both.nav, "both"); assert.notStrictEqual(both.menu, "none", "menu button stays in Both mode"); assert.notStrictEqual(both.guide, "none"); assert.strictEqual(both.more, "none");
      await page.click('[data-act="navset"][data-k="drawer"]'); await page.waitForTimeout(100);
      assert.strictEqual(await page.evaluate(() => document.documentElement.dataset.nav), undefined);
      // Text size slider scales every rem-sized thing from the 15px base and is saved in prefs.
      const fs = () => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
      assert.strictEqual(await fs(), 15, "default text size is the compact 15px base");
      await page.evaluate(() => { const r = document.getElementById("uiScale"); r.value = "0.85"; r.dispatchEvent(new Event("input", { bubbles: true })); r.dispatchEvent(new Event("change", { bubbles: true })); });
      await page.waitForTimeout(100);
      assert.ok(Math.abs(await fs() - 12.75) < 0.01, "slider shrinks the text");
      assert.strictEqual(await page.evaluate(() => S.docs.prefs.main.uiScale), 0.85, "text size is saved");
      await page.click('[data-act="scalereset"]'); await page.waitForTimeout(100);
      assert.strictEqual(await fs(), 15, "Reset goes back to the default size");
      await openTrain(page);
      const lg = await page.evaluate(async () => { const s = WorkoutLogger.settings(); const btn = [...document.querySelectorAll('#lbHost [data-a="startTplName"],#lbHost [data-a="startTpl"]')][0]; btn.click(); await new Promise(r => setTimeout(r, 400)); const cards = () => [...document.querySelectorAll(".lb-live-body .ea-card")].filter(c => !c.closest(".wu")).length; const wu = document.querySelector(".lb-live-body details.wu"); const warm = wu ? { open: wu.open, demos: wu.querySelectorAll(".ea-card.ea-mini").length } : null; const tog = document.querySelectorAll(".lb-live-body .lb-demo-toggle").length, before = cards(); const t = document.querySelector(".lb-live-body .lb-demo-toggle"); if (t) t.click(); await new Promise(r => setTimeout(r, 200)); return { gym: s.gym, listOnce: s.listOnce, tog, before, after: cards(), warm }; });
      assert.strictEqual(lg.gym, false, "live workouts open in List view");
      assert.strictEqual(lg.listOnce, true);
      assert.ok(lg.tog > 0 && lg.before === 0 && lg.after === 1, "demos start collapsed and one opens on tap: " + JSON.stringify(lg));
      // Warm-up matched to the day's muscles (modules/exercise-match): a closed card at the top with 2+ small demos
      assert.ok(lg.warm && lg.warm.open === false && lg.warm.demos >= 2, "warm-up card starts closed with demos: " + JSON.stringify(lg.warm));
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("rest timer: the last set of an exercise shows the next exercise's demo in the rest panel; a set with more to come does not", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await openTrain(page);
      const r = await page.evaluate(async () => {
        const b = document.createElement("button"); b.dataset.a = "startTpl"; b.dataset.id = "push-a"; document.getElementById("lbHost").appendChild(b); b.click(); b.remove(); await new Promise(r => setTimeout(r, 300));
        const rows = [...document.querySelectorAll('.lb-live-body .lb-chk[data-ei="0"]')];
        document.querySelectorAll('.lb-live-body .lb-setrow:not(.head)').forEach(r => [["w", "60"], ["r", "10"]].forEach(([k, v]) => { const i = r.querySelector(`input[data-k="${k}"]`); if (i) { i.value = v; i.dispatchEvent(new Event("input", { bubbles: true })); } }));
        const tick = async si => { const x = document.querySelector(`.lb-live-body .lb-chk[data-ei="0"][data-si="${si}"]`); if (x && x.getAttribute("aria-pressed") !== "true") x.click(); await new Promise(r => setTimeout(r, 150)); };
        await tick(rows[0].dataset.si);
        const mid = document.querySelectorAll(".lb-rest .ea-mini").length;
        for (const c of rows.slice(1)) await tick(c.dataset.si);
        const closed = document.querySelectorAll(".lb-rest .ea-mini").length, pill = document.querySelector('.lb-rest [data-a="restDemo"][data-v="1"]');
        if (pill) pill.click(); await new Promise(r => setTimeout(r, 150));
        const card = document.querySelector(".lb-rest .ea-mini"), remembered = WorkoutLogger.settings().restDemo;
        const hide = document.querySelector('.lb-rest [data-a="restDemo"][data-v="0"]'); if (hide) hide.click(); await new Promise(r => setTimeout(r, 150));
        return { n: rows.length, mid, closed, pill: !!pill, next: card && card.dataset.ea, remembered, hidden: document.querySelectorAll(".lb-rest .ea-mini").length, rest: !!document.querySelector(".lb-rest:not([hidden])") };
      });
      assert.ok(r.pill && r.closed === 0, "the demo starts closed behind a pill: " + JSON.stringify(r));
      assert.ok(r.remembered === true && r.hidden === 0, "opening is remembered and Hide demo closes it: " + JSON.stringify(r));
      assert.ok(r.n >= 2 && r.rest, "rest runs after the last set: " + JSON.stringify(r));
      assert.strictEqual(r.mid, 0, "no demo while more sets of the same exercise are left");
      assert.ok(r.next, "the next exercise's demo plays during the rest: " + JSON.stringify(r));
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("workout logger: the green 'Beat last time' line shows for a lift done before, in List view and after ticking a set", async () => {
      // Regression guard (Aziz, Nov 3): this motivating line must never silently vanish from the live workout.
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await openTrain(page);
      const startPushA = () => page.evaluate(async () => { const b = document.createElement("button"); b.dataset.a = "startTpl"; b.dataset.id = "push-a"; document.getElementById("lbHost").appendChild(b); b.click(); b.remove(); await new Promise(r => setTimeout(r, 300)); });
      const hints = () => page.evaluate(() => [...document.querySelectorAll(".lb-live-body .lb-hint")].map(e => e.textContent));
      await startPushA();
      assert.deepStrictEqual(await hints(), [], "no line before there is any history");
      // Log 60 kg × 10 on every working set of Push A, tick them all and finish.
      await page.evaluate(async () => {
        document.querySelectorAll(".lb-live-body .lb-setrow:not(.head)").forEach(r => [["w", "60"], ["r", "10"]].forEach(([k, v]) => { const i = r.querySelector(`input[data-k="${k}"]`); if (i) { i.value = v; i.dispatchEvent(new Event("input", { bubbles: true })); } }));
        for (const c of [...document.querySelectorAll(".lb-live-body .lb-chk")]) { const x = document.querySelector(`.lb-chk[data-ei="${c.dataset.ei}"][data-si="${c.dataset.si}"]`); if (x && x.getAttribute("aria-pressed") !== "true") x.click(); }
        document.querySelector('[data-a="finish"]').click(); await new Promise(r => setTimeout(r, 200));
        const keep = document.querySelector('[data-a="finishSave"][data-upd="0"]'); if (keep) keep.click(); await new Promise(r => setTimeout(r, 200));
        document.querySelectorAll('[data-a="closeSheet"]').forEach(b => b.click());
      });
      await startPushA();
      const h = await hints();
      assert.ok(h.length >= 3, "every weighted lift from last time gets the line: " + JSON.stringify(h));
      assert.ok(h.includes("Beat last time: aim for 60 kg × 11 on one set."), JSON.stringify(h));
      assert.strictEqual(await page.evaluate(() => getComputedStyle(document.querySelector(".lb-live-body .lb-hint")).display), "block", "and it is visible");
      await page.evaluate(() => document.querySelector(".lb-live-body .lb-chk").click()); await page.waitForTimeout(150);
      assert.strictEqual((await hints()).length, h.length, "ticking a set keeps the line");
      // F3 (Nov 30): each line has a "Why this?" row with the last session it used, and Use / Ignore.
      const why = await page.evaluate(async () => {
        const rows = [...document.querySelectorAll(".lb-live-body details.lb-why")];
        const use = rows.map(d => d.querySelector('[data-a="hintUse"]')).find(b => b && b.dataset.ei !== "0");
        const ei = use.dataset.ei, block = use.closest(".lb-exblock"), text = use.closest("details").textContent;
        const vals = k => [...block.querySelectorAll(`.lb-setrow:not(.head) input[data-k="${k}"]`)].map(i => i.value);
        const before = vals("w");
        use.click(); await new Promise(r => setTimeout(r, 150));
        const blk2 = document.querySelector(`.lb-exblock[data-ei="${ei}"]`);
        const after = { w: [...blk2.querySelectorAll('.lb-setrow:not(.head) input[data-k="w"]')].map(i => i.value), r: [...blk2.querySelectorAll('.lb-setrow:not(.head) input[data-k="r"]')].map(i => i.value) };
        const n = document.querySelectorAll(".lb-live-body .lb-hint").length;
        document.querySelector(`.lb-exblock[data-ei="${ei}"] [data-a="hintHide"]`).click(); await new Promise(r => setTimeout(r, 150));
        return { rows: rows.length, text, before, after, n, hidden: document.querySelectorAll(".lb-live-body .lb-hint").length, still: !!document.querySelector(`.lb-exblock[data-ei="${ei}"] .lb-hint`) };
      });
      assert.strictEqual(why.rows, h.length, "every hint has a Why row");
      assert.match(why.text, /Last time \(.+\): 60×10/, "it names the session it used");
      assert.match(why.text, /lowest set at 60 kg was 10 reps/);
      assert.ok(why.before.every(v => v === ""), "sets start empty");
      assert.ok(why.after.w.every(v => v === "60"), "Use fills the weight into empty sets: " + JSON.stringify(why.after));
      assert.strictEqual(why.after.r.filter(v => v === "11").length, 1, "and the extra rep on one set only");
      assert.strictEqual(why.hidden, why.n - 1, "Ignore hides only that exercise's line");
      assert.strictEqual(why.still, false);
      // Cancel workout (Aziz, Nov 3): Gym mode and the Finish sheet offer it, it asks first, and it saves nothing.
      await page.evaluate(async () => { document.querySelector('[data-a="gymToggle"]').click(); await new Promise(r => setTimeout(r, 150)); });
      assert.ok(await page.evaluate(() => [...document.querySelectorAll('[data-a="askDiscard"]')].some(b => b.offsetParent)), "Gym mode shows Cancel workout");
      await page.evaluate(async () => { document.querySelector('[data-a="gymToggle"]').click(); await new Promise(r => setTimeout(r, 150)); });
      const sheet = await page.evaluate(async () => {
        const r = document.querySelector(".lb-live-body .lb-setrow:not(.head)"), i = r.querySelector('input[data-k="w"]'); i.value = "99"; i.dispatchEvent(new Event("input", { bubbles: true }));
        document.querySelector('[data-a="finish"]').click(); await new Promise(r => setTimeout(r, 150));
        const ask = [...document.querySelectorAll('[data-a="askDiscard"]')].pop(); if (!ask) return null; ask.click(); await new Promise(r => setTimeout(r, 150));
        const conf = [...document.querySelectorAll('[data-a="cancelLiveFromSheet"]')].pop(), txt = conf && conf.closest('[role="dialog"], .lb-sheet') ? conf.closest('[role="dialog"], .lb-sheet').textContent : '';
        if (conf) conf.click(); await new Promise(r => setTimeout(r, 200));
        return { txt, active: localStorage.getItem("lb_active") };
      });
      assert.ok(sheet, "the Finish sheet offers Cancel workout");
      assert.match(sheet.txt, /Nothing from it will be saved/, "it asks before discarding");
      assert.strictEqual(sheet.active, "null", "no workout is in progress afterwards");
      await startPushA();
      assert.ok((await hints()).includes("Beat last time: aim for 60 kg × 11 on one set."), "the cancelled 99 kg session was not saved and the past workout is untouched");
      // Train page (workout hidden): Finish workout / End workout sit under the Resume bar; End asks, then discards.
      const end = await page.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        document.querySelector('[data-a="minimize"]').click(); await w(150);
        const fin = !!document.querySelector('[data-a="barFinish"]'), b = document.querySelector('[data-a="barEnd"]'); if (!b) return { fin };
        b.click(); await w(150);
        const c = [...document.querySelectorAll('[data-a="cancelLiveFromSheet"]')].pop(); if (c) c.click(); await w(200);
        return { fin, asked: !!c, active: localStorage.getItem("lb_active"), bar: !!document.querySelector('[data-a="barEnd"]') };
      });
      assert.deepStrictEqual(end, { fin: true, asked: true, active: "null", bar: false }, "Train page Finish/End workout");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("goal setup: opens first for a new install, Skip is remembered, Settings reruns it, the result applies only on confirm", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], null, { keepSetup: true });
      assert.ok(await page.$('.gs-wrap[role="dialog"]'), "a fresh install starts on the questionnaire");
      // Regression (Aziz, Nov 2): on a signed-in phone the local cache is empty until the cloud answers, and the
      // questionnaire opened on every launch. Before the store has decided, an empty cache must not count as "new user".
      const early = await page.evaluate(() => { document.querySelector(".gs-wrap").remove(); gsOpen = null; gsFirstRunChecked = false; storeReady = false; render(); const opened = !!document.querySelector(".gs-wrap"); storeReady = true; render(); return { opened, later: !!document.querySelector(".gs-wrap") }; });
      assert.strictEqual(early.opened, false, "nothing opens while the store is still deciding");
      assert.strictEqual(early.later, true, "and it opens once the store has settled with no data");
      assert.ok(await page.$('.gs-wrap [data-gs="skip"]'), "a new user can skip it");
      await page.click('.gs-wrap [data-gs="skip"]');
      await page.waitForFunction(() => !document.querySelector(".gs-wrap"));
      await page.reload(); await page.waitForFunction(() => document.querySelector("#main").children.length > 0); await page.waitForTimeout(200);
      assert.strictEqual(await page.$(".gs-wrap"), null, "Skip is remembered across opens");
      const seeded = await openApp(browser, PHONES[0], seed, { keepSetup: true });
      assert.strictEqual(await seeded.page.$(".gs-wrap"), null, "someone with entries (Aziz) is never interrupted");
      await go(seeded.page, "settings");
      await seeded.page.click('#main [data-act="goalsetup"]');
      const p2 = seeded.page, before = await p2.evaluate(() => kcalTarget(TODAY));
      const wide = async () => p2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(await p2.$(".gs-wrap"), "Settings → Your numbers → Start opens it");
      assert.ok(await p2.$(".gs-wrap svg.gs-art"), "each step has an illustration");
      await p2.click('.gs-wrap [data-gs="next"]');
      assert.ok(await p2.$(".gs-wrap .gs-err"), "empty answers show what is missing");
      await p2.click('.gs-wrap [data-gs="pick"][data-v="male"]');
      await p2.fill('.gs-wrap [data-gs-f="age"]', "29"); await p2.fill('.gs-wrap [data-gs-f="heightCm"]', "172");
      assert.strictEqual(await p2.$eval('.gs-wrap [data-gs-f="kg"]', i => i.value), "90.1", "weight is prefilled from the latest weigh-in");
      // Optional body fat + waist: method and date are stored, both become Health markers entries
      await p2.evaluate(() => { document.querySelector(".gs-wrap details.gs-more").open = true; });
      await p2.fill('.gs-wrap [data-gs-f="bodyFatPct"]', "22"); await p2.selectOption('.gs-wrap [data-gs-f="bodyFatMethod"]', "calipers"); await p2.fill('.gs-wrap [data-gs-f="waistCm"]', "95");
      assert.ok((await wide()) <= 1, "about step with the optional block fits the phone");
      await p2.click('.gs-wrap [data-gs="next"]'); assert.ok((await wide()) <= 1, "activity step fits the phone");
      await p2.click('.gs-wrap [data-gs="pick"][data-v="moderate"]'); await p2.click('.gs-wrap [data-gs="next"]');
      // Goals are multi-select: lose fat + build muscle is a recomp (no aggressive/extreme pace, protein 2.2 g/kg)
      await p2.click('.gs-wrap [data-gs="goal"][data-v="cut"]'); await p2.click('.gs-wrap [data-gs="goal"][data-v="muscle"]');
      const pressed = await p2.$$eval('.gs-wrap [data-gs="goal"][aria-pressed="true"]', els => els.map(e => e.dataset.v));
      assert.deepStrictEqual(pressed, ["cut", "muscle"], "both goals stay selected");
      await p2.click('.gs-wrap [data-gs="goal"][data-v="maintain"]');
      assert.deepStrictEqual(await p2.$$eval('.gs-wrap [data-gs="goal"][aria-pressed="true"]', els => els.map(e => e.dataset.v)), ["maintain", "muscle"], "a second direction replaces the first");
      await p2.click('.gs-wrap [data-gs="goal"][data-v="cut"]'); await p2.click('.gs-wrap [data-gs="next"]');
      assert.deepStrictEqual(await p2.$$eval('.gs-wrap [data-gs="pick"][data-k="pace"]', els => els.map(e => e.dataset.v)), ["easy", "regular"], "recomp offers only the gentle paces");
      await p2.click('.gs-wrap [data-gs="pick"][data-v="regular"]'); await p2.fill('.gs-wrap [data-gs-f="targetKg"]', "80"); await p2.click('.gs-wrap [data-gs="next"]');
      await p2.waitForSelector(".gs-wrap .gs-hero");
      assert.match(await p2.evaluate(() => document.querySelector(".gs-wrap .gs-sub").textContent), /Lose fat \+ Build muscle/);
      assert.ok((await wide()) <= 1, "result step fits the phone");
      const r = await p2.evaluate(() => ({ hero: document.querySelector(".gs-hero").textContent, ms: document.querySelectorAll(".gs-ms div").length, cmp: !!document.querySelector(".gs-cmp"), kcal: kcalTarget(TODAY), cyc: document.querySelector('.gs-wrap [data-gs-c="cycling"]') ? document.querySelector('.gs-wrap [data-gs-c="cycling"]').checked : null }));
      assert.match(r.hero, /Maintenance about/); assert.ok(r.ms >= 2, "milestones with dates"); assert.ok(r.cmp, "existing numbers are compared, not overwritten");
      assert.strictEqual(r.kcal, before, "nothing changes before confirm");
      const bodyTxt = await p2.evaluate(() => document.querySelector(".gs-wrap .gs-body").textContent);
      assert.match(bodyTxt, /Lean mass about [\d.]+ kg/); assert.match(bodyTxt, /±4 points by calipers/); assert.match(bodyTxt, /not a body-fat measurement/); assert.match(bodyTxt, /treat it as a range/);
      assert.strictEqual(r.cyc, false, "lift-day calorie shift is offered, off by default");
      await p2.click('.gs-wrap [data-gs-c="cycling"]');
      await p2.click('.gs-wrap [data-gs="apply"]');
      await p2.waitForFunction(() => !document.querySelector(".gs-wrap"));
      const after = await p2.evaluate(() => ({ kcal: kcalTarget(TODAY), prof: S.docs.prefs.main.profile, gs: S.docs.prefs.main.goalSetup, floor: KCAL_FLOOR, cyc: S.docs.prefs.main.cycling, base: APPT.kcal }));
      assert.ok(after.base !== before && after.base === after.prof.cutKcal, "confirm applies the calories everywhere");
      assert.strictEqual(after.prof.goalKg, 80); assert.strictEqual(after.gs.answers.goal, "cut"); assert.deepStrictEqual(after.gs.answers.goals, ["cut", "muscle"]); assert.strictEqual(after.gs.result.proteinPerKg, 2.2); assert.strictEqual(after.floor, after.prof.kcalFloor);
      assert.strictEqual(after.cyc && after.cyc.on, true, "ticking the box turns calorie cycling on");
      assert.strictEqual(after.gs.answers.bodyFatPct, 22); assert.strictEqual(after.gs.answers.bodyFatMethod, "calipers"); assert.strictEqual(after.gs.answers.bodyFatAt, await p2.evaluate(() => TODAY)); assert.strictEqual(after.gs.result.tdeeSource, "bodyfat");
      const mk = await p2.evaluate(() => Object.values(S.docs.markers || {}).map(m => [m.preset, (m.entries || []).map(e => e.v)]).sort());
      assert.deepStrictEqual(mk, [["bodyfat", [22]], ["waist", [95]]], "both measurements are logged as health markers once");
      assert.ok(Math.abs(after.kcal - after.base) <= 400 && after.kcal !== after.base, "today's target is the cycled one, lift or rest day");
      // Reviews shows the plan as phases: start, goal, and an optional return to maintenance; nothing mandatory
      await go(p2, "progress"); await p2.click('#main [data-act="ptab"][data-k="reviews"]');
      await p2.waitForSelector("#main .pc-phases");
      const ph = await p2.evaluate(() => ({ kinds: [...document.querySelectorAll("#main .pc-tl li")].map(l => l.className.split(" ")[0]), text: document.querySelector("#main .pc-phases").textContent, wide: document.documentElement.scrollWidth - window.innerWidth }));
      assert.ok(ph.kinds[0] === "start" && ph.kinds.includes("goal") && ph.kinds[ph.kinds.length - 1] === "after", JSON.stringify(ph.kinds));
      assert.match(ph.text, /Maintenance means eating about what you burn/); assert.match(ph.text, /never switches your calories on its own/); assert.doesNotMatch(ph.text, /mandatory/);
      assert.ok(ph.wide <= 1, "phases card fits the phone");
      // Logging a weight a kilo away from the plan's weight offers an update; closer does not.
      await go(p2, "today");
      await p2.fill("#wkg", "90.6"); await p2.click('form[data-form="weight"] button[type=submit]');
      assert.strictEqual(await p2.$(".toast .undo"), null, "0.5 kg moves nothing");
      await p2.fill("#wkg", "89.0"); await p2.click('form[data-form="weight"] button[type=submit]'); await p2.waitForTimeout(100);
      await p2.fill("#wkg", "89.0"); await p2.click('form[data-form="weight"] button[type=submit]');     // outlier guard asks for a second tap
      await p2.waitForSelector(".toast .undo");
      assert.match(await p2.$eval(".toast:has(.undo)", t => t.textContent), /Update your plan/);
      await p2.click(".toast .undo");
      assert.ok(await p2.$(".gs-wrap"), "Update reopens the questionnaire");
      assert.strictEqual(await p2.$eval('.gs-wrap [data-gs-f="kg"]', i => i.value), "89", "with the new weight");
      assert.deepStrictEqual(errors, []); assert.deepStrictEqual(seeded.errors, []);
      await page.close(); await p2.close();
    });

    await t.test("milestones: trend-based weight numbers and workout counts, celebrated once, old ones recorded quietly", async () => {
      // 61 days losing 0.5 kg/wk from 91.9 (the trend passed 90 kg weeks ago) and 10 workouts, the tenth yesterday.
      const seedMs = today => {
        const d = { weights: {}, days: {}, workouts: {}, prefs: {} };
        for (let i = 0; i < 61; i++) { const date = addDays(today, -(60 - i)); d.weights[date] = { date, kg: Math.round((91.9 - 0.5 * i / 7) * 10) / 10 }; }
        for (let i = 0; i < 10; i++) { const date = addDays(today, -(1 + i * 3)); d.workouts[date] = { date, session: "Push A", sets: { "Bench Press": [{ w: 80, r: 8 }] } }; }
        return d;
      };
      const { page, errors } = await openApp(browser, PHONES[0], seedMs);
      await page.evaluate(() => { const a = { sex: "male", age: 29, heightCm: 172, kg: 91.9, activity: "moderate", goal: "cut", pace: "regular", targetKg: 80 }; const start = addDays(TODAY, -60); const r = GoalSetup.compute(a, { today: start }); const p = clone(S.docs.prefs.main || {}); p.profile = { ...(p.profile || {}), ...r.profile }; p.goalSetup = { answers: a, result: r, at: start + "T07:00:00Z" }; put("prefs", "main", p); });
      await page.waitForTimeout(150);
      const st = await page.evaluate(() => ({ toast: [...document.querySelectorAll(".toast")].map(t => t.textContent), seen: Object.keys(S.docs.prefs.main.milestones || {}).sort(), card: document.querySelector('#main details[data-keep="f:ms"]') ? document.querySelector('#main details[data-keep="f:ms"]').textContent : "" }));
      assert.ok(st.seen.includes("kg:90") && st.seen.includes("workouts:10"), JSON.stringify(st.seen));
      assert.ok(st.toast.some(t => /10 workouts logged/.test(t)), "the fresh one (yesterday) is celebrated: " + JSON.stringify(st.toast));
      assert.ok(!st.toast.some(t => /90 kg/.test(t)), "the weeks-old weight milestone is recorded without a toast");
      assert.match(st.card, /90 kg on the trend/); assert.match(st.card, /10 workouts logged/); assert.match(st.card, /Next up:/);
      await page.reload(); await page.waitForFunction(() => document.querySelector("#main").children.length > 0); await page.waitForTimeout(150);
      assert.deepStrictEqual(await page.evaluate(() => [...document.querySelectorAll(".toast")].map(t => t.textContent).filter(t => /logged|on the trend|est\. 1RM|steady/.test(t))), [], "nothing fires twice");
      assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("Sync & backup sheet: phone-only, then a failed cloud write, Retry and close (fake db, no real data)", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await go(page, "settings");
      await page.evaluate(() => document.querySelector('#main [data-act="syncsheet"]').click());
      let st = await page.evaluate(() => ({ text: document.querySelector("#syncSheet").textContent, dialog: document.querySelector("#syncSheet").getAttribute("role"), close: !!document.querySelector('#syncSheet [data-close][aria-label="Close"]'), retry: !!document.querySelector('#syncSheet [data-act="syncretry"]') }));
      assert.match(st.text, /Saved on this phone only/); assert.equal(st.dialog, "dialog"); assert.ok(st.close); assert.equal(st.retry, false);
      await page.evaluate(() => document.querySelector('#syncSheet [data-close]').click());
      assert.equal(await page.evaluate(() => !!document.getElementById("syncSheet")), false);
      // A throwaway in-memory db that refuses writes until told otherwise.
      await page.evaluate(() => {
        window.__fail = true;
        const ref = () => ({ set: async () => { if (window.__fail) { const e = new Error("unavailable"); e.code = "unavailable"; throw e; } }, update: async () => { if (window.__fail) throw new Error("unavailable"); }, delete: async () => {} });
        S.db = { collection: () => ({ doc: ref }) }; S.mode = "sync";
        put("weights", "2099-01-01", { date: "2099-01-01", kg: 80 });
      });
      await page.waitForTimeout(150);
      await page.evaluate(() => document.getElementById("unsaved").click());
      st = await page.evaluate(() => ({ text: document.querySelector("#syncSheet").textContent, wide: document.documentElement.scrollWidth - window.innerWidth }));
      assert.match(st.text, /1 change couldn't reach the cloud/); assert.match(st.text, /Weigh-ins · 2099-01-01: no connection to the server/);
      assert.match(st.text, /Last confirmed by the cloud: not yet on this phone/); assert.match(st.text, /Last backup file/);
      assert.ok(st.wide <= 1, "no sideways scroll at 360 px");
      if (process.env.MIZAN_SHOTS) { await page.waitForTimeout(600); await page.screenshot({ path: path.join(SHOTS, "sync-sheet-360px.png") }); }
      await page.evaluate(() => { window.__fail = false; document.querySelector('#syncSheet [data-act="syncretry"]').click(); });
      await page.waitForFunction(() => /confirmed in the cloud/.test((document.querySelector("#syncSheet .ss-result") || {}).textContent || ""));
      st = await page.evaluate(() => ({ result: document.querySelector("#syncSheet .ss-result").textContent, head: document.querySelector("#syncSheet .ss-head").textContent, left: outbox.size(), badge: document.getElementById("unsaved").hidden, last: localStorage.getItem("aziz-cut-lastConfirmed") }));
      assert.equal(st.result, "Done: all 1 change is confirmed in the cloud.");
      assert.match(st.head, /Everything is confirmed in the cloud/);
      assert.equal(st.left, 0); assert.equal(st.badge, true); assert.ok(+st.last > 0);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("workout: hold an exercise name and drag it to reorder; its sets go with it and nothing opens", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await go(page, "train");
      await page.evaluate(() => document.querySelector('[data-a="startEmpty"]').click()); await page.waitForTimeout(250);
      await page.evaluate(() => document.querySelector('.lb-live [data-a="addEx"]').click()); await page.waitForTimeout(250);
      await page.evaluate(() => [...document.querySelectorAll('.lb-sheet .lb-exrow')].filter(r => !/bike|run|row/i.test(r.textContent)).slice(0, 3).forEach(r => r.click()));
      await page.evaluate(() => document.querySelector('[data-a="pickDone"]').click()); await page.waitForTimeout(250);
      await page.evaluate(() => { document.querySelector('.lb-live-body').scrollTop = 0; const i = document.querySelector('.lb-exblock[data-ei="0"] input[data-k="r"]'); i.value = "12"; i.dispatchEvent(new Event("input", { bubbles: true })); i.dispatchEvent(new Event("change", { bubbles: true })); });
      const names = () => page.evaluate(() => [...document.querySelectorAll(".lb-exblock .lb-exhead .lb-link")].map(x => x.textContent));
      const before = await names();
      const hd = await page.locator('.lb-exblock[data-ei="0"] .lb-exhead .lb-link').boundingBox();
      const cdp = await page.context().newCDPSession(page);
      const x = hd.x + 30, y = hd.y + hd.height / 2;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await page.waitForTimeout(550);
      assert.ok(await page.evaluate(() => document.querySelector(".lb-live").classList.contains("lb-reordering")), "holding folds the list");
      const held = await page.locator(".lb-exblock.dragging").boundingBox();
      for (let i = 1; i <= 15; i++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: held.y + held.height / 2 + i * 14 }] }); await page.waitForTimeout(16); }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForTimeout(300);
      const after = await names();
      assert.deepStrictEqual(after, [before[1], before[2], before[0]], "first exercise dropped at the end");
      const r = await page.evaluate(() => ({ reps: document.querySelector('.lb-exblock[data-ei="2"] input[data-k="r"]').value, folded: document.querySelector(".lb-live").classList.contains("lb-reordering"), sheets: document.querySelectorAll(".lb-sheet").length }));
      assert.strictEqual(r.reps, "12", "the set typed before the drag moved with its exercise");
      assert.strictEqual(r.folded, false); assert.strictEqual(r.sheets, 0, "the hold did not open the exercise");
      // A quick tap still opens the exercise as before.
      await page.waitForTimeout(300);
      const sheetsBefore = await page.evaluate(() => document.querySelectorAll(".lb-sheet").length);
      await page.locator('.lb-exblock[data-ei="0"] .lb-exhead .lb-link').tap(); await page.waitForTimeout(250);
      assert.ok(await page.evaluate(n => document.querySelectorAll(".lb-sheet").length > n, sheetsBefore), "a tap still opens the exercise");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("plan check: two weeks of logs → estimate card with a range, weekly report plan line, apply only on tap", async () => {
      // 28 days of weigh-ins losing 0.15 kg/wk while eating 2,370: slower than the plan's 0.46, so the estimate is lower and a change is offered.
      const seedPlan = today => {
        const d = { weights: {}, days: {}, workouts: {}, prefs: {} };
        for (let i = 0; i < 28; i++) { const date = addDays(today, -(27 - i)); d.weights[date] = { date, kg: Math.round((91.9 - 0.15 * i / 7) * 10) / 10 }; d.days[date] = { date, food: [{ id: "a", name: "Food", kcal: 2370, p: 180, c: 250, f: 65, eaten: true }], water: 0, supps: {}, treadmill: false }; }
        return d;
      };
      const { page, errors } = await openApp(browser, PHONES[0], seedPlan);
      await page.evaluate(() => { const a = { sex: "male", age: 29, heightCm: 172, kg: 91.9, activity: "moderate", goal: "cut", pace: "regular", targetKg: 80 }; const start = addDays(TODAY, -27); const r = GoalSetup.compute(a, { today: start }); const p = clone(S.docs.prefs.main || {}); p.profile = { ...(p.profile || {}), ...r.profile }; p.goalSetup = { answers: a, result: r, at: start + "T07:00:00Z" }; put("prefs", "main", p); });
      await page.waitForTimeout(200);
      const before = await page.evaluate(() => ({ kcal: kcalTarget(TODAY), nudge: !!document.querySelector('#main [data-act="pcgo"]'), R: planCheck() }));
      assert.strictEqual(before.R.status, "ready", JSON.stringify(before.R.reasons));
      assert.strictEqual(before.R.verdict, "offer"); assert.ok(before.nudge, "Today shows the plan-check nudge");
      await page.click('#main [data-act="pcgo"]');
      await page.waitForSelector("#main .pc-card [data-pc=\"apply\"]");
      const card = await page.evaluate(() => ({ text: document.querySelector("#main .pc-card").textContent, wide: document.documentElement.scrollWidth - window.innerWidth, wr: document.querySelector("#main .wr-verdict") ? document.querySelector("#main .wr-verdict").textContent : "" }));
      assert.match(card.text, /Estimated maintenance/); assert.match(card.text, /about [\d,]+–[\d,]+ kcal/); assert.match(card.text, /Nothing changes unless you tap/);
      assert.ok(card.wide <= 1, "plan check card fits the phone");
      await page.evaluate(() => { const f = document.querySelector('#main details[data-keep="f:wr"]'); if (f) f.open = true; });
      const wr = await page.evaluate(() => document.querySelector("#main .wr-verdict") ? document.querySelector("#main .wr-verdict").textContent : "");
      assert.match(wr, /Plan: lose about 0.46 kg a week/); assert.match(wr, /Slower than planned|On plan|Faster/); assert.doesNotMatch(wr, /water likely/);
      // "Ask again in a week" changes nothing; "Use N kcal" applies and keeps the start date
      await page.click('#main .pc-card [data-pc="later"]');
      await page.waitForTimeout(150);
      const later = await page.evaluate(() => ({ kcal: kcalTarget(TODAY), rc: S.docs.prefs.main.goalSetup.recheck.decision, card: document.querySelector("#main .pc-card").textContent }));
      assert.strictEqual(later.kcal, before.kcal); assert.strictEqual(later.rc, "later"); assert.match(later.card, /reminded on/);
      await page.evaluate(() => { const p = clone(S.docs.prefs.main); delete p.goalSetup.recheck; put("prefs", "main", p); });
      await page.waitForSelector('#main .pc-card [data-pc="apply"]');
      await page.click('#main .pc-card [data-pc="apply"]');
      await page.waitForTimeout(150);
      const after = await page.evaluate(() => ({ kcal: kcalTarget(TODAY), prof: S.docs.prefs.main.profile, gs: S.docs.prefs.main.goalSetup, card: document.querySelector("#main .pc-card").textContent }));
      assert.ok(after.kcal < before.kcal && after.kcal === after.prof.cutKcal, "applied calories drive the day target: " + after.kcal);
      assert.strictEqual(after.prof.start, addDays(await page.evaluate(() => TODAY), -27), "plan start date is kept");
      assert.strictEqual(after.gs.result.profile.goalKg, 80); assert.strictEqual(after.gs.recheck.decision, "apply");
      assert.match(after.card, /changed to [\d,]+ kcal/);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("food search: cooked rice -> 150 g logged with its source, unknown macros stay unknown, no ml/g inventions", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await go(page, "food");
      await page.click('button[data-act="foodadd"]'); await page.waitForTimeout(150);
      await page.click('button[data-act="foodtab"][data-k="search"]'); await page.waitForTimeout(150);
      await page.fill("#flq", "cooked rice"); await page.waitForTimeout(350);
      const first = await page.$eval(".fl-item .fl-nm", e => e.textContent.replace(/\s+/g, " ").trim());
      assert.match(first, /^Rice, white, cooked .*Typical values \(estimate\)/);
      await page.click(".fl-item"); await page.waitForTimeout(150);
      await page.fill("#flamt", "150 g"); await page.waitForTimeout(100);
      const nums = await page.$eval("#flnums", e => e.textContent.replace(/\s+/g, " ").trim());
      assert.match(nums, /^195kcal4(\.1)?protein42\.3carbs0\.5fat 150 g/, nums); // 130 kcal per 100 g × 1.5
      await page.fill("#flamt", "100 ml"); await page.waitForTimeout(100);
      assert.match(await page.$eval("#flnums", e => e.textContent), /Use .*grams/, "a per-100 g food refuses millilitres");
      // the unit is chosen from the list next to the amount (Dec 8): only units the food supports, amount converted
      await page.selectOption("#flunit", "g"); await page.waitForTimeout(100); await page.fill("#flamt", "300"); await page.waitForTimeout(100);
      assert.strictEqual(await page.inputValue("#flamt"), "300");
      const unitOpts = await page.$$eval("#flunit option", os => os.map(o => o.value));
      assert.ok(unitOpts.includes("g") && unitOpts.includes("oz") && !unitOpts.includes("ml"), "rice: grams and ounces, no millilitres: " + unitOpts);
      await page.selectOption("#flunit", "oz"); await page.waitForTimeout(100);
      assert.strictEqual(await page.inputValue("#flamt"), "10.58");
      assert.match(await page.$eval("#flnums", e => e.textContent.replace(/\s+/g, " ")), /390kcal.*10\.58 oz \(299\.9 g\)/);
      const amtBox = await page.$eval(".fl-amt", e => { const r = e.getBoundingClientRect(); return r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; });
      assert.ok(amtBox, "amount and unit fit the phone width");
      await page.fill("#flamt", "150 g"); await page.waitForTimeout(100);
      await page.click('[data-fl="add"]'); await page.waitForTimeout(300);
      const row = await page.evaluate(() => S.docs.days[TODAY].food.find(i => /Rice, white, cooked/.test(i.name)));
      assert.ok(row, "row logged"); assert.strictEqual(row.kcal, 195); assert.strictEqual(row.grams, 150); assert.strictEqual(row.est, true); assert.strictEqual(row.eaten, false);
      assert.strictEqual(row.src.kind, "catalog"); assert.strictEqual(row.src.grade, "estimate"); assert.strictEqual(row.src.basis, "100 g");
      assert.ok((await page.evaluate(() => Object.keys(S.docs.prefs.main.foodRecents || {}))).includes("cat:rice-white-cooked"), "recent remembered");
      // The USDA button goes through the service; with no service address the card says so and local results stay.
      await page.fill("#flq", "salmon"); await page.waitForTimeout(350);
      await page.click('[data-fl="search"]'); await page.waitForTimeout(300);
      const hint = await page.$eval("#flres", e => e.textContent);
      assert.match(hint, /USDA: (the Mizan service address is not set|sign in to Mizan to search)/); assert.ok(await page.$(".fl-item"), "local salmon still listed");
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(wide <= 1, "search sheet scrolls sideways by " + wide);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("recipes: ingredients from search, servings and weighed batch, logged by grams; save my version comes first", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await go(page, "food");
      await page.click('button[data-act="foodadd"]'); await page.waitForTimeout(150);
      await page.click('button[data-act="foodtab"][data-k="saved"]'); await page.waitForTimeout(150);
      await page.click('[data-act="rc-new"]'); await page.waitForTimeout(200);
      await page.fill("#rcName", "Test stew"); await page.fill("#rcServ", "4");
      await page.fill("#flq", "chicken breast"); await page.waitForTimeout(350); await page.click(".fl-item"); await page.waitForTimeout(150);
      await page.fill("#flamt", "600 g"); await page.click('[data-fl="add"]'); await page.waitForTimeout(250);
      await page.click('[data-rc="tab"][data-k="add"]'); await page.waitForTimeout(150);
      await page.fill("#flq", "cooked rice"); await page.waitForTimeout(350); await page.click(".fl-item"); await page.waitForTimeout(150);
      await page.fill("#flamt", "800 g"); await page.click('[data-fl="add"]'); await page.waitForTimeout(250);
      let tot = await page.$eval("#rcTotals", e => e.textContent.replace(/\s+/g, " "));
      assert.match(tot, /Whole recipe ?2030 kcal/); assert.match(tot, /Weigh the finished dish/, "no per-gram figure before the batch is weighed");
      await page.fill("#rcBatch", "1200"); await page.waitForTimeout(150);
      tot = await page.$eval("#rcTotals", e => e.textContent.replace(/\s+/g, " "));
      assert.match(tot, /Per 100 g cooked ?169 kcal/); // 2030 / 1200 × 100
      await page.click('[data-rc="save"]'); await page.waitForTimeout(300);
      const saved = await page.evaluate(() => S.docs.recipes["test-stew"]);
      assert.ok(saved, "recipe saved under its name"); assert.strictEqual(saved.ingredients.length, 2); assert.strictEqual(saved.batchG, 1200);
      await page.click(".rc-item"); await page.waitForTimeout(250);
      await page.fill("#flamt", "300 g"); await page.waitForTimeout(100);
      assert.match(await page.$eval("#flnums", e => e.textContent.replace(/\s+/g, " ")), /^508 ?kcal/); // 2030 ÷ 4 servings = 300 g each
      await page.click('[data-fl="add"]'); await page.waitForTimeout(250);
      const row = await page.evaluate(() => S.docs.days[TODAY].food.find(i => /Test stew/.test(i.name)));
      assert.strictEqual(row.kcal, 508); assert.strictEqual(row.grams, 300); assert.strictEqual(row.src.kind, "recipe"); assert.strictEqual(row.est, true);
      // Save my version: a corrected labneh becomes a personal product and ranks first
      await page.click('button[data-act="foodtab"][data-k="search"]'); await page.waitForTimeout(150);
      await page.fill("#flq", "labneh"); await page.waitForTimeout(350); await page.click(".fl-item"); await page.waitForTimeout(150);
      await page.click('[data-fl="custom"]'); await page.waitForTimeout(100);
      await page.fill("#flcName", "My labneh"); await page.fill("#flcK", "190"); await page.fill("#flcP", "7"); await page.fill("#flcC", "4"); await page.fill("#flcF", "16");
      await page.click('[data-fl="customsave"]'); await page.waitForTimeout(300);
      await page.fill("#flq", "labneh"); await page.waitForTimeout(350);
      const names = await page.$$eval(".fl-item .fl-nm", els => els.map(e => e.textContent.replace(/\s+/g, " ").trim()));
      assert.match(names[0], /^My labneh Your entry · 100 g/, names.join(" | "));
      const prod = await page.evaluate(() => S.docs.barcodes["my-my-labneh"]);
      assert.deepStrictEqual(prod.per100, { kcal: 190, p: 7, c: 4, f: 16 }); assert.strictEqual(prod.source, "manual");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("describe a meal: the Mizan service names components, the library prices them by grams, Add logs rows with a source", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      const seen = [];
      await page.route(/\/v1\/read$/, async r => {
        seen.push(JSON.parse(r.request().postData()));
        const text = JSON.stringify({ components: [
          { name: "white rice", prep: "cooked", grams: 200, kcal: 300, p: 5, c: 60, f: 2, confidence: "medium", fromLabel: false },
          { name: "mystery sauce", prep: "", grams: 30, kcal: 90, p: 0, c: 5, f: 8, confidence: "low", fromLabel: false } ],
          question: "Was the rice cooked with oil?", note: "Oil is not visible." });
        await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ kind: "describe", text, stop: "end_turn", costUsd: 0.0019, month: "2026-11" }) });
      });
      // Signed in (a fake ID token); the service address comes from cloud-config.
      await page.evaluate(() => { window.CloudStore = Object.assign(window.CloudStore || {}, { idToken: async () => "test-token" }); });
      await go(page, "food");
      await page.click('button[data-act="foodadd"]'); await page.waitForTimeout(150);
      await page.waitForSelector('#foodSheet[role="dialog"]');
      await page.click('button[data-act="foodtab"][data-k="scan"]'); await page.waitForTimeout(150);
      await page.waitForSelector("#pfText");
      await page.fill("#pfText", "a plate of white rice with some sauce");
      await page.click('[data-pf="go"]');
      await page.waitForSelector(".pf-item");
      const r = await page.evaluate(() => ({
        items: [...document.querySelectorAll(".pf-item")].map(e => ({ name: e.querySelector('[data-pfk="name"]').value, src: e.querySelector(".pf-src").textContent.trim(), kcal: e.querySelector('[data-pfk="kcal"]') ? e.querySelector('[data-pfk="kcal"]').value : "" })),
        question: (document.querySelector(".pf-q span") || {}).textContent, wide: document.documentElement.scrollWidth - window.innerWidth }));
      assert.strictEqual(seen.length, 1); assert.strictEqual(seen[0].kind, "describe"); assert.deepStrictEqual(seen[0].images, []);
      assert.strictEqual(r.items.length, 2);
      assert.match(r.items[0].src, /Rice, white, cooked/, "rice is priced from the library record");
      assert.strictEqual(r.items[0].kcal, "260", "130 kcal/100 g × 200 g, not Claude's 300");
      assert.match(r.items[1].src, /AI estimate/);
      assert.strictEqual(r.question, "Was the rice cooked with oil?");
      assert.ok(r.wide <= 1, "no sideways scroll");
      await page.waitForTimeout(400); await page.evaluate(() => document.querySelector(".pf-items").scrollIntoView({ block: "center" }));
      await page.screenshot({ path: SHOTS + "/describe-review-360px.png" }).catch(() => {});
      await page.click('[data-pf="add"]');
      const added = await page.evaluate(() => S.docs.days[TODAY].food.filter(f => f.src && (f.src.kind === "describe")).map(f => ({ name: f.name, kcal: f.kcal, grams: f.grams, matched: f.src.matched, grade: f.src.grade, est: f.est })));
      assert.strictEqual(added.length, 2);
      assert.strictEqual(added[0].kcal, 260); assert.strictEqual(added[0].grams, 200); assert.match(String(added[0].matched), /^cat:/); assert.strictEqual(added[0].est, true);
      assert.strictEqual(added[1].grade, "estimate"); assert.strictEqual(added[1].matched, null);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("one Add food flow: Search first with Barcode / Photo / Describe one tap away, fits-what's-left suggestions, duplicate guard", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await page.evaluate(() => { const m = Object.assign({}, S.docs.prefs.main, { foodFavs: { "cat:chicken-breast-cooked": TODAY, "cat:rice-white-cooked": TODAY } }); S.docs.prefs.main = m; });
      await go(page, "food");
      await page.click('.mealgrp:has(.mh span:text-is("Meal 2")) [data-act="foodadd"]'); await page.waitForTimeout(150);
      const r = await page.evaluate(() => ({
        tabs: [...document.querySelectorAll('#foodSheet [data-act="foodtab"]')].map(b => b.textContent),
        search: !!document.getElementById("flq"),
        ways: [...document.querySelectorAll('#foodSheet .fl-way')].map(b => b.textContent.trim()),
        fit: (document.querySelector(".fl-fit .label") || {}).textContent || "",
        fitRows: [...document.querySelectorAll(".fl-fit-row")].map(b => b.textContent.replace(/\s+/g, " ").trim()),
        wide: document.documentElement.scrollWidth - window.innerWidth }));
      assert.deepStrictEqual(r.tabs, ["Search", "Scan", "Type", "Quick", "Saved"]);
      assert.ok(r.search, "Search is the front door");
      assert.deepStrictEqual(r.ways, ["Barcode", "Photo", "Describe"]);
      assert.match(r.fit, /^Fits what's left today · 1,130 kcal/);
      assert.ok(r.fitRows.length >= 1 && r.fitRows.every(x => /kcal · P/.test(x)), "suggestions show portion, kcal and protein: " + r.fitRows.join(" | "));
      assert.ok(r.wide <= 1, "no sideways scroll");
      // A suggestion opens the normal review step (nothing logged yet)
      await page.click(".fl-fit-row"); await page.waitForTimeout(150);
      assert.ok(await page.$('#flHost [data-fl="add"]'), "review step with an Add button");
      const before = await page.evaluate(() => S.docs.days[TODAY].food.length);
      await page.click('#flHost [data-fl="add"]'); await page.waitForTimeout(150);
      // Same food again straight away (the sheet stays open after Add): held back once, logged on the second tap
      await page.click(".fl-fit-row"); await page.waitForTimeout(150);
      await page.click('#flHost [data-fl="add"]'); await page.waitForTimeout(150);
      const held = await page.evaluate(() => ({ n: S.docs.days[TODAY].food.length, toast: document.body.textContent.includes("added a moment ago"), review: !!document.querySelector('#flHost [data-fl="add"]') }));
      assert.strictEqual(held.n, before + 1, "the duplicate was held back");
      assert.ok(held.toast && held.review, "a toast explains and the review stays open");
      await page.click('#flHost [data-fl="add"]'); await page.waitForTimeout(150);
      assert.strictEqual(await page.evaluate(() => S.docs.days[TODAY].food.length), before + 2, "the second tap logs it twice");
      // Describe opens the Scan tab with the photo/description card alone and the text box focused
      await page.click('.fl-way[data-k="describe"]'); await page.waitForTimeout(200);
      const d = await page.evaluate(() => ({ pf: !!document.getElementById("pfText"), bc: !!document.getElementById("bcHost"), ls: !!document.getElementById("lsHost"), focus: document.activeElement && document.activeElement.id, pressed: (document.querySelector('.fl-way[aria-pressed="true"]') || {}).textContent }));
      assert.deepStrictEqual([d.pf, d.bc, d.ls, d.focus, d.pressed && d.pressed.trim()], [true, false, false, "pfText", "Describe"]);
      await page.click('.fl-way[data-k="barcode"]'); await page.waitForTimeout(150);
      assert.ok(await page.$("#bcHost"), "Barcode shows the barcode card alone");
      await page.screenshot({ path: SHOTS + "/add-food-360px.png" }).catch(() => {});
      // A scanned product survives the app re-rendering the sheet (a sync arriving), also while typing the grams (Dec 7).
      await page.evaluate(() => { S.docs.barcodes["5449000000996"] = { code: "5449000000996", name: "Cola", brand: "", per100: { kcal: 42, p: 0, c: 10.6, f: 0 }, serving: null, missing: [], source: "off" }; });
      await page.fill('#bcHost [data-bf="code"]', "5449000000996"); await page.click('#bcHost [data-bf="manual"] button'); await page.waitForTimeout(150);
      await page.fill('#bcHost [data-bf="grams"]', "250");
      await page.evaluate(() => render()); await page.waitForTimeout(100);
      const bc = await page.evaluate(() => ({ grams: (document.querySelector('#bcHost [data-bf="grams"]') || {}).value, focus: document.activeElement && document.activeElement.dataset.bf }));
      assert.deepStrictEqual(bc, { grams: "250", focus: "grams" }, "barcode card kept after a re-render");
      await page.click('#bcHost [data-bf="add"]'); await page.waitForTimeout(200);
      const bcRow = await page.evaluate(() => S.docs.days[TODAY].food.find(i => i.barcode === "5449000000996"));
      assert.ok(bcRow && bcRow.grams === 250 && bcRow.kcal === 105, "scanned food added with the typed grams");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("an open Add food sheet does not replay its slide-up when the page re-renders behind it", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await go(page, "food");
      await page.click('button[data-act="foodadd"]'); await page.waitForTimeout(150);
      const fresh = await page.evaluate(() => ({ keep: document.getElementById("foodSheet").classList.contains("sw-keep"), anim: getComputedStyle(document.querySelector("#foodSheet .fsheet")).animationName }));
      assert.deepStrictEqual([fresh.keep, fresh.anim], [false, "fit-sheet-up"], "a newly opened sheet slides up once");
      // Scroll the sheet body, then re-render as a sync snapshot or a module would (Aziz, Nov 8: "the tab opens and closes fast")
      const before = await page.evaluate(() => { const b = document.querySelector("#foodSheet .sheet-body"); b.scrollTop = 120; const v = b.scrollTop; render(); return v; });
      const again = await page.evaluate(() => ({ keep: document.getElementById("foodSheet").classList.contains("sw-keep"), anim: getComputedStyle(document.querySelector("#foodSheet .fsheet")).animationName, wrap: getComputedStyle(document.getElementById("foodSheet")).animationName, scroll: document.querySelector("#foodSheet .sheet-body").scrollTop }));
      assert.deepStrictEqual([again.keep, again.anim, again.wrap], [true, "none", "none"], "the re-created sheet does not animate again");
      assert.strictEqual(again.scroll, before, "the sheet keeps its scroll position across the re-render");
      // Closing and reopening animates again
      await page.click('[data-act="foodclose"]'); await page.click('button[data-act="foodadd"]'); await page.waitForTimeout(150);
      assert.strictEqual(await page.evaluate(() => document.getElementById("foodSheet").classList.contains("sw-keep")), false);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("settings: a short list of pages with search; every setting of the one-page view is on exactly one page", async () => {
      // Aziz, Dec 6: "The settings page is way too long". Settings opens on a list of pages plus a search box.
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      const openSettings = async () => { await page.evaluate(() => { const m = document.getElementById("menuBtn"); (getComputedStyle(m).display === "none" ? document.querySelector("#bottomNav button[data-more]") : m).click(); }); await page.click("#openSettings"); await page.waitForTimeout(150); };
      await openSettings();
      const names = () => page.evaluate(() => [...document.querySelectorAll("#main .set-row>span:first-child>span:first-child, #main h3, #main summary>span:first-child")].map(n => n.textContent.trim()).filter(Boolean));
      const home = await page.evaluate(() => ({ pages: [...document.querySelectorAll("#main .setnav [data-p]")].map(b => b.dataset.p), rows: document.querySelectorAll("#main .set-row").length, search: !!document.getElementById("setq"), tall: document.documentElement.scrollHeight, dio: document.getElementById("dioHost").hidden, wide: document.documentElement.scrollWidth - window.innerWidth }));
      assert.ok(home.pages.length >= 8 && home.pages.length <= 10, "pages: " + home.pages);
      assert.deepStrictEqual([home.rows, home.search, home.dio], [0, true, true]);
      // 1200, was 1100: since Dec 8 the page keeps 108 px more empty room at its end so the bottom bar and Coach button cover nothing.
      assert.ok(home.tall < 1200, "the list is short (" + home.tall + "px)");
      assert.ok(home.wide <= 1);
      const onPages = [];
      for (const id of home.pages) {
        await page.click(`#main .setnav [data-p="${id}"]`); await page.waitForTimeout(80);
        const r = await page.evaluate(() => ({ pg: view.setPage, text: document.getElementById("main").textContent.trim().length, dio: document.getElementById("dioHost").hidden, wide: document.documentElement.scrollWidth - window.innerWidth }));
        assert.strictEqual(r.pg, id); assert.ok(r.text > 40, id + " page is empty"); assert.ok(r.wide <= 1, id + " scrolls sideways");
        assert.strictEqual(r.dio, id !== "data", "backup card only on Data and backup");
        onPages.push(...await names());
        await page.click("#main .setback"); await page.waitForTimeout(60);
        assert.strictEqual(await page.evaluate(() => view.setPage), null);
      }
      await page.evaluate(() => document.querySelector('#main [data-act="setpage"][data-p="all"]').click()); await page.waitForTimeout(100);
      const all = (await names()).filter(n => n !== "Rest timer and sounds");
      const missing = all.filter(n => !onPages.includes(n));
      assert.deepStrictEqual(missing, [], "settings missing from the pages");
      assert.ok(all.length > 30, "one-page view lists the settings (" + all.length + ")");
      await page.click("#main .setback");
      // search: finds a row, opens its page with the control there; a saved value survives the trip
      await page.fill("#setq", "text si"); await page.waitForTimeout(100);
      const hit = await page.evaluate(() => [...document.querySelectorAll("#main .setnav [data-find]")].map(b => [b.dataset.p, b.dataset.find]));
      assert.deepStrictEqual(hit, [["appearance", "Text size"]]);
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), "setq", "typing keeps the search box focused");
      await page.click("#main .setnav [data-find]"); await page.waitForTimeout(100);
      assert.deepStrictEqual(await page.evaluate(() => [view.setPage, !!document.getElementById("uiScale")]), ["appearance", true]);
      await page.click('#main [data-act="theme"][data-k="dark"]'); await page.waitForTimeout(100);
      assert.strictEqual(await page.evaluate(() => S.docs.prefs.main.theme), "dark");
      await page.click("#main .setback"); await page.fill("#setq", "zzzz"); await page.waitForTimeout(80);
      assert.ok(await page.evaluate(() => /No setting matches/.test(document.getElementById("main").textContent)));
      // the Android back button returns to the list first; leaving Settings resets it
      await page.fill("#setq", ""); await page.click('#main .setnav [data-p="units"]');
      assert.strictEqual(await page.evaluate(() => AndroidShell._handlers.some(h => h() === true) && view.setPage === null && view.tab === "settings"), true);
      await page.click('#main .setnav [data-p="units"]'); await go(page, "today"); await openSettings();
      assert.strictEqual(await page.evaluate(() => view.setPage), null);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("camera form check: off by default, switched on in Settings > Workout, opens and closes its screen", async () => {
      // Dec 13 2026 prototype (modules/form-check). Nothing changes until the switch is on.
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      assert.strictEqual(await page.evaluate(() => FormCheck.offer("squat-barbell")), false);
      await page.evaluate(() => { const m = document.getElementById("menuBtn"); (getComputedStyle(m).display === "none" ? document.querySelector("#bottomNav button[data-more]") : m).click(); });
      await page.click("#openSettings"); await page.waitForTimeout(150);
      await page.click('#main .setnav [data-p="workout"]'); await page.waitForTimeout(80);
      await page.click("#main [data-fc-toggle]"); await page.waitForTimeout(80);
      const on = await page.evaluate(() => ({ on: FormCheck.offer("squat-barbell"), sw: document.querySelector("#main [data-fc-toggle]").getAttribute("aria-checked"), bench: FormCheck.offer("bench-press-barbell") }));
      assert.deepStrictEqual(on, { on: true, sw: "true", bench: false });
      await page.evaluate(() => FormCheck.open("squat-barbell")); await page.waitForTimeout(80);
      const sheet = await page.evaluate(() => { const d = document.querySelector('.fc-sheet[role="dialog"]'); return d && { close: !!d.querySelector('[data-close][aria-label="Close"]'), note: /nothing is recorded, saved or sent/.test(d.textContent), sideways: d.scrollWidth > d.clientWidth }; });
      assert.deepStrictEqual(sheet, { close: true, note: true, sideways: false });
      await page.click('.fc-sheet [data-close]'); await page.waitForTimeout(50);
      assert.strictEqual(await page.evaluate(() => !!document.querySelector(".fc-sheet")), false);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    for (const phone of PHONES) {
      await t.test(phone.name + ": every tab renders with no errors and no sideways scroll", async () => {
        for (const data of [null, seed]) {
          const { page, errors } = await openApp(browser, phone, data);
          for (const tab of TABS.concat("settings")) {
            await go(page, tab);
            const r = await page.evaluate(() => ({ tab: view.tab, wide: document.documentElement.scrollWidth - window.innerWidth, text: document.querySelector("#main").textContent.trim().length }));
            assert.strictEqual(r.tab, tab);
            assert.ok(r.text > 0, tab + " tab is empty");
            assert.ok(r.wide <= 1, `${tab} tab scrolls sideways by ${r.wide}px (${data ? "with data" : "empty"})`);
          }
          assert.deepStrictEqual(errors, [], (data ? "with data" : "empty") + " page errors");
          await page.close();
        }
      });
    }

    await t.test("the end of every page scrolls clear of the bottom bar and the Coach button", async () => {
      // Aziz, Dec 8 (recording of Settings > Reminders): "The bottom part is blocking something". The phone rule that
      // makes room for the bar sat before the base `main` rule and lost to it, so the last rows of every page stayed under the bar.
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      const end = () => page.evaluate(() => {
        window.scrollTo(0, 1e6);
        const shown = [...document.querySelectorAll("#main,#lbHost,#ppHost,#dioHost")].filter(e => !e.hidden && e.getBoundingClientRect().height > 0);
        const last = shown.sort((a, b) => a.getBoundingClientRect().bottom - b.getBoundingClientRect().bottom).pop();
        const fab = document.querySelector(".co-fab");
        return { nav: document.documentElement.dataset.nav, content: last.getBoundingClientRect().bottom - parseFloat(getComputedStyle(last).paddingBottom),
          bar: document.querySelector(".bottombar").getBoundingClientRect().top, fab: fab && getComputedStyle(fab).display !== "none" ? fab.getBoundingClientRect().top : null };
      });
      for (const tab of TABS.concat("settings")) {
        await go(page, tab);
        const r = await end();
        assert.strictEqual(r.nav, "bottom", "the bottom bar is the default");
        assert.ok(r.content <= r.bar, `${tab}: the page ends ${Math.round(r.content - r.bar)}px under the bottom bar`);
        if (r.fab != null) assert.ok(r.content <= r.fab, `${tab}: the page ends ${Math.round(r.content - r.fab)}px under the Coach button`);
      }
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("weigh-in reminders: off by default with no native calls; on, off and a notification reply reach the weight log", async () => {
      // Aziz, Dec 3: optional, OFF for new and existing users; no prompt or reminder until switched on in Settings.
      for (const data of [null, seed]) {
        const { page, errors } = await openApp(browser, PHONES[0], data);
        await page.evaluate(() => { window.__wir = []; const rec = n => async o => { window.__wir.push([n, o]); return n === "requestNotify" ? { granted: true } : n === "take" ? { entries: window.__wirQ || [] } : {}; };
          WeighInRemind._setPlugin({ configure: rec("configure"), requestNotify: rec("requestNotify"), take: rec("take"), forget: rec("forget"), setLogged: rec("setLogged") }); });
        await go(page, "settings");
        const off = await page.evaluate(() => ({ sw: document.querySelector('#wirCard [data-wir="toggle"]').getAttribute("aria-checked"), days: document.querySelectorAll('#wirCard [data-wir="day"]').length, calls: window.__wir.length }));
        assert.deepStrictEqual(off, { sw: "false", days: 0, calls: 0 }, (data ? "existing" : "new") + " user: off, no native calls");
        if (data) {
          await page.click('#wirCard [data-wir="toggle"]'); await page.waitForTimeout(100);
          const on = await page.evaluate(() => ({ sw: document.querySelector('#wirCard [data-wir="toggle"]').getAttribute("aria-checked"), days: [...document.querySelectorAll('#wirCard [data-wir="day"][aria-pressed="true"]')].map(b => b.textContent), calls: window.__wir.map(c => c[0]), wide: document.documentElement.scrollWidth - window.innerWidth }));
          assert.deepStrictEqual([on.sw, on.days, on.calls.slice(0, 2)], ["true", ["Mon", "Thu"], ["requestNotify", "configure"]]);
          assert.ok(on.wide <= 1, "card scrolls sideways");
          // A reply saved by the phone while Mizan was closed lands in the log on the next sync.
          const r = await page.evaluate(async () => { delete S.docs.weights[TODAY]; window.__wirQ = [{ id: "9-1", rid: "9", date: TODAY, kg: 93.5, value: 93.5, unit: "kg", at: Date.now(), undone: false }]; await WeighInRemind.sync(); return S.docs.weights[TODAY]; });
          assert.strictEqual(r && r.kg, 93.5);
          // Tapping the reminder itself lands on Today with the weight box focused.
          const foc = await page.evaluate(async () => { let once = true; const pl = { configure: async () => ({}), requestNotify: async () => ({ granted: true }), take: async () => ({ entries: [] }), forget: async () => { }, setLogged: async () => { }, takeOpen: async () => { const o = once; once = false; return { open: o }; } }; const keep = window.__wir; WeighInRemind._setPlugin(Object.assign(pl, { configure: async o => { keep.push(["configure", o]); return {}; } })); await WeighInRemind.sync(); await new Promise(r => setTimeout(r, 200)); return { tab: view.tab, id: document.activeElement && document.activeElement.id }; });
          assert.deepStrictEqual(foc, { tab: "today", id: "wkg" });
          await go(page, "settings");
          await page.click('#wirCard [data-wir="toggle"]'); await page.waitForTimeout(100);
          const last = await page.evaluate(() => window.__wir.filter(c => c[0] === "configure").pop()[1]);
          assert.strictEqual(last.on, false, "turning off cancels");
        }
        assert.deepStrictEqual(errors, []);
        await page.close();
      }
    });

    await t.test("Replace exercise: a chooser with 'Suggested by Mizan' first, nothing changes until Replace, Close keeps the lift", async () => {
      // Aziz, Nov 30: "when i press replace exercise i can choose now"; top picks suggested by Mizan, then everything else.
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      await openTrain(page);
      const openChooser = () => page.evaluate(async () => {
        const b = document.createElement("button"); b.dataset.a = "startTpl"; b.dataset.id = "push-a";
        if (!document.querySelector(".lb-live-body")) { document.getElementById("lbHost").appendChild(b); b.click(); b.remove(); await new Promise(r => setTimeout(r, 300)); }
        const m = document.querySelector('.lb-live-body [data-a="exMenu"][data-ei="0"]'); m.click(); await new Promise(r => setTimeout(r, 120));
        [...document.querySelectorAll('[data-a="exReplace"]')].pop().click(); await new Promise(r => setTimeout(r, 200));
        const sh = [...document.querySelectorAll(".lb-sheet")].pop();
        return { title: sh.querySelector("h2").textContent, scope: (sh.querySelector(".lb-scope") || {}).textContent || "", sugg: [...sh.querySelectorAll(".lb-sugg .lb-sugrow")].map(r => ({ id: r.dataset.id, why: r.querySelector(".lb-why").textContent })),
          all: sh.querySelectorAll("#lb-picklist .lb-exrow").length, wide: document.documentElement.scrollWidth - innerWidth, first: document.querySelector('.lb-live-body [data-a="exMenu"][data-ei="0"]').closest(".lb-ex, section, .lb-card").textContent.slice(0, 80) };
      });
      const a = await openChooser();
      assert.strictEqual(a.title, "Replace exercise");
      assert.ok(/Bench Press \(Barbell\)/.test(a.scope) && /This workout only/.test(a.scope) && /Weights start empty/.test(a.scope), a.scope);
      assert.deepStrictEqual(a.sugg.map(x => x.id), ["bench-press-smith-machine", "chest-press-machine", "bench-press-dumbbell"]);
      a.sugg.forEach(x => assert.ok(x.why.length > 20, x.why));
      assert.ok(a.all > 300, "the full list stays below the suggestions: " + a.all);
      assert.ok(a.wide <= 1, "no sideways scroll");
      if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
      // Busy today hides the Smith bench from the picks (another fills in) and shows an undo chip; the chip brings it back.
      const busy = await page.evaluate(async () => {
        const sh = () => [...document.querySelectorAll(".lb-sheet")].pop(), ids = () => [...sh().querySelectorAll(".lb-sugrow")].map(r => r.dataset.id);
        sh().querySelector('.lb-sugacts [data-a="subBusy"]').click(); await new Promise(r => setTimeout(r, 120));
        const after = ids(), chip = sh().querySelector('.lb-chipx[data-k="busy"]'), inList = !!sh().querySelector('#lb-picklist [data-id="bench-press-smith-machine"]');
        chip.click(); await new Promise(r => setTimeout(r, 120));
        return { after, chip: !!chip, inList, back: ids(), saved: WorkoutLogger.settings().subsBusy };
      });
      assert.ok(!busy.after.includes("bench-press-smith-machine") && busy.after.length === 3, JSON.stringify(busy.after));
      assert.ok(busy.chip && busy.inList, "busy lift keeps an undo chip and stays in the full list");
      assert.strictEqual(busy.back[0], "bench-press-smith-machine"); assert.strictEqual(busy.saved, null);
      // Close = no change.
      await page.evaluate(() => [...document.querySelectorAll('.lb-sheet [data-a="closeSheet"]')].pop().click()); await page.waitForTimeout(150);
      const before = await page.evaluate(() => JSON.parse(localStorage.getItem("lb_active") || "null"));
      assert.strictEqual(before && before.exercises[0].exId, "bench-press-barbell", "closing the chooser leaves the lift alone");
      // Pick the dumbbell press, then Replace.
      await openChooser();
      const after = await page.evaluate(async () => {
        const sh = [...document.querySelectorAll(".lb-sheet")].pop();
        sh.querySelector('.lb-sugrow[data-id="bench-press-dumbbell"]').click(); await new Promise(r => setTimeout(r, 60));
        const picked = sh.querySelectorAll(".lb-exrow.picked").length;
        sh.querySelector('[data-a="pickDone"]').click(); await new Promise(r => setTimeout(r, 250));
        const act = JSON.parse(localStorage.getItem("lb_active") || "null");
        return { picked, ex0: act.exercises[0].exId, w: act.exercises[0].sets.map(s => s.w), tpl: (await new Promise(r => r(document.querySelector('[data-a="exMenu"]') && 1))) };
      });
      assert.ok(after.picked >= 1, "the pick is highlighted before it is applied");
      assert.strictEqual(after.ex0, "bench-press-dumbbell");
      assert.ok(after.w.every(w => w === ""), "weights do not carry over: " + JSON.stringify(after.w));
      // Undo on the toast puts the original lift and its numbers back.
      const undone = await page.evaluate(async () => { document.querySelector(".lb-toast-btn").click(); await new Promise(r => setTimeout(r, 250)); const a = JSON.parse(localStorage.getItem("lb_active")); return a.exercises[0].exId; });
      assert.strictEqual(undone, "bench-press-barbell");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("Connect ChatGPT: needs sign-in; a code comes from the owner's own service call; Disconnect asks twice", async () => {
      // Aziz, Dec 7: "integrate Mizan directly with ChatGPT". The card only pairs; the plugin itself lives in ChatGPT.
      const { page, errors } = await openApp(browser, PHONES[0], seed);
      const open = async () => { await go(page, "settings"); await page.evaluate(() => { const d = [...document.querySelectorAll("#main details")].find(x => /ChatGPT/.test(x.querySelector("summary").textContent)); d.open = true; d.scrollIntoView(); }); await page.waitForTimeout(250); };
      await open();
      assert.match(await page.evaluate(() => [...document.querySelectorAll("#main details")].find(x => /ChatGPT/.test(x.querySelector("summary").textContent)).textContent), /Sign in to your Mizan account first/);
      assert.strictEqual(await page.evaluate(() => !!document.querySelector('[data-act="gptcode"]')), false);
      const calls = [];
      await page.route("https://mizan.test/v1/link/**", async route => { const r = route.request(), u = new URL(r.url()); calls.push({ path: u.pathname, auth: r.headers().authorization, body: r.postData() });
        const body = u.pathname.endsWith("/status") ? { linked: false, waiting: false } : u.pathname.endsWith("/start") ? { code: "ABCD-2345", expiresInSec: 600 } : { linked: false, waiting: false };
        await route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(body) }); });
      await page.evaluate(() => { window.FITNESS_CLOUD_CONFIG = Object.assign({}, window.FITNESS_CLOUD_CONFIG, { coachEndpoint: "https://mizan.test" });
        window.CloudStore = Object.assign(window.CloudStore || {}, { currentEmail: () => "aziz@example.com", idToken: () => Promise.resolve("ID.TOKEN"), refreshToken: () => "REFRESH-TOKEN" }); gptLink = { state: "idle" }; render(); });
      await page.waitForTimeout(400);
      assert.match(await page.evaluate(() => document.getElementById("gptStatus").textContent), /Not connected/);
      await page.evaluate(() => document.querySelector('[data-act="gptcode"]').click()); await page.waitForTimeout(400);
      assert.strictEqual(await page.evaluate(() => document.getElementById("gptCode").textContent), "ABCD-2345");
      const start = calls.find(c => c.path === "/v1/link/start"); assert.strictEqual(start.auth, "Bearer ID.TOKEN"); assert.deepStrictEqual(JSON.parse(start.body), { refreshToken: "REFRESH-TOKEN" });
      assert.strictEqual(await page.evaluate(() => JSON.stringify(localStorage).includes("REFRESH-TOKEN") || JSON.stringify(S.docs).includes("ABCD-2345")), false, "neither the sign-in nor the code is stored");
      await page.evaluate(() => document.querySelector('[data-act="gptunlink"]').click()); await page.waitForTimeout(150);
      assert.strictEqual(calls.some(c => c.path === "/v1/link/revoke"), false, "first tap only asks");
      assert.match(await page.evaluate(() => document.querySelector('[data-act="gptunlink"]').textContent), /Tap again/);
      await page.evaluate(() => document.querySelector('[data-act="gptunlink"]').click()); await page.waitForTimeout(400);
      assert.strictEqual(calls.some(c => c.path === "/v1/link/revoke"), true);
      assert.strictEqual(await page.evaluate(() => !!document.getElementById("gptCode")), false);
      assert.strictEqual(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });
    await t.test("Activity for ChatGPT: hidden and silent unless the account is offered it; reads only after Switch on; off and delete work", async () => {
      // Aziz, Dec 8: three people use Mizan; the other two must not notice anything unless they opt in.
      const init = () => {
        const today = new Date(); const z = n => String(n).padStart(2, "0"); const iso = `${today.getFullYear()}-${z(today.getMonth() + 1)}-${z(today.getDate())}`;
        window.__hact = [];
        const granted = { steps: true, distance: true, activeCalories: true, totalCalories: true, exercise: true, heartRate: true, restingHeartRate: true, sleep: true, weight: true, bodyFat: true, background: false, history: false };
        window.Capacitor = { isNativePlatform: () => true, getPlatform: () => "android", Plugins: { HealthActivity: {
          status: async () => { window.__hact.push("status"); return { available: "available", granted }; },
          requestAccess: async a => { window.__hact.push("request:" + a.set); return { available: "available", granted: Object.assign({}, granted, a.set === "extras" ? { background: true, history: true } : {}) }; },
          read: async () => { window.__hact.push("read"); return { days: { [iso]: { steps: 4321, distanceM: 3000, totalKcal: 2100, src: { steps: ["com.sec.android.app.shealth"] } } }, sessions: [], bodyFat: [], weights: [{ timeMs: Date.now(), kg: 70.5, origin: "com.sec.android.app.shealth" }], sleep: [], granted, errors: [] }; },
          setBackground: async a => { window.__hact.push("bg:" + a.enabled); window.__hactBg = a; return { enabled: a.enabled }; } } } };
      };
      const { page, errors } = await openApp(browser, PHONES[0], seed, { init });
      const fold = () => page.evaluate(() => { const d = [...document.querySelectorAll("#main details")].find(x => /Activity for ChatGPT/.test(x.querySelector("summary").textContent)); if (d) { d.open = true; d.scrollIntoView(); } return d ? d.textContent : null; });
      const tap = async act => { await page.evaluate(a => document.querySelector(`[data-act="${a}"]`).click(), act); await page.waitForTimeout(450); };
      let features = { activity: false }, status = 200;
      await page.route("https://mizan.test/v1/link/**", async route => { await route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(status === 200 ? { linked: true, waiting: false, features } : { error: "not_allowed" }) }); });
      const signIn = () => page.evaluate(() => { window.__fs = {}; const docRef = (path) => ({ ref: null, set: async (d, o) => { window.__fs[path] = Object.assign({}, o && o.merge ? window.__fs[path] : {}, d); }, collection: c => colRef(path + "/" + c) });
        const colRef = path => ({ doc: id => docRef(path + "/" + id), get: async () => ({ docs: Object.keys(window.__fs).filter(k => k.startsWith(path + "/")).map(k => ({ ref: k })) }) });
        const fs = { collection: c => colRef(c), batch: () => { const del = []; return { delete: r => del.push(r), commit: async () => del.forEach(k => delete window.__fs[k]) }; } };
        window.FITNESS_CLOUD_CONFIG = Object.assign({}, window.FITNESS_CLOUD_CONFIG, { coachEndpoint: "https://mizan.test", apiKey: "KEY", projectId: "proj" });
        window.CloudStore = Object.assign(window.CloudStore || {}, { currentEmail: () => "someone@example.com", idToken: () => Promise.resolve("ID.TOKEN"), refreshToken: () => "REFRESH-TOKEN", raw: () => ({ fs, uid: "u1", email: "someone@example.com" }) }); gptLink = { state: "idle" }; render(); });
      // 1. signed out: no card, the plugin is never touched
      await go(page, "settings"); await page.waitForTimeout(300);
      assert.strictEqual(await fold(), null);
      // 2. signed in, but the service does not offer it to this account (and then: refuses the account outright)
      await signIn(); await page.waitForTimeout(400); assert.strictEqual(await fold(), null);
      status = 403; await page.evaluate(() => { gptLink = { state: "idle" }; render(); }); await page.waitForTimeout(400); assert.strictEqual(await fold(), null);
      assert.deepStrictEqual(await page.evaluate(() => window.__hact), [], "nothing read or asked for an account without the feature");
      assert.strictEqual(await page.evaluate(() => !!S.docs.prefs.activity), false);
      // 3. offered: the card explains and waits; still nothing read
      status = 200; features = { activity: true }; await page.evaluate(() => { gptLink = { state: "idle" }; render(); }); await page.waitForTimeout(450);
      assert.match(await fold(), /Off until you switch it on/);
      assert.deepStrictEqual(await page.evaluate(() => window.__hact), []);
      // 4. Switch on: consent saved, the phone's sheet, one read, the day lands in the account's own activity collection
      await tap("hacton");
      assert.deepStrictEqual(await page.evaluate(() => window.__hact.slice(0, 2)), ["status", "request:data"]);
      const saved = await page.evaluate(() => { const k = Object.keys(window.__fs); return { keys: k, doc: window.__fs[k[0]], meta: S.docs.prefs.activity, weights: Object.values(S.docs.weights).filter(w => w.kg === 70.5).length, target: (S.docs.prefs.main.profile || {}).cutKcal }; });
      assert.strictEqual(saved.keys.length, 1); assert.match(saved.keys[0], /^users\/u1\/activity\/\d{4}-\d{2}-\d{2}$/);
      assert.strictEqual(saved.doc.steps, 4321); assert.strictEqual(saved.doc.via, "app"); assert.strictEqual(saved.doc.hcKg, 70.5); assert.ok(!("activeKcal" in saved.doc), "a missing metric is not written as 0");
      assert.strictEqual(saved.meta.enabled, true); assert.ok(saved.meta.consentAt && saved.meta.lastSyncAt);
      assert.strictEqual(saved.weights, 0, "a Health Connect weight never becomes a weigh-in");
      assert.match(await fold(), /Last synced today/); assert.match(await fold(), /Active calories\s*nothing in Health Connect/);
      assert.strictEqual(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      // 5. background is a separate yes; the sign-in goes to the native job only
      await tap("hactbg");
      assert.deepStrictEqual(await page.evaluate(() => window.__hactBg), { enabled: true, refreshToken: "REFRESH-TOKEN", apiKey: "KEY", projectId: "proj", uid: "u1", source: "" });
      assert.strictEqual(await page.evaluate(() => JSON.stringify(localStorage).includes("REFRESH-TOKEN") || JSON.stringify(S.docs).includes("REFRESH-TOKEN")), false);
      // 6. delete asks twice, removes the synced days, stops the job and switches the feature off
      await fold(); await tap("hactdel"); assert.strictEqual(await page.evaluate(() => Object.keys(window.__fs).length), 1);
      await fold(); await tap("hactdel");
      assert.strictEqual(await page.evaluate(() => Object.keys(window.__fs).length), 0); assert.strictEqual(await page.evaluate(() => window.__hactBg.enabled), false);
      assert.strictEqual(await page.evaluate(() => S.docs.prefs.activity.enabled), false); assert.match(await fold(), /Off until you switch it on/);
      // 7. rollback from the service: the card goes away
      features = { activity: false }; await page.evaluate(() => { gptLink = { state: "idle" }; render(); }); await page.waitForTimeout(450); assert.strictEqual(await fold(), null);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });

    await t.test("WaterH bottle over Bluetooth: hidden and silent unless the account is offered it; Connect files the bottle's sips in the Water card", async () => {
      // Aziz, Dec 8: the bottle straight to Mizan, no Fitbit. Optional, per account: the other two users must see nothing.
      const init = () => {
        const n = new Date(), b = [n.getFullYear() - 2000, n.getMonth() + 1, n.getDate(), 0, 1, 2, 0, 90, 1, 2, 3, 4, 5];
        const hex = [0, 0, 0, 0, 0, 0].concat(b).map(x => x.toString(16).padStart(2, "0")).join("");
        window.__bt = [];
        window.Capacitor = { isNativePlatform: () => true, getPlatform: () => "android", Plugins: { WaterBottle: {
          requestAccess: async () => { window.__bt.push("ask"); return { granted: true }; },
          start: async () => { window.__bt.push("start"); return { state: "listening", address: "AA:BB", name: "WATERH-1" }; },
          read: async a => { window.__bt.push("read"); return { state: "listening", session: 5, packets: a.session === 5 && a.after >= 1 ? [] : [{ seq: 1, at: Date.now(), hex }] }; },
          stop: async () => { window.__bt.push("stop"); }, addListener: () => {} } } };
      };
      const { page, errors } = await openApp(browser, PHONES[0], seed, { init });
      let features = { activity: false, bottle: false };
      await page.route("https://mizan.test/v1/link/**", async route => { await route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ linked: true, waiting: false, features }) }); });
      const signIn = () => page.evaluate(() => { window.FITNESS_CLOUD_CONFIG = Object.assign({}, window.FITNESS_CLOUD_CONFIG, { coachEndpoint: "https://mizan.test", apiKey: "KEY", projectId: "proj" });
        window.CloudStore = Object.assign(window.CloudStore || {}, { currentEmail: () => "someone@example.com", idToken: () => Promise.resolve("ID.TOKEN"), refreshToken: () => "R", raw: () => ({ fs: {}, uid: "u1", email: "someone@example.com" }) }); gptLink = { state: "idle" }; gptLinkLoad(); });
      const card = () => page.evaluate(() => document.getElementById("waterCard").textContent);
      await go(page, "today"); await page.waitForTimeout(300);
      assert.doesNotMatch(await card(), /bottle over Bluetooth|Connect the bottle/);
      await signIn(); await page.waitForTimeout(450); await page.evaluate(() => render());
      assert.doesNotMatch(await card(), /bottle over Bluetooth|Connect the bottle/, "not offered to this account");
      assert.deepStrictEqual(await page.evaluate(() => window.__bt), [], "no scan, no permission prompt");
      features = { activity: false, bottle: true }; await page.evaluate(() => { gptLink = { state: "idle" }; gptLinkLoad(); }); await page.waitForTimeout(450); await page.evaluate(() => render());
      assert.match(await card(), /WaterH bottle over Bluetooth: off/); assert.deepStrictEqual(await page.evaluate(() => window.__bt), []);
      await page.evaluate(() => document.querySelector('[data-act="bottleon"]').click()); await page.waitForTimeout(500);
      assert.deepStrictEqual(await page.evaluate(() => window.__bt.slice(0, 3)), ["ask", "start", "read"]);
      assert.match(await card(), /Bottle connected · 1 sip today \(0\.09 L\)/); assert.match(await card(), /WaterH 0\.09 L/);
      const w = await page.evaluate(() => { const d = Object.values(S.docs.days).find(x => x.waterh); return d.waterh; });
      assert.strictEqual(w.ml, 90); assert.strictEqual(w.source, "bottle-ble");
      assert.strictEqual(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.evaluate(() => document.querySelector('[data-act="bottleoff"]').click()); await page.waitForTimeout(300);
      assert.ok((await page.evaluate(() => window.__bt)).includes("stop")); assert.match(await card(), /WaterH bottle over Bluetooth: off/); assert.match(await card(), /WaterH 0\.09 L/, "logged water stays");
      features = { activity: false, bottle: false }; await page.evaluate(() => { gptLink = { state: "idle" }; gptLinkLoad(); }); await page.waitForTimeout(450); await page.evaluate(() => render());
      assert.doesNotMatch(await card(), /bottle over Bluetooth/, "rollback from the service hides it");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });
    await t.test("Fixed daily foods: managed in Settings; taking Adonis off one account clears only its unticked row and the plan follows", async () => {
      // the earlier day is fixed before AF_RETIRE_FROM (2026-12-09): "yesterday" is inside the retired range from Dec 10 on
      const data = today => { const d = seed(today), y = "2026-12-08";
        d.days[y] = { date: y, food: [{ id: "ya", name: "Adonis Protein Cookie Dough (50 g)", slot: "Fixed", kcal: 192, p: 22, c: 11.4, f: 6.2, eaten: true, auto: "adonis" }, { id: "yb", name: "Adonis Protein Cookie Dough (50 g)", slot: "Fixed", kcal: 192, p: 22, c: 11.4, f: 6.2, eaten: false, auto: "adonis" }], auto: { adonis: "added" } };
        return d; };
      // The clean-up starts on Dec 9 2026 (AF_RETIRE_FROM): pin the clock to that day so "yesterday" is before it.
      const { page, errors } = await openApp(browser, PHONES[0], data, { fixedTime: new Date("2026-12-09T12:00:00") });
      await page.waitForTimeout(200);
      const state = () => page.evaluate(() => { const y = Object.keys(S.docs.days).sort()[0]; return { rules: Object.keys((S.docs.prefs.main || {}).autoFoods || {}).sort(), today: (S.docs.days[TODAY].food || []).map(f => f.name + (f.eaten ? " ✓" : "")), yesterday: JSON.stringify(S.docs.days[y]), retired: (S.docs.prefs.main || {}).autoFoodsRetired || null, profile: JSON.stringify((S.docs.prefs.main || {}).profile || null), kcal: kcalTarget(TODAY) }; });
      let st = await state();
      assert.ok(st.rules.includes("adonis")); assert.ok(st.today.includes("Adonis Protein Cookie Dough (50 g)"), "planned by itself, unticked");
      const before = st;
      // Settings has its own page for it, with on/off, change and delete
      await go(page, "settings");
      await page.evaluate(() => setPage("targets")); await page.waitForTimeout(150);
      let txt = await page.evaluate(() => document.querySelector("#main").textContent);
      assert.match(txt, /Fixed daily foods/); assert.match(txt, /Adonis Protein Cookie Dough/); assert.match(txt, /count only when you tick them/);
      assert.strictEqual(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.evaluate(() => document.querySelector('#main [data-af="edit"][data-id="adonis"]').click()); await page.waitForTimeout(150);
      assert.equal(await page.evaluate(() => document.getElementById("afName").value), "Adonis Protein Cookie Dough (50 g)");
      await page.evaluate(() => document.querySelector('#main [data-af="edit"][data-id=""]').click()); await page.waitForTimeout(150);
      assert.equal(await page.evaluate(() => !!document.getElementById("afId")), false, "Cancel closes the change form");
      // an account the service does not flag: nothing happens
      await page.evaluate(() => { setFeatureFlags(null); setFeatureFlags({ activity: false, bottle: false }); render(); });
      assert.deepEqual((await state()).rules, before.rules);
      // the flagged account, once its data has synced
      await page.evaluate(() => {
        const ref = () => ({ set: async () => {}, update: async () => {}, delete: async () => {} });
        S.db = { collection: () => ({ doc: ref }) }; S.mode = "sync"; S.synced.add("days"); S.synced.add("prefs");
        setFeatureFlags({ retireFixed: "adonis" }); render();
      });
      await page.waitForTimeout(200);
      st = await state();
      assert.equal(st.rules.includes("adonis"), false, "rule gone"); assert.deepEqual(st.rules.filter(r => r !== "adonis"), before.rules.filter(r => r !== "adonis"), "other rules stay");
      assert.deepEqual(st.today, before.today.filter(n => !/Adonis/.test(n)), "only today's unticked Adonis row went");
      assert.equal(st.yesterday, before.yesterday, "earlier days are not touched");
      assert.ok(st.retired && st.retired.adonis); assert.equal(st.profile, before.profile); assert.equal(st.kcal, before.kcal, "targets untouched");
      // the rest of the plan follows: no Adonis in the picker line, the Quick button, the Food check note or Settings
      await go(page, "food"); await page.waitForTimeout(150);
      txt = await page.evaluate(() => document.querySelector("#main").textContent);
      assert.doesNotMatch(txt, /\+ Adonis/); assert.doesNotMatch(txt, /No Adonis yet/);
      assert.equal(await page.evaluate(() => proteinGapRes(getDay(TODAY)) ? JSON.stringify(proteinGapRes(getDay(TODAY))).includes("Adonis") : false), false);
      // nor from favourites/recents, the calendar reminders or the Ramadan plan
      assert.equal(await page.evaluate(() => [afGone("Adonis Protein Cookie Dough (50 g)"), afGone("Greek yogurt"), crCtx().adonis]).then(JSON.stringify), JSON.stringify([true, false, false]));
      // Dec 31: a loaded menu showed an "Adonis cookie dough" tick box, a plan worked out before the list loaded kept Adonis,
      // and rows put on a day by the menu plan (no auto mark) or a copied day stayed
      const swept = await page.evaluate(async () => {
        const wait = () => new Promise(r => setTimeout(r, 150)), text = () => document.querySelector("#main").textContent;
        const tm = addDays(TODAY, 1), ye = addDays(TODAY, -1), row = (id, eaten) => ({ id, name: "Adonis Protein Cookie Dough (50 g)", slot: "Fixed", kcal: 192, p: 22, c: 11.4, f: 6.2, eaten });
        const items = [["French Tacos Chicken", 650, 55, 60, 18], ["Buffalo Chicken with Sweet Potato", 496, 65, 41, 8], ["Chicken Masala", 607, 67, 60, 11]].map(([name, kcal, p, c, f]) => ({ name, kcal, p, c, f, section: "meal", confirmed: true }));
        const keep = clone(S.docs.prefs.main);
        const t = getDay(TODAY); t.food.push(row("sw1", false), row("sw2", true)); put("days", TODAY, t); put("days", tm, { date: tm, food: [row("sw3", false)] });
        const p = clone(keep); delete p.autoFoodsSwept; put("prefs", "main", p);
        MenuImport._state.items = items; MenuImport._state.loadedFor = TODAY; view.tab = "food"; view.date = TODAY;
        const old = clone(S.docs.prefs.main); delete S.docs.prefs.main.autoFoods; MenuImport._state.result = null; MenuImport.html(TODAY); const early = !!MenuImport._state.result.withAdonis;
        S.docs.prefs.main = old; render(); await wait();
        const out = { early, late: !!MenuImport._state.result.withAdonis, box: !!document.getElementById("miAdonis"), planned: JSON.stringify(MenuImport._state.result.fixed || []).includes("Adonis"), menu: /Menu items/.test(text()),
          ids: [TODAY, tm].map(d => (S.docs.days[d].food || []).filter(f => /Adonis/.test(f.name)).map(f => f.id)), yesterday: JSON.stringify(S.docs.days[ye]) };
        document.querySelector('[data-act="copyday"]').click(); await wait();
        out.copied = S.docs.days[tm].food.some(f => /Adonis/.test(f.name));
        // a saved combo with Adonis in it is shown, totalled and added without it; the stored combo keeps every item
        put("meals", "cmb", { id: "cmb", name: "Pasta combo", items: [row("i1", false), { name: "Alfredo Pasta", slot: "Extra", kcal: 500, p: 30, c: 60, f: 12 }] });
        view.date = tm; MenuImport._state.items = null; view.foodSheet = { tab: "saved", slot: "Extra" }; render(); await wait();
        const add = document.querySelector('[data-act="meal-add"][data-id="cmb"]'); out.combo = add.closest(".sm-row").textContent; add.click(); await wait();
        out.comboDay = S.docs.days[tm].food.map(f => f.name).filter(n => /Adonis|Alfredo/.test(n)); out.stored = S.docs.meals.cmb.items.length;
        remove("meals", "cmb"); view.foodSheet = null; view.date = TODAY; render();
        return out;
      });
      assert.equal(swept.early, true); assert.equal(swept.late, false, "the plan is worked out again without it"); assert.equal(swept.menu, true); assert.equal(swept.box, false, "no tick box"); assert.equal(swept.planned, false);
      assert.deepEqual(swept.ids, [["sw2"], []], "unticked rows from today on go, the ticked one stays"); assert.equal(swept.yesterday, before.yesterday); assert.equal(swept.copied, false);
      assert.match(swept.combo, /1 items? · Alfredo Pasta\s*500 kcal/); assert.deepEqual(swept.comboDay, ["Alfredo Pasta"]); assert.equal(swept.stored, 2);
      // adding it back by hand sticks: the service's note is acted on once
      await page.evaluate(() => { const r = AutoFoods.apply("save", { name: "Adonis Protein Cookie Dough (50 g)", slot: "Fixed", kcal: 192, p: 22, c: 11.4, f: 6.2, when: "daily" }, S.docs.prefs.main, getDay(TODAY)); put("prefs", "main", r.prefs); setFeatureFlags({ retireFixed: "adonis" }); render(); });
      await page.waitForTimeout(200);
      assert.ok((await state()).rules.some(r => /adonis/.test(r)), "his own choice is kept");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });
    await t.test("a fresh open lands on Today, not the last screen", async () => {
      const ctx = await browser.newContext({ viewport: { width: 360, height: 800 } });
      await ctx.route(/^https:\/\/(fonts\.|www\.gstatic\.com)/, r => r.fulfill({ body: "" })); await ctx.route(/\/vendor\/firebase-/, r => r.fulfill({ body: "" }));
      const ready = async p => { await p.waitForFunction(() => document.querySelector("#main").children.length > 0); await p.evaluate(() => { const b = document.querySelector('.gs-wrap [data-gs="skip"]'); if (b) b.click(); }); };
      const tabOf = async () => { const p = await ctx.newPage(); await p.goto(APP); await ready(p); return p; };
      let page = await tabOf();
      await go(page, "food");
      assert.equal(await page.evaluate(() => view.tab), "food");
      // a reload inside the same run (sign-in, update) keeps the screen
      await page.reload(); await page.waitForFunction(() => document.querySelector("#main").children.length > 0);
      assert.equal(await page.evaluate(() => view.tab), "food");
      await page.close();
      // a new run of the app (new tab = new session, same saved data)
      page = await tabOf();
      assert.equal(await page.evaluate(() => view.tab), "today");
      // closed by Android in the middle of a workout: back on Train
      await page.evaluate(() => { localStorage.setItem("aziz-cut-tab", "train"); localStorage.setItem("lb_active", JSON.stringify({ id: "w1", name: "Upper", start: Date.now(), updated: Date.now(), exercises: [] })); });
      await page.close(); page = await tabOf();
      assert.equal(await page.evaluate(() => view.tab), "train");
      // an old unfinished workout does not hold the app on Train
      await page.evaluate(() => { localStorage.setItem("aziz-cut-tab", "train"); localStorage.setItem("lb_active", JSON.stringify({ id: "w1", name: "Upper", start: 1, updated: Date.now() - 7 * 3600e3, exercises: [] })); });
      await page.close(); page = await tabOf();
      assert.equal(await page.evaluate(() => view.tab), "today");
      // a link that names a screen still opens it
      await page.close(); page = await ctx.newPage(); await page.goto(APP + "#progress"); await ready(page);
      assert.equal(await page.evaluate(() => view.tab), "progress");
      await ctx.close();
    });

    await t.test("Dec 13 features: grocery list from planned food, supplement stock warning, year recap", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], today => {
        const d = seed(today), tm = addDays(today, 1);
        d.days[tm] = { date: tm, food: [{ id: "g1", name: "Chicken breast · 250 g", grams: 250, slot: "Meal 1", kcal: 410, p: 77, c: 0, f: 9, eaten: false }], water: 0, supps: {} };
        d.days[today].supps = { creatine: true };
        d.prefs = { main: { suppPlan: { creatine: { stock: { n: 4, since: today, took: true } } } } };
        return d;
      });
      await go(page, "food");
      const food = await page.evaluate(() => { const f = document.querySelector('details[data-keep="f:grocery"]'); f.open = true; return { sub: f.querySelector("summary small").textContent, body: f.textContent, plan: !!document.querySelector('[data-act="plannext"]') }; });
      assert.match(food.sub, /items? for the next 7 days/);
      assert.match(food.body, /Chicken breast/);
      assert.match(food.body, /250 g/);
      assert.ok(food.plan);
      await page.evaluate(() => document.querySelector('[data-act="plannext"]').click());
      assert.ok(await page.evaluate(() => !!document.querySelector(".fplan-note")));
      await go(page, "today");
      assert.match(await page.evaluate(() => document.querySelector('details[data-keep="f:drinks"] summary').textContent), /Creatine running low/);
      await go(page, "progress");
      await page.evaluate(() => { document.querySelector('[data-act="ptab"][data-k="reviews"]').click(); });
      await page.waitForTimeout(100);
      // From Dec 20 to Jan 7 the recap already opens on the year (mrDefault), so there is no "Your YYYY in Mizan" button to tap.
      await page.evaluate(() => { const b = [...document.querySelectorAll("[data-mr-month]")].find(x => /in Mizan/.test(x.textContent)); if (b) b.click(); else if (!mrDefault()) throw new Error("no year button"); });
      assert.match(await page.evaluate(() => document.querySelector(".mr").textContent), /Year recap/);
      assert.deepEqual(errors, []);
      await page.close();
    });
    await t.test("Dec 13 round 2: meal prep plans portions with undo, food stock card, warm-up for today", async () => {
      const { page, errors } = await openApp(browser, PHONES[0], today => {
        const d = seed(today);
        d.recipes = { stew: { id: "stew", name: "Chicken stew", servings: 4, ingredients: [{ name: "Chicken", nutrients: { kcal: 1600, p: 200, c: 40, f: 60 } }] } };
        return d;
      });
      await go(page, "food");
      const mp = await page.evaluate(() => { const f = document.querySelector('details[data-keep="f:mprep"]'); f.open = true; return f.textContent; });
      assert.match(mp, /Chicken stew/);
      assert.match(mp, /400/);
      await page.evaluate(() => { const f = document.getElementById("mpFri"); f.checked = false; f.dispatchEvent(new Event("change", { bubbles: true })); });
      await page.evaluate(() => document.querySelector('[data-act="mpGo"]').click());
      const n = await page.evaluate(() => Object.values(S.docs.days).reduce((a, d) => a + (d.food || []).filter(i => i.prep).length, 0));
      assert.equal(n, 4);
      await page.evaluate(() => document.querySelector("#toasts .undo, .toast .undo").click());
      assert.equal(await page.evaluate(() => Object.values(S.docs.days).reduce((a, d) => a + (d.food || []).filter(i => i.prep).length, 0)), 0);
      await go(page, "train");
      assert.ok(await page.evaluate(() => !!document.querySelector('details[data-keep="f:wc"]')));
      assert.deepEqual(errors, []);
      await page.close();
    });
  } finally {
    await browser.close();
  }
});
