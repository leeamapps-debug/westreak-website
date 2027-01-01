// Browser checks for the WeStreak website, using Playwright with Chromium (project-local install).
// Usage: node scripts/browser-checks.mjs
// Starts scripts/serve.mjs on its own port, then: screenshots of every page at 375 and 1280 wide in light
// and dark, the home page at 200 percent zoom; the invite and not-found behaviour of 404.html; axe-core on
// every page; the home page's and the friend page's Tab order; and what a screen reader would hear for key parts of
// each page.
// Writes the screenshots and browser-checks.txt into Website/checks. Exits 0 on PASS, 1 on FAIL.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve, join } from "node:path";

process.env.PLAYWRIGHT_BROWSERS_PATH ??= "0";
const { chromium, devices } = await import("playwright");

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const OUT = join(ROOT, "checks");
const PORT = 8788;
const BASE = "http://127.0.0.1:" + PORT;
const PAGES = [
  { name: "home", path: "/" },
  { name: "habit-tracker-with-a-friend", path: "/habit-tracker-with-a-friend" },
  { name: "support", path: "/support" },
  { name: "privacy", path: "/privacy" },
  { name: "terms", path: "/terms" },
  { name: "delete-account", path: "/delete-account" },
  { name: "not-found", path: "/no-such-page" },
  { name: "invite", path: "/invite/Ab3dEf6hIj9kLm2n" },
];

const lines = [];
let failures = 0;
function log(s) { lines.push(s); console.log(s); }
function check(ok, label, detail = "") {
  if (!ok) failures++;
  log((ok ? "PASS  " : "FAIL  ") + label + (detail && !ok ? "  |  " + detail : ""));
}

await mkdir(OUT, { recursive: true });

// 1. start the server
const server = spawn(process.execPath, [join(ROOT, "scripts", "serve.mjs"), String(PORT)], { stdio: ["ignore", "pipe", "inherit"] });
await new Promise((res, rej) => {
  server.stdout.on("data", (d) => { if (String(d).includes("Serving")) res(); });
  server.on("exit", (c) => rej(new Error("server exited " + c)));
  setTimeout(() => rej(new Error("server did not start")), 10000);
});

const browser = await chromium.launch();
const externalRequests = []; // { page, url, host }
const axeSource = await readFile(join(ROOT, "node_modules", "axe-core", "axe.min.js"), "utf8");

async function newPage(opts, pageName = "other") {
  const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"], ...opts });
  const page = await context.newPage();
  page.on("request", (r) => { if (!r.url().startsWith(BASE)) externalRequests.push({ page: pageName, url: r.url(), host: new URL(r.url()).host }); });
  return { context, page };
}

// The part of each badge picture that is actually drawn, as it is shown on the page. Google's picture has clear space
// built in, so the edges of the picture are not the edges of the badge.
async function drawnBadges(page, selector) {
  return page.evaluate((sel) => {
    const out = [];
    for (const img of document.querySelectorAll(sel)) {
      const r = img.getBoundingClientRect();
      const w = Math.round(r.width), h = Math.round(r.height);
      if (!w || !h || !img.naturalWidth) { out.push({ alt: img.alt, drawn: 0, top: 0, left: 0, right: 0 }); continue; }
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0, w, h);
      const d = ctx.getImageData(0, 0, w, h).data;
      let top = -1, bottom = -1, left = w, right = -1;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (d[(y * w + x) * 4 + 3] <= 128) continue;
          if (top < 0) top = y;
          bottom = y;
          if (x < left) left = x;
          if (x > right) right = x;
        }
      }
      out.push({ alt: img.alt, box: h, drawn: bottom - top + 1, top: Math.round(r.top + top), left: Math.round(r.left + left), right: Math.round(r.left + right + 1) });
    }
    return out;
  }, selector);
}

// The top of the home page (W11 and W12): the App Store badge and then the Google Play badge, each link big enough to
// tap and fully inside the viewport, the two badges lined up without overlapping, and no waiting list form.
const HERO_BADGES = [["App Store", "https://apps.apple.com/app/id6823546023"], ["Google Play", "https://play.google.com/store/apps/details?id=com.westreak.app"]];
// W13: the friend page shows the same two badges, so the part of the page to look in is a setting.
async function checkHeroBadges(page, width, label, scope = ".hero", where = "hero") {
  const r = await page.evaluate((scope) => {
    const rect = (e) => { const b = e.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
    const links = [...document.querySelectorAll(scope + " a")].map((a) => {
      const img = a.querySelector("img");
      return { href: a.getAttribute("href"), target: a.getAttribute("target"), ...rect(a), img: img && { ...rect(img), loaded: img.complete && img.naturalWidth > 0, shape: img.naturalWidth / img.naturalHeight } };
    });
    return { links, text: document.querySelector(scope).innerText, list: document.querySelectorAll("#waiting-list, form, input").length };
  }, scope);
  const inside = (b) => !!b && b.left >= 0 && b.right <= width && b.width > 0 && b.height > 0;
  check(JSON.stringify(r.links.map((l) => [l.href, l.target])) === JSON.stringify(HERO_BADGES.map(([, href]) => [href, null])),
    `${label}: the ${where} has the App Store link and then the Google Play link, both opening in the same tab`, JSON.stringify(r.links.map((l) => l.href)));
  for (const [store, href] of HERO_BADGES) {
    const link = r.links.find((l) => l.href === href);
    check(inside(link) && link.width >= 44 && link.height >= 44, `${label}: the ${store} badge link is fully visible and at least 44 by 44`, JSON.stringify(link));
    const img = link && link.img;
    check(inside(img) && img.loaded && Math.abs(img.width / img.height / img.shape - 1) <= 0.02, `${label}: the ${store} badge picture loads and keeps its shape`, JSON.stringify(img));
  }
  const [a, b] = r.links;
  const apart = r.links.length === 2 && (a.right <= b.left || a.bottom <= b.top);
  const drawn = await drawnBadges(page, scope + " a img");
  const level = drawn.length === 2 && Math.abs(drawn[0].drawn - drawn[1].drawn) <= 2 && (Math.abs(drawn[0].top - drawn[1].top) <= 2 || Math.abs(drawn[0].left - drawn[1].left) <= 2);
  check(apart && level, `${label}: the two badges do not overlap, are drawn the same height, and line up side by side or one under the other`, JSON.stringify({ links: r.links.map((l) => [l.left, l.top, l.right, l.bottom]), drawn }));
  const rings = await page.evaluate((scope) => [...document.querySelectorAll(scope + " a")].map((e) => {
    e.focus();
    const s = getComputedStyle(e), b = e.getBoundingClientRect(), out = parseFloat(s.outlineOffset) + parseFloat(s.outlineWidth);
    const ring = { drawn: s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2, left: b.left - out, right: b.right + out, top: b.top - out, bottom: b.bottom + out };
    e.blur();
    return ring;
  }), scope);
  // The Google Play link comes second, so its ring must start to the right of the App Store badge or below it.
  const clear = rings.length === 2 && (rings[1].left >= a.right || rings[1].top >= a.bottom);
  check(clear && rings.every((g) => g.drawn && g.left >= 0 && g.right <= width), `${label}: the focus ring round each badge is fully on the screen, and Google Play's does not cover the App Store badge`, JSON.stringify(rings));
  check(!/coming soon/i.test(r.text), `${label}: nothing in the ${where} is called coming soon`, r.text);
  check(r.list === 0, `${label}: there is no waiting list section, form or input`, "found " + r.list);
}

// Pictures marked loading lazy (the app screenshots on the home page, W8) only load when they come near the screen.
// Before a full-page screenshot, bring each one into view, wait for it, then go back to the top.
async function loadLazyImages(page) {
  const imgs = page.locator("img[loading=lazy]");
  const n = await imgs.count();
  if (n === 0) return;
  for (let i = 0; i < n; i++) {
    await imgs.nth(i).scrollIntoViewIfNeeded();
    try { await imgs.nth(i).evaluate((e) => e.complete || new Promise((res) => { e.addEventListener("load", res); e.addEventListener("error", res); }), null, { timeout: 10000 }); } catch { /* a picture that will not load is reported by the W8 checks */ }
  }
  await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: "instant" }));
}

// No cookie for any domain and nothing in the page's storage.
async function checkNoCookiesOrStorage(context, page, label) {
  const cookies = await context.cookies();
  check(cookies.length === 0, `${label}: the browser holds no cookies for any domain`, JSON.stringify(cookies.map((c) => c.domain + " " + c.name)));
  const st = await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length }));
  check(st.local === 0 && st.session === 0, `${label}: localStorage and sessionStorage are empty`, JSON.stringify(st));
}

try {
  // 2. screenshots, horizontal scroll, axe, aria snapshots
  for (const p of PAGES) {
    for (const scheme of ["light", "dark"]) {
      for (const width of [375, 1280]) {
        const { context, page } = await newPage({ viewport: { width, height: width === 375 ? 812 : 900 }, colorScheme: scheme }, p.name);
        const resp = await page.goto(BASE + p.path, { waitUntil: "networkidle" });
        const file = `${p.name}-${width}-${scheme}.png`;
        await loadLazyImages(page);
        await page.screenshot({ path: join(OUT, file), fullPage: true });
        log("SHOT  " + file + " (status " + resp.status() + ")");
        const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
        check(scrollW <= width, `${p.name} at ${width} ${scheme}: no sideways scrolling`, `scrollWidth ${scrollW}`);
        if (p.name === "home") {
          await checkHeroBadges(page, width, `home at ${width} ${scheme}`);
          await checkNoCookiesOrStorage(context, page, `home at ${width} ${scheme}`);
        }
        if (p.name === "habit-tracker-with-a-friend" && resp.status() === 200) {
          await checkHeroBadges(page, width, `friend page at ${width} ${scheme}`, "main", "main content");
          await checkNoCookiesOrStorage(context, page, `friend page at ${width} ${scheme}`);
        }
        await context.close();
      }
    }

    // 320 wide, light only: the narrowest phone
    {
      const { context, page } = await newPage({ viewport: { width: 320, height: 640 } }, p.name);
      await page.goto(BASE + p.path, { waitUntil: "networkidle" });
      const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
      check(scrollW <= 320, `${p.name} at 320: no sideways scrolling`, `scrollWidth ${scrollW}`);
      await context.close();
    }

    // axe-core, 1280 light
    {
      const { context, page } = await newPage({ viewport: { width: 1280, height: 900 } }, p.name);
      await page.goto(BASE + p.path, { waitUntil: "networkidle" });
      if (p.name === "home" || p.name === "habit-tracker-with-a-friend") {
        for (const name of ["Download on the App Store", "Get it on Google Play"]) {
          check(await page.getByRole("link", { name, exact: true }).count() === 1, `${p.name}: a screen reader hears one link named ${name}, there before axe-core runs`);
        }
      }
      await page.addScriptTag({ content: axeSource });
      const result = await page.evaluate(async () => {
        const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
        return {
          violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 5) })),
          passes: r.passes.length,
          incomplete: r.incomplete.map((v) => v.id),
        };
      });
      check(result.violations.length === 0, `${p.name}: axe-core finds no violations (${result.passes} rules passed, ${result.incomplete.length} needing manual review: ${result.incomplete.join(", ") || "none"})`,
        JSON.stringify(result.violations));
      for (const v of result.violations) log("  AXE   " + v.impact + " " + v.id + ": " + v.help + " at " + v.nodes.join("; "));

      // what a screen reader would hear
      const parts = [["header", "header"], ["hero", "main section:first-of-type, main #invite:not([hidden]), main #not-found:not([hidden])"], ["pricing", "section[aria-labelledby=pricing-heading]"], ["first question", ".faq h3:first-of-type"]];
      log("TREE  " + p.name);
      for (const [label, sel] of parts) {
        const loc = page.locator(sel).first();
        if ((await loc.count()) === 0) continue;
        let snap = await loc.ariaSnapshot();
        if (label === "first question") {
          const answer = await page.locator(".faq h3:first-of-type + p").first().ariaSnapshot();
          snap += "\n" + answer;
        }
        log("  [" + label + "]\n" + snap.split("\n").map((l) => "      " + l).join("\n"));
      }
      await context.close();
    }
  }

  // 3. home page at 200 percent zoom (a 1280 window at 200 percent is 640 CSS pixels wide, drawn at scale 2)
  {
    const { context, page } = await newPage({ viewport: { width: 640, height: 450 }, deviceScaleFactor: 2 }, "home");
    await page.goto(BASE + "/", { waitUntil: "networkidle" });
    await loadLazyImages(page);
    await page.screenshot({ path: join(OUT, "home-1280-zoom200-light.png"), fullPage: true });
    log("SHOT  home-1280-zoom200-light.png");
    const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
    check(scrollW <= 640, "home at 200 percent zoom: no sideways scrolling", `scrollWidth ${scrollW}`);
    await checkHeroBadges(page, 640, "home at 200 percent zoom");
    await context.close();
  }

  // 4. invite behaviour
  {
    const { context, page } = await newPage({ viewport: { width: 375, height: 812 } });
    const resp = await page.goto(BASE + "/invite/Ab3dEf6hIj9kLm2n", { waitUntil: "networkidle" });
    check(resp.status() === 404, "invite address is served by 404.html with status 404", String(resp.status()));
    check((await page.title()) === "You're Invited to WeStreak", "invite page title is You're Invited to WeStreak", await page.title());
    check(await page.locator("#invite").isVisible(), "invite content is shown");
    check(!(await page.locator("#not-found").isVisible()), "not-found content is hidden on the invite page");
    check((await page.locator("h1:visible").textContent()).trim() === "You've been invited to WeStreak", "invite heading reads You've been invited to WeStreak");
    await page.getByRole("button", { name: "Copy invite link" }).click();
    await page.waitForFunction(() => document.getElementById("copy-status").textContent.length > 0);
    const status = (await page.locator("#copy-status").textContent()).trim();
    check(status === "Invite link copied.", "copy button announces Invite link copied.", status);
    const role = await page.locator("#copy-status").getAttribute("role");
    const live = await page.locator("#copy-status").getAttribute("aria-live");
    check(role === "status" && live === "polite", "announcement sits in a polite live region");
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    check(clip === BASE + "/invite/Ab3dEf6hIj9kLm2n", "clipboard holds the full page address", clip);
    await context.close();
  }
  {
    const { context, page } = await newPage({ viewport: { width: 375, height: 812 } });
    await page.goto(BASE + "/invite", { waitUntil: "networkidle" });
    check(await page.locator("#invite").isVisible(), "/invite with no code also shows the invite content");
    await context.close();
  }
  // invite without JavaScript: the not-found content shows
  {
    const { context, page } = await newPage({ viewport: { width: 375, height: 812 }, javaScriptEnabled: false });
    await page.goto(BASE + "/invite/Ab3dEf6hIj9kLm2n");
    check(await page.locator("#not-found").isVisible() && !(await page.locator("#invite").isVisible()), "without JavaScript the not-found content shows");
    await context.close();
  }

  // 4b. the get-the-app invite page (W5): three steps, the copy button inside step 1, and one launch-day switch
  // per store. Since W12 the page is published with both stores on. To test the switch without
  // changing the page, the test serves its own copy of 404.html through page.route with the STORE_LIVE values set.
  {
    const INVITE = "/invite/Ab3dEf6hIj9kLm2n";
    const SOON_BOTH = "Coming soon to the App Store and Google Play.";
    const STORE = {
      appStore: { alt: "Download on the App Store", href: "https://apps.apple.com/app/id6823546023", soon: "Coming soon to the App Store." },
      googlePlay: { alt: "Get it on Google Play", href: "https://play.google.com/store/apps/details?id=com.westreak.app", soon: "Coming soon to Google Play." },
    };
    const STEP1 = "Copy your invite link, so it's ready when WeStreak opens.";
    const STEP2 = "Get WeStreak.";
    const STEP3 = "Open WeStreak, tap I have an invite code or link, and paste the link. Or type the six-character code your partner sent you.";
    const DEVICES = {
      iPhone: { ...devices["iPhone 13"] },
      Android: { ...devices["Pixel 5"] },
      desktop: { viewport: { width: 1280, height: 900 } },
    };

    async function openInvite(deviceOpts, live, initScript) {
      const { context, page } = await newPage(deviceOpts, "invite");
      if (initScript) await page.addInitScript(initScript);
      let flippedOk = true;
      if (live) {
        let html = await readFile(join(ROOT, "404.html"), "utf8");
        for (const key of Object.keys(STORE)) {
          const setting = new RegExp("(\\b" + key + "\\s*:\\s*)(?:true|false)\\b");
          if (!setting.test(html)) flippedOk = false;
          html = html.replace(setting, "$1" + live[key]);
        }
        await page.route((url) => url.pathname === INVITE, (route) => route.fulfill({ status: 404, contentType: "text/html; charset=utf-8", body: html }));
      }
      await page.goto(BASE + INVITE, { waitUntil: "networkidle" });
      return { context, page, flippedOk };
    }

    async function readInvite(page) {
      return page.evaluate(() => {
        const norm = (s) => s.replace(/\s+/g, " ").trim();
        const steps = [...document.querySelectorAll("#invite > ol > li")];
        const status = document.getElementById("copy-status");
        const button = document.getElementById("copy-link");
        const imgs = [...document.querySelectorAll("#invite a img")];
        const shown = imgs.filter((i) => i.getClientRects().length > 0);
        const firstPara = steps[0] ? steps[0].querySelector("p") : null;
        return {
          count: steps.length,
          step1: firstPara ? norm(firstPara.innerText) : "",
          step2: steps[1] ? norm(steps[1].innerText) : "",
          step3: steps[2] ? norm(steps[2].innerText) : "",
          buttonInStep1: !!(steps[0] && button && steps[0].contains(button)),
          statusAfterButton: !!(steps[0] && status && button && steps[0].contains(status) && status.previousElementSibling && status.previousElementSibling.contains(button)),
          inviteText: norm(document.getElementById("invite").innerText),
          shown: shown.map((i) => i.alt),
          broken: shown.filter((i) => !(i.complete && i.naturalWidth > 0)).map((i) => i.alt),
        };
      });
    }

    // want: { badges: [store keys whose badge must show, in order], soon: the coming soon words, or null for none }
    async function checkInvite(page, label, want) {
      const s = await readInvite(page);
      const wantStep2 = STEP2 + (want.soon ? " " + want.soon : "");
      const soonCount = s.inviteText.split("Coming soon").length - 1;
      check(s.step2 === wantStep2 && soonCount === (want.soon ? 1 : 0),
        `${label}: step 2 reads exactly ${wantStep2}${want.soon ? "" : " with no coming soon words anywhere"}`, s.step2);
      const wantAlts = want.badges.map((k) => STORE[k].alt);
      check(JSON.stringify(s.shown) === JSON.stringify(wantAlts) && s.broken.length === 0,
        `${label}: ${wantAlts.length ? "the only badge shown is " + wantAlts.join(" and ") + ", and its picture loads" : "no badge is visible"}`, JSON.stringify({ shown: s.shown, broken: s.broken }));
      for (const k of Object.keys(STORE)) {
        const link = page.getByRole("link", { name: STORE[k].alt, exact: true });
        const n = await link.count();
        if (want.badges.includes(k)) {
          const href = n === 1 ? await link.getAttribute("href") : null;
          const target = n === 1 ? await link.getAttribute("target") : null;
          check(n === 1 && href === STORE[k].href && target === null,
            `${label}: a screen reader hears a link named ${STORE[k].alt}, going to ${STORE[k].href} in the same tab`, JSON.stringify({ n, href, target }));
        } else {
          check(n === 0, `${label}: no link named ${STORE[k].alt} is offered`, String(n));
        }
      }
      return s;
    }

    async function axeViolations(page) {
      await page.addScriptTag({ content: axeSource });
      return page.evaluate(async () => {
        const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
        return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 5) }));
      });
    }

    // The page as it is published: both stores on, on an iPhone, an Android phone and a desktop.
    const PUBLISHED = {
      iPhone: { badges: ["appStore"], soon: null },
      Android: { badges: ["googlePlay"], soon: null },
      desktop: { badges: ["appStore", "googlePlay"], soon: null },
    };
    for (const [name, opts] of Object.entries(DEVICES)) {
      const { context, page } = await openInvite(opts, null);
      const label = `invite as published, ${name}`;
      const s = await checkInvite(page, label, PUBLISHED[name]);
      if (name === "iPhone") {
        check(page.viewportSize().width < 450 && s.shown.includes(STORE.appStore.alt) && !/coming soon to the app store/i.test(s.inviteText),
          "W11: on a phone-sized iPhone visit the invite page shows the App Store badge and does not say the App Store is coming soon", JSON.stringify({ shown: s.shown, text: s.step2 }));
      }
      check(s.count === 3 && s.step1 === STEP1 && s.step3 === STEP3, `${label}: the three new steps show`, JSON.stringify([s.count, s.step1, s.step3]));
      check(s.buttonInStep1 && s.statusAfterButton, `${label}: the Copy invite link button sits inside step 1, with the status line straight after it`);
      await page.getByRole("button", { name: "Copy invite link" }).click();
      await page.waitForFunction(() => document.getElementById("copy-status").textContent.length > 0);
      const said = (await page.locator("#copy-status").textContent()).trim();
      const clip = await page.evaluate(() => navigator.clipboard.readText());
      check(said === "Invite link copied." && clip === BASE + INVITE, `${label}: the button copies the page address and says Invite link copied.`, said + " | " + clip);
      const v = await axeViolations(page);
      check(v.length === 0, `${label}: axe-core finds no violations`, JSON.stringify(v));
      await context.close();
    }

    // The launch-day switch, in the test's own copy of the page only.
    const CASES = [
      { label: "both stores off", live: { appStore: false, googlePlay: false }, want: {
        iPhone: { badges: [], soon: SOON_BOTH },
        Android: { badges: [], soon: SOON_BOTH },
        desktop: { badges: [], soon: SOON_BOTH } } },
      { label: "the App Store on only", live: { appStore: true, googlePlay: false }, want: {
        iPhone: { badges: ["appStore"], soon: null },
        Android: { badges: [], soon: STORE.googlePlay.soon },
        desktop: { badges: ["appStore"], soon: STORE.googlePlay.soon } } },
      { label: "Google Play on only", live: { appStore: false, googlePlay: true }, want: {
        iPhone: { badges: [], soon: STORE.appStore.soon },
        Android: { badges: ["googlePlay"], soon: null },
        desktop: { badges: ["googlePlay"], soon: STORE.appStore.soon } } },
      { label: "both stores on", live: { appStore: true, googlePlay: true }, want: {
        iPhone: { badges: ["appStore"], soon: null },
        Android: { badges: ["googlePlay"], soon: null },
        desktop: { badges: ["appStore", "googlePlay"], soon: null } } },
    ];
    for (const c of CASES) {
      for (const [name, opts] of Object.entries(DEVICES)) {
        const { context, page, flippedOk } = await openInvite(opts, c.live);
        const label = `invite test copy with ${c.label}, ${name}`;
        check(flippedOk, `${label}: the test flipped the STORE_LIVE switch in its own copy of 404.html`);
        await checkInvite(page, label, c.want[name]);
        if (c.label === "both stores on") {
          const v = await axeViolations(page);
          check(v.length === 0, `${label}: axe-core finds no violations with the badge showing`, JSON.stringify(v));
        }
        if (c.label === "both stores on" && name === "desktop") {
          // The two badges must look the same height.
          const drawn = await drawnBadges(page, "#invite a img");
          const ok = drawn.length === 2 && drawn.every((d) => d.drawn >= 50 && d.drawn <= 58) && Math.abs(drawn[0].drawn - drawn[1].drawn) <= 2 && Math.abs(drawn[0].top - drawn[1].top) <= 2;
          check(ok, `${label}: the two badges are drawn the same height, about 54 pixels (${drawn.map((d) => d.alt + " " + d.drawn).join(", ")}), and line up`, JSON.stringify(drawn));
        }
        await context.close();
      }
    }

    // An iPad that says it is a Mac: a Mac platform with more than one touch point counts as an iPad.
    {
      const ipad = { viewport: { width: 1024, height: 1366 }, hasTouch: true, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15" };
      const pretend = () => {
        Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel" });
        Object.defineProperty(Navigator.prototype, "maxTouchPoints", { get: () => 5 });
      };
      const { context, page, flippedOk } = await openInvite(ipad, { appStore: true, googlePlay: true }, pretend);
      const label = "invite test copy with both stores on, iPad that says it is a Mac";
      check(flippedOk, `${label}: the test flipped the STORE_LIVE switch in its own copy of 404.html`);
      await checkInvite(page, label, { badges: ["appStore"], soon: null });
      await context.close();
    }

    // Both badges on the narrowest phone width still fit.
    {
      const { context, page, flippedOk } = await openInvite({ viewport: { width: 320, height: 640 } }, { appStore: true, googlePlay: true });
      const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
      const shown = (await readInvite(page)).shown.length;
      check(flippedOk && shown === 2 && scrollW <= 320, "invite test copy with both stores on, at 320 wide: both badges show with no sideways scrolling", `shown ${shown} scrollWidth ${scrollW}`);
      await context.close();
    }
  }

  // 5. not found behaviour
  {
    const { context, page } = await newPage({ viewport: { width: 375, height: 812 } });
    const resp = await page.goto(BASE + "/no-such-page", { waitUntil: "networkidle" });
    check(resp.status() === 404, "/no-such-page returns status 404", String(resp.status()));
    check((await page.title()) === "Page Not Found, WeStreak", "not-found title is Page Not Found, WeStreak", await page.title());
    check(await page.locator("#not-found").isVisible() && !(await page.locator("#invite").isVisible()), "not-found content shows and invite content is hidden");
    await context.close();
  }

  // 6. keyboard order on the home page
  {
    const { context, page } = await newPage({ viewport: { width: 1280, height: 900 } }, "home");
    await page.goto(BASE + "/", { waitUntil: "networkidle" });
    const order = [];
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press("Tab");
      const d = await page.evaluate(() => {
        const e = document.activeElement;
        if (!e || e === document.body) return "body";
        const text = (e.getAttribute("aria-label") || e.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40);
        const cs = getComputedStyle(e);
        const r = e.getBoundingClientRect();
        return `${e.tagName.toLowerCase()} "${text}" href=${e.getAttribute("href") || ""} focusRing=${cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0} size=${Math.round(r.width)}x${Math.round(r.height)}`;
      });
      order.push(d);
      if (d === "body" && i > 0) break;
    }
    log("TAB   home page keyboard order:");
    order.forEach((o, i) => log(`      ${i + 1}. ${o}`));
    check(order[0].startsWith('a "Skip to main content"'), "first Tab stop is the skip link");
    const stops = HERO_BADGES.map(([, href]) => order.findIndex((o) => o.includes(` href=${href} `)));
    check(stops[0] > 0 && stops[1] === stops[0] + 1 && stops.every((i) => order[i].includes("focusRing=true")),
      "W12: Tab goes from the App Store badge straight to the Google Play badge, each with a visible focus ring", JSON.stringify(stops));
    check(order.slice(0, 12).every((o) => o === "body" || o.includes("focusRing=true")), "every Tab stop shows a visible focus ring");
    const small = order.filter((o) => { const m = o.match(/size=(\d+)x(\d+)/); return m && (Number(m[1]) < 48 || Number(m[2]) < 48) && !o.includes("Skip to main"); });
    check(small.length === 0, "every link and button in the Tab order is at least 48 by 48", small.join("; "));
    await context.close();
  }

  // 6b. content that is not allowed, how we keep WeStreak safe, the emergency line and the plain privacy summary (W6).
  // On the terms, support and privacy pages, at 375 and 1280 wide, in light and dark: the new headings are in the
  // accessibility tree at the right level and in the right order; the In a few words box has enough contrast
  // against its background; every new link works and lands on its section; and axe-core finds no violations with
  // the new words on the page.
  {
    const EMAIL = "info@leeamapplications.com";
    const MAILTO = "mailto:" + EMAIL;
    const NOT_ALLOWED = "Content that is not allowed";
    const SAFE = "How we keep WeStreak safe";
    const QUESTION = "WeStreak says a name or habit is not allowed.";
    const FEW = "In a few words";

    // Every heading inside main as a screen reader would meet it, in order: [{ level, name }].
    async function headings(page) {
      const snap = await page.locator("main").ariaSnapshot();
      const out = [];
      for (const line of snap.split("\n")) {
        const m = line.match(/heading "(.*)" \[level=(\d)\]/);
        if (m) out.push({ level: Number(m[2]), name: m[1] });
      }
      return out;
    }
    const around = (hs, name) => {
      const i = hs.findIndex((h) => h.name === name);
      return { i, n: hs.filter((h) => h.name === name).length, level: i >= 0 ? hs[i].level : 0, before: i > 0 ? hs[i - 1] : null, after: i >= 0 && i + 1 < hs.length ? hs[i + 1] : null };
    };
    const is = (h, level, name) => !!h && h.level === level && h.name === name;

    // Click the one link and wait until the address ends with the hash and the section's heading is inside the viewport.
    async function lands(page, link, hash, path) {
      const n = await link.count();
      if (n !== 1) return "found " + n + " links";
      await link.click();
      try {
        await page.waitForFunction(([h, p]) => {
          if (location.hash !== h || (p && location.pathname !== p)) return false;
          const e = document.getElementById(h.slice(1));
          if (!e || e.tagName !== "H2") return false;
          const r = e.getBoundingClientRect();
          return r.top >= -1 && r.bottom <= innerHeight + 1;
        }, [hash, path || null], { timeout: 8000 });
        return "";
      } catch {
        return "did not land, the address is " + page.url();
      }
    }

    async function mailtoOk(scope) {
      const link = scope.getByRole("link", { name: EMAIL, exact: true });
      const n = await link.count();
      return { ok: n === 1 && (await link.getAttribute("href")) === MAILTO, n };
    }

    async function axeClean(page) {
      await page.addScriptTag({ content: axeSource });
      return page.evaluate(async () => {
        const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
        return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 5) }));
      });
    }

    for (const scheme of ["light", "dark"]) {
      for (const width of [375, 1280]) {
        const view = { viewport: { width, height: width === 375 ? 812 : 900 }, colorScheme: scheme };
        const at = `at ${width} ${scheme}`;

        // the terms page
        {
          const { context, page } = await newPage(view, "terms");
          await page.goto(BASE + "/terms", { waitUntil: "networkidle" });
          const label = `W6 terms ${at}`;
          const hs = await headings(page);
          const na = around(hs, NOT_ALLOWED);
          check(na.n === 1 && na.level === 2 && is(na.before, 2, "Acceptable use") && is(na.after, 2, "Reporting a problem with a partner"),
            `${label}: a screen reader meets the level 2 heading ${NOT_ALLOWED} between Acceptable use and Reporting a problem with a partner`, JSON.stringify(na));
          const ks = around(hs, SAFE);
          check(ks.n === 1 && ks.level === 2 && is(ks.before, 2, "Reporting a problem with a partner") && is(ks.after, 2, "Not medical advice"),
            `${label}: a screen reader meets the level 2 heading ${SAFE} between Reporting a problem with a partner and Not medical advice`, JSON.stringify(ks));
          const has = (await page.locator("section[aria-labelledby=not-allowed] ol > li").count()) === 9 && (await page.locator("section[aria-labelledby=keeping-safe] p").count()) === 6;
          const v = await axeClean(page);
          check(has && v.length === 0, `${label}: axe-core finds no violations with the two new sections on the page`, has ? JSON.stringify(v) : "the new sections are not on the page");
          const toc = page.getByRole("navigation", { name: "Sections of these terms" });
          let why = await lands(page, toc.getByRole("link", { name: NOT_ALLOWED, exact: true }), "#not-allowed");
          check(why === "", `${label}: the contents link ${NOT_ALLOWED} lands on its section`, why);
          why = await lands(page, toc.getByRole("link", { name: SAFE, exact: true }), "#keeping-safe");
          check(why === "", `${label}: the contents link ${SAFE} lands on its section`, why);
          why = await lands(page, page.locator("section[aria-labelledby=acceptable-use]").getByRole("link", { name: NOT_ALLOWED, exact: true }), "#not-allowed");
          check(why === "", `${label}: the link ${NOT_ALLOWED} in Acceptable use lands on its section`, why);
          const mail = await mailtoOk(page.locator("section[aria-labelledby=keeping-safe]"));
          check(mail.ok, `${label}: the email address in ${SAFE} is one link that opens an email to ${EMAIL}`, "found " + mail.n);
          await context.close();
        }

        // the support page
        {
          const { context, page } = await newPage(view, "support");
          await page.goto(BASE + "/support", { waitUntil: "networkidle" });
          const label = `W6 support ${at}`;
          const hs = await headings(page);
          const q = around(hs, QUESTION);
          check(q.n === 1 && q.level === 3 && is(q.before, 3, "How do I unpair?") && is(q.after, 2, "Report a problem with your partner"),
            `${label}: a screen reader meets the level 3 heading ${QUESTION} as the last of the Common questions`, JSON.stringify(q));
          const answer = page.locator("section[aria-labelledby=common-heading] > h3:last-of-type + p");
          const has = (await page.getByRole("heading", { name: QUESTION, exact: true }).count()) === 1 && (await answer.count()) === 1;
          const v = await axeClean(page);
          check(has && v.length === 0, `${label}: axe-core finds no violations with the new question on the page`, has ? JSON.stringify(v) : "the new question is not on the page");
          const mail = has ? await mailtoOk(answer) : { ok: false, n: 0 };
          check(mail.ok, `${label}: the email address in the new answer is one link that opens an email to ${EMAIL}`, "found " + mail.n);
          const why = has ? await lands(page, answer.getByRole("link", { name: "how we keep WeStreak safe", exact: true }), "#keeping-safe", "/terms") : "the new question is not on the page";
          const heard = why === "" ? await page.getByRole("heading", { name: SAFE, level: 2, exact: true }).count() : 0;
          check(why === "" && heard === 1, `${label}: the link how we keep WeStreak safe opens the terms page and lands on the ${SAFE} section`, why || "headings found " + heard);
          await context.close();
        }

        // the privacy page
        {
          const { context, page } = await newPage(view, "privacy");
          await page.goto(BASE + "/privacy", { waitUntil: "networkidle" });
          const label = `W6 privacy ${at}`;
          const hs = await headings(page);
          const few = around(hs, FEW);
          check(few.n === 1 && few.level === 2 && few.i === 1 && is(few.before, 1, "WeStreak privacy policy") && is(few.after, 2, "The short version"),
            `${label}: a screen reader meets the level 2 heading ${FEW} first, straight before The short version`, JSON.stringify(few));
          const box = await page.evaluate(() => {
            const el = document.querySelector("section.callout[aria-labelledby=in-a-few-words]");
            if (!el) return null;
            const rgb = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[\s,\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
            const lum = (c) => { const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
            const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
            const bg = rgb(getComputedStyle(el).backgroundColor);
            const texts = [...el.querySelectorAll("h2, p, a")].map((e) => {
              const c = rgb(getComputedStyle(e).color);
              const own = rgb(getComputedStyle(e).backgroundColor);
              return { tag: e.tagName.toLowerCase(), ratio: bg && c && c.a === 1 ? Math.round(ratio(c, bg) * 100) / 100 : 0, plain: !own || own.a === 0 };
            });
            return { bg: getComputedStyle(el).backgroundColor, solid: !!bg && bg.a === 1, texts };
          });
          const lowest = box && box.texts.length ? Math.min(...box.texts.map((t) => t.ratio)) : 0;
          check(!!box && box.solid && box.texts.length === 7 && box.texts.every((t) => t.plain && t.ratio >= 4.5),
            `${label}: the ${FEW} box has a solid background, and its heading, five paragraphs and link all have a contrast of at least 4.5 to 1 against it${lowest ? " (lowest " + lowest + " to 1)" : ""}`, JSON.stringify(box));
          const v = await axeClean(page);
          check(!!box && v.length === 0, `${label}: axe-core finds no violations with the ${FEW} box on the page`, box ? JSON.stringify(v) : "the box is not on the page");
          const why = await lands(page, page.getByRole("navigation", { name: "Sections of this policy" }).getByRole("link", { name: FEW, exact: true }), "#in-a-few-words");
          check(why === "", `${label}: the contents link ${FEW} lands on the box`, why);
          const mail = await mailtoOk(page.locator("section[aria-labelledby=in-a-few-words]"));
          check(mail.ok, `${label}: the email address in the ${FEW} box is one link that opens an email to ${EMAIL}`, "found " + mail.n);
          await context.close();
        }
      }
    }
  }

  // 6c. the app screenshots on the home page (W8). At 320, 768 and 1280 wide, in light and dark: the section is on
  // the page, every screenshot loads, nothing scrolls sideways, and axe-core finds no violations with the pictures
  // showing. At 200 percent zoom the section still reads in order.
  {
    const HEADING = "A look inside WeStreak";
    const ALTS = [
      "Cheer each other on. Sam and Jo's shared habit grid with a 22-day streak, and a Cheer button because Jo has finished today.",
      "Turn your keys together. A reward chest in two colours with a keyhole for each partner, and the words Tap the chest to turn your key.",
      "Earn rewards as a pair. A 30-day streak badge, a two-colour flame with 30 inside, and a Claim achievement button.",
      "Nudge, don't nag. One plan covers you both. The shared grid shows Jo has 1 habit left, with a Nudge button beside it.",
      "Miss a day? You're covered. A streak save fills Friday on the shared grid, so the 25-day streak carries on.",
      "See your week together. A weekly recap card: you two showed up 6 of 7 days, with your strongest habit together.",
      "Fill your trophy cabinet. Claimed trophies and badges, Jo's sealed promise of dinner out, and a together card.",
      "Built for VoiceOver. The shared habits screen in extra-large text, with the streak and Cheer button easy to read.",
    ];
    const SECTION = "section[aria-labelledby=screens-heading]";

    // The pictures load lazily, so bring each one into view and wait until the browser has finished with it.
    async function readScreens(page) {
      const imgs = page.locator(SECTION + " img");
      const n = await imgs.count();
      for (let i = 0; i < n; i++) {
        await imgs.nth(i).scrollIntoViewIfNeeded();
        try { await imgs.nth(i).evaluate((e) => e.complete || new Promise((res) => { e.addEventListener("load", res); e.addEventListener("error", res); }), null, { timeout: 10000 }); } catch { /* reported below as not loaded */ }
      }
      return page.evaluate((sel) => {
        const s = document.querySelector(sel);
        if (!s) return null;
        const list = s.querySelector("ul");
        const pics = [...s.querySelectorAll("img")].map((e) => {
          const r = e.getBoundingClientRect();
          return { alt: e.alt, loaded: e.complete && e.naturalWidth > 0, natural: e.naturalWidth, file: e.currentSrc.split("/").pop(),
            left: Math.round(r.left + scrollX), right: Math.round(r.right + scrollX), top: Math.round(r.top + scrollY), width: Math.round(r.width), height: Math.round(r.height) };
        });
        return { pics, pageScroll: document.documentElement.scrollWidth, listScroll: list ? list.scrollWidth : 0, listClient: list ? list.clientWidth : 0,
          columns: new Set(pics.map((p) => p.left)).size };
      }, SECTION);
    }

    for (const scheme of ["light", "dark"]) {
      for (const [width, height, columns] of [[320, 640, 2], [768, 1024, 4], [1280, 900, 4]]) {
        const { context, page } = await newPage({ viewport: { width, height }, colorScheme: scheme }, "home");
        await page.goto(BASE + "/", { waitUntil: "networkidle" });
        const label = `W8 home at ${width} ${scheme}`;
        const heard = await page.getByRole("region", { name: HEADING, exact: true }).getByRole("heading", { name: HEADING, level: 2, exact: true }).count();
        check(heard === 1, `${label}: a screen reader meets a region and a level 2 heading named ${HEADING}`, "found " + heard);
        const s = await readScreens(page);
        const pics = s ? s.pics : [];
        const broken = pics.filter((p) => !p.loaded).map((p) => p.alt.slice(0, 30));
        check(pics.length === 8 && broken.length === 0, `${label}: all eight screenshots load (natural width above zero)`, `found ${pics.length}, not loaded: ${JSON.stringify(broken)}`);
        check(JSON.stringify(pics.map((p) => p.alt)) === JSON.stringify(ALTS), `${label}: the eight screenshots carry their approved alt text, in order`, JSON.stringify(pics.map((p) => p.alt.slice(0, 24))));
        check(!!s && s.pageScroll <= width && s.listScroll <= s.listClient && pics.length === 8 && pics.every((p) => p.left >= 0 && p.right <= width && p.width > 0),
          `${label}: no sideways scrolling, on the page or inside the section, and every screenshot sits inside the screen`, s ? `page ${s.pageScroll}, list ${s.listScroll} of ${s.listClient}` : "the section is not on the page");
        check(!!s && s.columns === columns, `${label}: the screenshots sit in ${columns} columns`, s ? String(s.columns) : "the section is not on the page");
        await page.addScriptTag({ content: axeSource });
        const v = await page.evaluate(async () => {
          const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
          return r.violations.map((x) => ({ id: x.id, impact: x.impact, nodes: x.nodes.map((n) => n.target.join(" ")).slice(0, 5) }));
        });
        check(pics.length === 8 && broken.length === 0 && v.length === 0, `${label}: axe-core finds no violations with the screenshots showing`, pics.length === 8 ? JSON.stringify(v) : "the screenshots are not on the page");
        await context.close();
      }
    }

    // 200 percent zoom: a 1280 window at 200 percent is 640 CSS pixels wide, drawn at scale 2.
    {
      const { context, page } = await newPage({ viewport: { width: 640, height: 450 }, deviceScaleFactor: 2 }, "home");
      await page.goto(BASE + "/", { waitUntil: "networkidle" });
      const label = "W8 home at 200 percent zoom";
      const s = await readScreens(page);
      const pics = s ? s.pics : [];
      check(pics.length === 8 && pics.every((p) => p.loaded) && !!s && s.pageScroll <= 640 && s.listScroll <= s.listClient,
        `${label}: all eight screenshots load and nothing scrolls sideways`, s ? `found ${pics.length}, page ${s.pageScroll}` : "the section is not on the page");
      // Reading order: the accessibility tree gives the heading and then the eight pictures in the approved order,
      // and on screen each picture comes after the one before it, left to right and then down.
      const region = page.getByRole("region", { name: HEADING, exact: true });
      const snap = (await region.count()) === 1 ? await region.ariaSnapshot() : "";
      // A name with a colon in it makes the snapshot wrap the whole line in single quotes, doubling any apostrophe.
      const names = [];
      for (const line of snap.split("\n")) {
        const m = line.match(/^\s*- (')?(heading|img) "((?:[^"\\]|\\.)*)"/);
        if (!m) continue;
        const name = m[3].replace(/\\(.)/g, "$1");
        names.push(m[2] + ": " + (m[1] ? name.replace(/''/g, "'") : name));
      }
      check(JSON.stringify(names) === JSON.stringify(["heading: " + HEADING, ...ALTS.map((a) => "img: " + a)]),
        `${label}: a screen reader hears the heading and then the eight screenshots in the approved order`, JSON.stringify(names.map((n) => n.slice(0, 30))));
      const inOrder = pics.length === 8 && pics.every((p, i) => i === 0 || p.top > pics[i - 1].top + 1 || (Math.abs(p.top - pics[i - 1].top) <= 1 && p.left > pics[i - 1].left));
      check(inOrder, `${label}: on screen the screenshots run left to right and then down, in the same order`, JSON.stringify(pics.map((p) => [p.left, p.top])));
      await context.close();
    }
  }

  // 6d. the last gaps and corrections (W9). The privacy, delete account and terms pages at 320, 375 and 1280 wide, in
  // light and dark: no gap is left in the words on the page, the corrected words show, and axe-core finds no violations.
  {
    const NEW_WORDS = {
      privacy: ["ICO registration number: ZC323699", "Habits above your plan's limit:", "with Privacy complaint in the subject."],
      "delete-account": ["We will never ask you for a code or a password.", "Deleting your account also signs you out on every device."],
      terms: ["we will close it and delete its data.", "Stored habits are not a backup."],
    };
    for (const [name, words] of Object.entries(NEW_WORDS)) {
      for (const scheme of ["light", "dark"]) {
        for (const width of [320, 375, 1280]) {
          const { context, page } = await newPage({ viewport: { width, height: width === 1280 ? 900 : 812 }, colorScheme: scheme }, name);
          await page.goto(BASE + "/" + name, { waitUntil: "networkidle" });
          const label = `W9 ${name} at ${width} ${scheme}`;
          const text = await page.evaluate(() => document.querySelector("main").innerText.replace(/\s+/g, " "));
          const missing = words.filter((w) => !text.includes(w));
          check(missing.length === 0, `${label}: the corrected words show`, JSON.stringify(missing));
          check(!/to be confirmed/i.test(text), `${label}: nothing on the page is still to be confirmed`);
          const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
          await page.addScriptTag({ content: axeSource });
          const v = await page.evaluate(async () => {
            const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
            return r.violations.map((x) => ({ id: x.id, impact: x.impact, nodes: x.nodes.map((n) => n.target.join(" ")).slice(0, 5) }));
          });
          check(missing.length === 0 && v.length === 0 && scrollW <= width, `${label}: axe-core finds no violations and nothing scrolls sideways with the corrected words on the page`,
            missing.length ? "the corrected words are not on the page" : JSON.stringify(v) + " scrollWidth " + scrollW);
          await context.close();
        }
      }
    }
  }

  // 6e. Android launch day (W12). On every page as a visitor sees it, nothing is called coming soon, and the two new
  // answers show.
  {
    const ANSWERS = {
      home: ["Does WeStreak work on Android?", "Yes. WeStreak is out now on iPhone and Android, and an iPhone and an Android phone can pair with each other."],
      support: ["My partner and I use different phones.", "That's fine. WeStreak is out now on iPhone and Android, and the two can pair with each other."],
    };
    for (const p of PAGES) {
      const { context, page } = await newPage({ viewport: { width: 375, height: 812 } }, p.name);
      await page.goto(BASE + p.path, { waitUntil: "networkidle" });
      const text = await page.evaluate(() => document.body.innerText.replace(/\s+/g, " "));
      check(text.length > 200 && !/coming soon/i.test(text), `W12 ${p.name}: nothing a visitor can read says coming soon`, text.slice(Math.max(0, text.search(/coming soon/i) - 40)).slice(0, 100));
      if (ANSWERS[p.name]) {
        const [question, answer] = ANSWERS[p.name];
        const h = page.getByRole("heading", { name: question, level: 3, exact: true });
        const got = (await h.count()) === 1 ? (await h.locator("+ p").innerText()).trim() : "";
        check(got === answer, `W12 ${p.name}: the answer to ${question} reads as approved`, got);
      }
      await context.close();
    }
  }

  // 6f. quick wins for January 2027 (W13): what is free, near the top of the home page; the friend line and its link;
  // the new page about using WeStreak with a friend; and Apple's App Store banner tag on those two pages only.
  {
    const FRIEND = "/habit-tracker-with-a-friend";
    const FREE = "Free to track three habits and pair up. Premium opens your shared grid and streak, and one plan covers you both.";
    const LINE = "Not a couple? Read about using WeStreak with a friend.";
    const LINK = "using WeStreak with a friend";
    const H1 = "A habit tracker to use with a friend";
    const HEADINGS = [[1, H1], [2, "Who it is for"], [2, "How to start"], [2, "How the shared streak works"], [2, "What is free and what is Premium"], [2, "Do we need the same phone?"]];
    const STEPS = ["Pick up to three habits, each with a reminder time if you want one.", "Send your friend an invite link, or read out a six-character code.", "They join from the WeStreak app, and you each tick off your habits every day."];
    // The invite page as it was before W13. Update this only when the invite page is meant to change.
    const INVITE_SHA256 = "3a3b33ec6b7f097cd759760675283fefe5d717432f09a53149a13266a6542b73";

    // Any two pieces of text or pictures in main that cover each other, unless one holds the other.
    const overlaps = (page) => page.evaluate(() => {
      const parts = [...document.querySelectorAll("main h1, main h2, main h3, main p, main li, main img, main .grid-card")]
        .filter((e) => e.matches(".grid-card") || !e.closest("[aria-hidden=true]"))
        .map((e) => ({ e, r: e.getBoundingClientRect() })).filter((x) => x.r.width > 0 && x.r.height > 0);
      const out = [];
      for (let i = 0; i < parts.length; i++) {
        for (let j = i + 1; j < parts.length; j++) {
          const a = parts[i], b = parts[j];
          if (a.e.contains(b.e) || b.e.contains(a.e)) continue;
          const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
          const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
          if (w > 1 && h > 1) out.push([a.e, b.e].map((e) => e.tagName + " " + (e.textContent || e.alt).trim().slice(0, 30)).join(" over "));
        }
      }
      return out;
    });
    const axeRun = async (page) => {
      await page.addScriptTag({ content: axeSource });
      return page.evaluate(async () => {
        const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
        return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 5) }));
      });
    };

    // 200 percent zoom is a 1280 window drawn at scale 2, so 640 CSS pixels wide.
    const VIEWS = [["375 light", 375, 812, 1, "light"], ["375 dark", 375, 812, 1, "dark"], ["1280 light", 1280, 900, 1, "light"], ["1280 dark", 1280, 900, 1, "dark"], ["200 percent zoom", 640, 450, 2, "light"]];
    for (const [at, width, height, deviceScaleFactor, colorScheme] of VIEWS) {
      const view = { viewport: { width, height }, deviceScaleFactor, colorScheme };
      {
        const { context, page } = await newPage(view, "home");
        await page.goto(BASE + "/", { waitUntil: "networkidle" });
        await loadLazyImages(page);
        const label = `W13 home at ${at}`;
        const s = await page.evaluate(() => {
          const norm = (e) => e ? e.innerText.replace(/\s+/g, " ").trim() : "";
          const free = document.querySelector(".hero-cta + p"), line = document.querySelector("ol.steps + p");
          const r = free && free.getBoundingClientRect();
          return { free: norm(free), line: norm(line), inside: !!r && r.left >= 0 && r.right <= innerWidth && r.height > 0, wide: document.documentElement.scrollWidth };
        });
        check(s.free === FREE && s.inside, `${label}: the free and Premium line shows straight after the badges`, JSON.stringify(s));
        check(s.line === LINE, `${label}: the friend line shows straight after the three steps`, s.line);
        const over = await overlaps(page);
        check(s.free === FREE && s.line === LINE && over.length === 0 && s.wide <= width, `${label}: with the new lines on the page nothing overlaps or scrolls sideways`, s.free ? JSON.stringify({ over, wide: s.wide }) : "the new lines are not on the page");
        const v = await axeRun(page);
        check(s.free === FREE && s.line === LINE && v.length === 0, `${label}: axe-core finds no violations with the new lines on the page`, s.free ? JSON.stringify(v) : "the new lines are not on the page");
        await context.close();
      }
      {
        const { context, page } = await newPage(view, "habit-tracker-with-a-friend");
        const resp = await page.goto(BASE + FRIEND, { waitUntil: "networkidle" });
        const there = resp.status() === 200;
        const label = `W13 friend page at ${at}`;
        const snap = await page.locator("main").ariaSnapshot();
        const heard = [...snap.matchAll(/heading "(.*)" \[level=(\d)\]/g)].map((m) => [Number(m[2]), m[1]]);
        check(there && JSON.stringify(heard) === JSON.stringify(HEADINGS), `${label}: a screen reader meets the main heading and then the five section headings in order`, JSON.stringify(heard));
        const steps = await page.locator("section[aria-labelledby=start-heading] ol > li").allInnerTexts();
        check(JSON.stringify(steps) === JSON.stringify(STEPS), `${label}: How to start shows a numbered list of three`, JSON.stringify(steps));
        const over = await overlaps(page);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth);
        check(there && over.length === 0 && wide <= width, `${label}: nothing overlaps or scrolls sideways`, there ? JSON.stringify({ over, wide }) : "the page is not there");
        const v = await axeRun(page);
        check(there && v.length === 0, `${label}: axe-core finds no violations`, there ? JSON.stringify(v) : "the page is not there");
        if (width === 640 && there) {
          await checkHeroBadges(page, 640, label, "main", "main content");
          await page.screenshot({ path: join(OUT, "habit-tracker-with-a-friend-1280-zoom200-light.png"), fullPage: true });
          log("SHOT  habit-tracker-with-a-friend-1280-zoom200-light.png");
          log("TREE  habit-tracker-with-a-friend, all of the main content\n" + snap.split("\n").map((l) => "      " + l).join("\n"));
        }
        await context.close();
      }
    }

    // The friend link works from the keyboard, and then Tab goes through the new page.
    {
      const { context, page } = await newPage({ viewport: { width: 1280, height: 900 } }, "home");
      await page.goto(BASE + "/", { waitUntil: "networkidle" });
      const link = page.getByRole("link", { name: LINK, exact: true });
      let landed = "found " + (await link.count()) + " links";
      if ((await link.count()) === 1) {
        await link.focus();
        await Promise.all([page.waitForURL("**" + FRIEND), page.keyboard.press("Enter")]);
        landed = new URL(page.url()).pathname + " " + (await page.locator("h1:visible").innerText());
      }
      check(landed === FRIEND + " " + H1, "W13: pressing Return on the friend link on the home page opens the new page", landed);
      await page.goto(BASE + FRIEND, { waitUntil: "networkidle" });
      const WANT = ["Skip to main content", "WeStreak", "Home", "Support", "Download on the App Store", "Get it on Google Play", "Privacy policy", "Terms of use", "Support", "Delete account", "Leeam Applications", "info@leeamapplications.com"];
      const order = [];
      for (let i = 0; i < 20; i++) {
        await page.keyboard.press("Tab");
        // The page scrolls smoothly to a link further down, so give it a moment to arrive. A link that never does fails below.
        await page.waitForFunction(() => {
          const e = document.activeElement;
          if (!e || e === document.body) return true;
          const r = e.getBoundingClientRect();
          return r.top >= 0 && r.bottom <= innerHeight;
        }, null, { timeout: 3000 }).catch(() => {});
        const d = await page.evaluate(() => {
          const e = document.activeElement;
          if (!e || e === document.body) return null;
          const img = e.querySelector("img[alt]:not([alt=''])"), cs = getComputedStyle(e), r = e.getBoundingClientRect();
          return { name: (e.textContent.trim() || (img ? img.alt : "")).replace(/\s+/g, " "), ring: cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 2,
            seen: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth, w: Math.round(r.width), h: Math.round(r.height) };
        });
        if (!d) break;
        order.push(d);
      }
      log("TAB   friend page keyboard order:");
      order.forEach((o, i) => log(`      ${i + 1}. ${o.name} focusRing=${o.ring} onScreen=${o.seen} size=${o.w}x${o.h}`));
      check(JSON.stringify(order.map((o) => o.name)) === JSON.stringify(WANT), "W13 friend page: Tab meets the skip link first, then the menu, the two badges and the footer, in that order", JSON.stringify(order.map((o) => o.name)));
      const right = order.length === WANT.length;
      check(right && order.every((o) => o.ring && o.seen), "W13 friend page: focus is always visible, with a ring, on the screen", JSON.stringify(order.filter((o) => !o.ring || !o.seen)));
      check(right && order.slice(1).every((o) => o.w >= 48 && o.h >= 48), "W13 friend page: every link in the Tab order is at least 48 by 48", JSON.stringify(order.filter((o) => o.w < 48 || o.h < 48)));
      await context.close();
    }

    // The banner tag, the store links and the invite page, as the server sends them.
    {
      const { context, page } = await newPage({ viewport: { width: 375, height: 812 } }, "banner");
      const tags = {}, stores = {};
      for (const p of PAGES) {
        await page.goto(BASE + p.path);
        const d = await page.evaluate(() => ({ tags: [...document.querySelectorAll("meta[name=apple-itunes-app]")].map((m) => (m.closest("head") ? "" : "not in head ") + m.content),
          stores: [...document.querySelectorAll("a[href]")].map((a) => a.href).filter((h) => /(apps|itunes)\.apple\.com|play\.google\.com/.test(h)) }));
        if (d.tags.length) tags[p.name] = d.tags;
        if (p.name === "home" || p.path === FRIEND) stores[p.name] = d.stores;
      }
      check(JSON.stringify(tags) === JSON.stringify({ home: ["app-id=6823546023"], "habit-tracker-with-a-friend": ["app-id=6823546023"] }), "W13: the App Store banner tag is on the home page and the friend page and on no other, the invite page included", JSON.stringify(tags));
      const both = HERO_BADGES.map(([, href]) => href);
      check(JSON.stringify(stores) === JSON.stringify({ home: both, "habit-tracker-with-a-friend": both }), "W13: on those two pages the store links go only to id6823546023 and com.westreak.app", JSON.stringify(stores));
      const body = await (await page.request.get(BASE + "/invite/Ab3dEf6hIj9kLm2n")).body();
      const sha = createHash("sha256").update(body).digest("hex");
      check(sha === INVITE_SHA256, "W13: the invite page is byte for byte what it was before W13", sha);
      await context.close();
    }
    const left = externalRequests.filter((r) => r.page === "home" || r.page === "habit-tracker-with-a-friend" || r.page === "banner");
    check(left.length === 0, "W13: no request leaves the site's own address from the home page or the friend page", JSON.stringify(left));
  }

  // 7. no external requests from any page. The home page's waiting list, the one exception, went in W11.
  check(externalRequests.length === 0, "no request left the local server from any page (no fonts, trackers or CDNs)", [...new Set(externalRequests.map((r) => r.page + ": " + r.url))].join(", "));
} finally {
  await browser.close();
  server.kill();
}

log("");
log(`RESULT: ${failures === 0 ? "PASS" : "FAIL"} (${failures} failed)`);
await writeFile(join(OUT, "browser-checks.txt"), lines.join("\n") + "\n");
process.exit(failures === 0 ? 0 : 1);
