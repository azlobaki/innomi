// Browser regression test. Serves out/ (run `npm run build` first), drives
// headless Chromium over the DevTools protocol and fails on:
// - any request leaving the local server, any page error (CSP violations too);
// - anything written to localStorage before a template is saved, or any pasted
//   text found in it afterwards;
// - a big paste (with a long unbroken token) that scrolls the page sideways,
//   stretches it past the window, or misaligns the highlight backdrop;
// - Apply, Live preview or "Add rule" leaving the window, with a long rule list
//   or a long text, at desktop and phone width;
// - the keyboard flow (Enter adds a rule, Ctrl+Enter applies) breaking;
// - restoring markers, filling a numbered marker, or flagging a shared one
//   breaking;
// - the document mode failing to open, clean, anonymize and download a Word
//   file, or keeping its text anywhere but in memory;
// - the legal notice losing its key statements;
// - the interface not following the browser's language (English pinned, French
//   checked on a first visit and with the saved setting), or the language
//   switch storing anything but the language.
// - a lost text or rule not coming back with "Undo", a stale result still being
//   offered for copy, suggestions, the example or template files breaking;
// - documents not opening without a network once the page is loaded, or a
//   failed load of the document code not being told and retried.
// The checks are split in independent parts, run side by side, each with a
// browser of its own: `node scripts/smoke.mjs desktop` runs only that one.
// Screenshots land in .smoke/. Set CHROME to override the browser binary.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { makeDocx } from "./fixtures.mjs";

const PARTS = ["desktop", "document", "journeys", "phone", "french"];
const part = process.argv[2];

if (!part) {
  const failed = await Promise.all(
    PARTS.map(
      (name) =>
        new Promise((done) => {
          const child = spawn(process.execPath, [import.meta.filename, name], { stdio: ["ignore", "pipe", "pipe"] });
          let log = "";
          for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (log += chunk));
          child.on("exit", (code) => {
            console.log(`${code === 0 ? "ok    " : "FAILED"} ${name}${code === 0 ? "" : `\n${log.trimEnd()}`}`);
            done(code === 0 ? 0 : 1);
          });
        }),
    ),
  );
  const count = failed.reduce((sum, one) => sum + one, 0);
  console.log(count === 0 ? "Smoke test passed. Screenshots in .smoke/" : `${count} part(s) failed`);
  process.exit(count === 0 ? 0 : 1);
}
if (!PARTS.includes(part)) {
  console.error(`Unknown part "${part}": ${PARTS.join(", ")}`);
  process.exit(2);
}

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "out");
const SHOTS = join(ROOT, ".smoke");
const STORAGE_KEY = "innomi.templates.v1";
const RULES = 80;
// Never matched by any rule: if it ever reaches storage, the text leaked.
const SENTINEL = "SENTINEL-NOT-A-RULE-7f3a";
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".json": "application/json",
  ".ico": "image/x-icon",
  ".png": "image/png",
};

/** Files the server pretends not to have, to see what the page makes of it. */
let missing = null;

/** The headers the host sends, its Content Security Policy included: the worker only obeys that one. */
const HEADERS = Object.fromEntries(
  JSON.parse(readFileSync(join(ROOT, "vercel.json"), "utf8")).headers[0].headers.map(({ key, value }) => [key, value]),
);

function serve() {
  const server = createServer((req, res) => {
    let path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    if (path.endsWith("/")) path += "index.html";
    let file = join(OUT, path);
    if (missing?.test(path)) return res.writeHead(404).end();
    if (!file.startsWith(OUT)) return res.writeHead(403).end();
    // Next exports /page as page.html, sometimes next to a page/ directory of its own.
    const isFile = (f) => existsSync(f) && statSync(f).isFile();
    if (!isFile(file) && isFile(`${file}.html`)) file += ".html";
    if (!isFile(file)) return res.writeHead(404).end();
    res.writeHead(200, { ...HEADERS, "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server)));
}

async function launch() {
  const profile = mkdtempSync(join(tmpdir(), "innomi-smoke-"));
  const proc = spawn(
    process.env.CHROME ?? "chromium",
    [
      "--headless=new", "--lang=en-US", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
      // Ubuntu 24.04 CI runners forbid the unprivileged user namespaces Chrome's
      // sandbox needs; the pages loaded here are our own build.
      ...(process.env.CI ? ["--no-sandbox"] : []),
      `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const wsUrl = await new Promise((ok, fail) => {
    let log = "";
    proc.stderr.on("data", (chunk) => {
      log += chunk;
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(log);
      if (match) ok(match[1]);
    });
    proc.on("exit", (code) => fail(new Error(`Chromium exited (${code}):\n${log}`)));
  });
  return { proc, profile, wsUrl };
}

function connect(url) {
  const ws = new WebSocket(url);
  const pending = new Map();
  const listeners = new Set();
  let seq = 0;
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { ok, fail } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) fail(new Error(msg.error.message));
      else ok(msg.result);
    } else {
      for (const listener of listeners) listener(msg);
    }
  };
  return {
    opened: new Promise((ok, fail) => {
      ws.onopen = ok;
      ws.onerror = fail;
    }),
    send(method, params = {}, sessionId) {
      return new Promise((ok, fail) => {
        const id = ++seq;
        pending.set(id, { ok, fail });
        ws.send(JSON.stringify({ id, method, params, sessionId }));
      });
    },
    once(method, sessionId) {
      return new Promise((ok) => {
        const listener = (msg) => {
          if (msg.method === method && msg.sessionId === sessionId) {
            listeners.delete(listener);
            ok(msg.params);
          }
        };
        listeners.add(listener);
      });
    },
    on(listener) {
      listeners.add(listener);
    },
    close() {
      ws.close();
    },
  };
}

/**
 * About 200 kB: thousands of lines, one token no space can break, and few
 * enough matches that highlighting stays on (see MAX_PIECES).
 */
function bigText() {
  const named = `Alice Martin (alice.martin@example.com) called ACME about ticket 4471. ${SENTINEL}\n`;
  const plain = "The customer called the Lyon office about a delayed delivery; see notes below.\n";
  const block = named + plain.repeat(9);
  const unbroken = "x".repeat(5000);
  return `${block.repeat(120)}${unbroken}\n${block.repeat(80)}`;
}

// Runs in the page. React ignores a plain `.value =`, so go through the native
// setter and fire the event React listens to.
const PAGE_HELPERS = `
  window.__set = (el, value) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  window.__inView = (selector) => {
    const el = document.querySelector(selector);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
  };
  window.__overflow = () => ({
    x: document.documentElement.scrollWidth - innerWidth,
    y: document.documentElement.scrollHeight - innerHeight,
  });
  true;
`;

const server = await serve();
const base = `http://127.0.0.1:${server.address().port}/`;
const { proc, profile, wsUrl } = await launch();
const cdp = connect(wsUrl);
const failures = [];
/** Set while a check breaks something on purpose. */
let expectingErrors = false;
const external = [];
const errors = [];
const check = (ok, message) => {
  if (!ok) failures.push(message);
};

try {
  await cdp.opened;
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method, params) => cdp.send(method, params, sessionId);
  for (const domain of ["Page", "Network", "Runtime", "Log"]) await page(`${domain}.enable`);
  // Documents are read by a worker: it is watched like the page itself.
  const watched = new Set([sessionId]);
  cdp.on((msg) => {
    if (msg.method !== "Target.attachedToTarget" || msg.sessionId !== sessionId) return;
    const worker = msg.params.sessionId;
    watched.add(worker);
    for (const method of ["Network.enable", "Runtime.enable", "Log.enable", "Runtime.runIfWaitingForDebugger"]) {
      cdp.send(method, {}, worker).catch(() => {});
    }
  });
  // A page that does not have the window's focus reports no selection.
  await page("Emulation.setFocusEmulationEnabled", { enabled: true });
  await page("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  cdp.on((msg) => {
    if (msg.method !== "Network.requestWillBeSent" || !watched.has(msg.sessionId)) return;
    const url = msg.params.request.url;
    // Only network schemes count: browser-internal ones (data:, blob:) never leave the machine.
    if (/^(https?|wss?):/.test(url) && !url.startsWith(base)) external.push(url);
  });
  // CSP violations, React errors and uncaught exceptions all land here.
  cdp.on((msg) => {
    if (!watched.has(msg.sessionId) || expectingErrors) return;
    if (msg.method === "Runtime.exceptionThrown") {
      const details = msg.params.exceptionDetails;
      errors.push(details.exception?.description ?? details.text);
    } else if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") {
      errors.push(msg.params.entry.text);
    } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
      errors.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
    }
  });

  // The app follows the browser's language, and this machine is French: pin
  // English for every pass except the French ones, which switch it on purpose.
  const { userAgent } = await cdp.send("Browser.getVersion");
  const pinLanguage = async (locale, acceptLanguage) => {
    await page("Emulation.setLocaleOverride", { locale });
    await page("Emulation.setUserAgentOverride", { userAgent, acceptLanguage });
  };
  await pinLanguage("en-US", "en-US,en");

  const evaluate = async (expression) => {
    const result = await page("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return result.result.value;
  };
  const wait = (ms) => evaluate(`new Promise((ok) => setTimeout(ok, ${ms}))`);
  const load = async (url) => {
    const loaded = cdp.once("Page.loadEventFired", sessionId);
    await page("Page.navigate", { url });
    await loaded;
    // Let React hydrate and the stored templates be read.
    await wait(400);
    await evaluate(PAGE_HELPERS);
  };
  const viewport = (width, height) =>
    // Not emulated as "mobile": Chromium would then widen the layout viewport
    // to fit the content, hiding the very overflow this test looks for.
    page("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  const screenshot = async (name) => {
    const { data } = await page("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(SHOTS, name), Buffer.from(data, "base64"));
  };
  const key = (keyName, modifiers = 0) =>
    page("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: keyName,
      code: keyName,
      windowsVirtualKeyCode: keyName === "Enter" ? 13 : 0,
      modifiers,
    }).then(() => page("Input.dispatchKeyEvent", { type: "keyUp", key: keyName, code: keyName, modifiers }));
  const ruleCount = () => evaluate(`document.querySelectorAll('[data-field="find"]').length`);

  /** Fills the first rule, adds rules up to RULES, pastes the big text and applies. */
  const fillUp = async (label) => {
    await evaluate(`(() => {
      __set(document.querySelector('[data-field="find"]'), "Alice");
      __set(document.querySelector('[data-field="replace"]'), "PERSON_1");
      return true;
    })()`);
    while ((await ruleCount()) < RULES) await evaluate(`document.getElementById("add-rule").click(), true`);
    await wait(100);
    const focusedIsLast = await evaluate(`(() => {
      const finds = document.querySelectorAll('[data-field="find"]');
      return document.activeElement === finds[finds.length - 1];
    })()`);
    check(focusedIsLast, `${label}: "Add rule" does not focus the new rule`);
    check(await evaluate(`__inView("#add-rule")`), `${label}: "Add rule" is off screen with ${RULES} rules`);
    const lastVisible = await evaluate(`(() => {
      const finds = document.querySelectorAll('[data-field="find"]');
      const list = finds[0].closest("ul").getBoundingClientRect();
      const last = finds[finds.length - 1].getBoundingClientRect();
      return last.top >= list.top && last.bottom <= list.bottom;
    })()`);
    check(lastVisible, `${label}: the rule just added is scrolled out of its list`);

    await evaluate(`__set(document.getElementById("input"), ${JSON.stringify(bigText())}), true`);
    await evaluate(`document.getElementById("apply").click(), true`);
    await wait(300);
    const output = await evaluate(`document.querySelector('[data-testid="output"]').innerText`);
    check(output.includes("PERSON_1") && !output.includes("Alice"), `${label}: Apply did not replace "Alice"`);
  };

  const checkLayout = async (label, { fitsWindow }) => {
    const overflow = await evaluate("__overflow()");
    check(overflow.x <= 0, `${label}: ${overflow.x} px of horizontal scrolling`);
    if (fitsWindow) check(overflow.y <= 0, `${label}: the page is ${overflow.y} px taller than the window`);
    const marks = await evaluate(`document.querySelectorAll('[data-testid="backdrop"] mark').length`);
    check(marks > 0, `${label}: no highlight under the original text`);
    // The textarea and its highlight layer must wrap the same way, or the marks drift off their words.
    const drift = await evaluate(`(() => {
      const textarea = document.getElementById("input");
      const backdrop = document.querySelector('[data-testid="backdrop"]');
      return Math.abs(textarea.scrollHeight - backdrop.scrollHeight);
    })()`);
    check(drift <= 2, `${label}: highlight layer is ${drift} px out of step with the text`);
    for (const id of ["apply", "live"]) {
      check(await evaluate(`__inView("#${id}")`), `${label}: #${id} is off screen`);
    }
  };

  mkdirSync(SHOTS, { recursive: true });

  const until = async (expression, message, tries = 80) => {
    for (let i = 0; i < tries; i++) {
      if (await evaluate(expression)) return true;
      await wait(50);
    }
    check(false, message);
    return false;
  };
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click(), true`);
  const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ""`);
  const type = (selector, value, index = 0) =>
    evaluate(`__set(document.querySelectorAll(${JSON.stringify(selector)})[${index}], ${JSON.stringify(value)}), true`);
  const values = (field) => evaluate(`[...document.querySelectorAll('[data-field="${field}"]')].map((i) => i.value)`);
  const setFiles = async (selector, files) => {
    const { root } = await page("DOM.getDocument", { depth: 0 });
    const { nodeId } = await page("DOM.querySelector", { nodeId: root.nodeId, selector });
    await page("DOM.setFileInputFiles", { nodeId, files });
  };

  if (part === "desktop") {
  // Desktop.
  await viewport(1440, 900);
  await load(base);
  await wait(1100);
  check((await evaluate("localStorage.length")) === 0, "a first visit wrote to localStorage");
  await screenshot("desktop-empty.png");
  await fillUp("1440 px");
  await checkLayout("1440 px", { fitsWindow: true });
  // Scrolled to the very end of the text, the controls must not have moved.
  await evaluate(`(() => { const t = document.getElementById("input"); t.scrollTop = t.scrollHeight; return true; })()`);
  await wait(100);
  await checkLayout("1440 px, scrolled to the end", { fitsWindow: true });
  await screenshot("desktop-full.png");

  // Keyboard: Enter in the last replacement adds a rule, Ctrl+Enter applies.
  await evaluate(`(() => { const r = document.querySelectorAll('[data-field="replace"]'); r[r.length - 1].focus(); return true; })()`);
  await key("Enter");
  await wait(100);
  check((await ruleCount()) === RULES + 1, "Enter in the last replacement did not add a rule");
  await evaluate(`__set(document.querySelector('[data-field="replace"]'), "PERSON_2"), true`);
  await key("Enter", 2);
  await wait(300);
  const rekeyed = await evaluate(`document.querySelector('[data-testid="output"]').innerText.includes("PERSON_2")`);
  check(rekeyed, "Ctrl+Enter did not apply");

  check((await evaluate("localStorage.length")) === 0, "typing text and rules wrote to localStorage");
  await evaluate(`(() => {
    __set(document.querySelector('[aria-label="Template name"]'), "Smoke");
    return true;
  })()`);
  await evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent === "Save").click(), true`);
  await wait(200);
  const keys = await evaluate("Object.keys(localStorage)");
  check(JSON.stringify(keys) === JSON.stringify([STORAGE_KEY]), `saving a template wrote ${JSON.stringify(keys)}`);
  const stored = await evaluate(`localStorage.getItem(${JSON.stringify(STORAGE_KEY)}) ?? ""`);
  check(stored.includes("PERSON_2"), "the saved template does not hold its rules");
  check(!stored.includes(SENTINEL), "the pasted text reached localStorage");

  // The FR | EN switch stores the language, and only the language.
  await evaluate(`document.getElementById("locale-fr").click(), true`);
  await wait(200);
  const switchedKeys = await evaluate("Object.keys(localStorage).sort()");
  check(
    JSON.stringify(switchedKeys) === JSON.stringify(["innomi.settings.v1", STORAGE_KEY]),
    `using the language switch left ${JSON.stringify(switchedKeys)}`,
  );
  const settings = await evaluate(`localStorage.getItem("innomi.settings.v1")`);
  check(settings === '{"locale":"fr"}', `the language setting is ${settings}`);
  const afterSwitch = (settings ?? "") + (await evaluate(`localStorage.getItem(${JSON.stringify(STORAGE_KEY)}) ?? ""`));
  check(!afterSwitch.includes(SENTINEL), "the pasted text reached localStorage after the language switch");
  await evaluate(`document.getElementById("locale-en").click(), true`);
  await wait(200);

  // Dark scheme: same layout, its own colours.
  await page("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await wait(100);
  const dark = await evaluate(`getComputedStyle(document.body).backgroundColor`);
  check(dark === "rgb(17, 17, 16)", `dark scheme not applied (body is ${dark})`);
  await screenshot("desktop-dark.png");
  await page("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });

  // Restore: the markers of an AI's reply go back to the original values.
  await evaluate(`document.getElementById("direction-restore").click(), true`);
  await wait(150);
  const restoreLabel = await evaluate(`document.getElementById("original-label").textContent`);
  check(restoreLabel === "Text with markers", `restore mode: the input panel reads "${restoreLabel}"`);
  await evaluate(`__set(document.getElementById("input"), "Dear PERSON_2, PERSON_20 is not a marker."), true`);
  await evaluate(`document.getElementById("apply").click(), true`);
  await wait(200);
  const restored = await evaluate(`document.querySelector('[data-testid="output"]').innerText`);
  check(restored === "Dear Alice, PERSON_20 is not a marker.", `restore produced "${restored}"`);
  await evaluate(`document.getElementById("direction-anonymize").click(), true`);
  await wait(150);
  const backToAnon = await evaluate(`document.querySelector('[data-testid="output"]').innerText`);
  check(backToAnon.includes("PERSON_2") && !backToAnon.includes("Dear"), "switching back to anonymize lost its text");

  // "#" fills the next numbered marker; two rules sharing one get flagged.
  await evaluate(`(() => {
    const finds = document.querySelectorAll('[data-field="find"]');
    __set(finds[1], "Bob");
    return true;
  })()`);
  await wait(50);
  await evaluate(`document.querySelectorAll("[data-marker]")[1].click(), true`);
  await wait(100);
  const marker = await evaluate(`document.querySelectorAll('[data-field="replace"]')[1].value`);
  check(marker === "[ANON_1]", `"#" filled "${marker}" instead of [ANON_1]`);
  await evaluate(`__set(document.querySelectorAll('[data-field="replace"]')[1], "PERSON_2"), true`);
  await wait(100);
  const flagged = await evaluate(`document.querySelectorAll("[data-issues]").length`);
  check(flagged === 2, `a shared marker flagged ${flagged} rule(s) instead of 2`);
  await evaluate(`(() => {
    __set(document.querySelectorAll('[data-field="find"]')[1], "");
    __set(document.querySelectorAll('[data-field="replace"]')[1], "");
    return true;
  })()`);

  }

  if (part === "document") {
  await viewport(1440, 900);
  await load(base);
  await type('[data-field="find"]', "Alice");
  await type('[data-field="replace"]', "PERSON_2");
  // Document mode: a Word file is opened, cleaned, anonymized and downloaded.
  const fixtures = mkdtempSync(join(tmpdir(), "innomi-files-"));
  const downloads = mkdtempSync(join(tmpdir(), "innomi-downloads-"));
  try {
    const docxPath = join(fixtures, "Contrat Alice.docx");
    writeFileSync(docxPath, makeDocx());
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
    await evaluate(`document.getElementById("view-document").click(), true`);
    await wait(150);
    check(await evaluate(`__inView("#doc-apply")`), "document mode: Apply is off screen");
    await setFiles("#doc-input", [docxPath]);
    await until(`!!document.querySelector('[data-testid="doc-findings"]')`, "document mode: the file did not open");
    const findings = await evaluate(`document.querySelector('[data-testid="doc-findings"]')?.innerText ?? ""`);
    for (const want of ["1 picture", "1 comment", "2 tracked changes", "1 run of hidden text", "Jean Dupont"]) {
      check(findings.includes(want), `document mode: the report misses "${want}"`);
    }
    await evaluate(`document.querySelector('[data-option="removeImages"]').click(), true`);
    await evaluate(`document.getElementById("doc-apply").click(), true`);
    await until(`!!document.querySelector('[data-testid="doc-preview"]')`, "document mode: Apply gave no result");
    const preview = await evaluate(`document.querySelector('[data-testid="doc-preview"]')?.innerText ?? ""`);
    check(preview.includes("PERSON_2 Martin") && !/alice/i.test(preview), `document preview: ${preview.slice(0, 120)}`);
    const outName = await evaluate(`document.querySelector('[data-testid="doc-output-name"]').textContent`);
    check(outName === "Contrat PERSON_2.innomi.docx", `document output named "${outName}"`);
    await screenshot("desktop-document.png");
    await evaluate(`document.getElementById("doc-download").click(), true`);
    const saved = join(downloads, outName);
    for (let i = 0; i < 50 && !existsSync(saved); i++) await wait(100);
    if (!existsSync(saved)) {
      check(false, "document mode: the download never arrived");
    } else {
      const files = unzipSync(readFileSync(saved));
      const all = Object.entries(files)
        .filter(([name]) => /\.(xml|rels)$/.test(name))
        .map(([, data]) => strFromU8(data))
        .join("\n");
      check(!/alice/i.test(all), "downloaded document still holds the name");
      check(!all.includes("Jean Dupont"), "downloaded document still holds its author");
      check(!all.includes("42 000"), "downloaded document still holds a tracked deletion");
      check(!all.includes("invisible"), "downloaded document still holds hidden text");
      check(!files["word/media/image1.png"], "downloaded document still holds its picture");
    }
    // An option changed: the file no longer matches it, and must not be taken for it.
    await click('[data-option="removeComments"]');
    await wait(100);
    check(await evaluate(`document.getElementById("doc-download").disabled`), "a stale document can still be downloaded");
    await click("#doc-apply");
    await until(`!document.getElementById("doc-download").disabled`, "applying again does not give the file back");

    const storedNow = await evaluate(`JSON.stringify(localStorage)`);
    check(!storedNow.includes("Salaire") && !storedNow.includes("Martin"), "the document's text reached localStorage");
    await viewport(390, 844);
    await wait(150);
    check((await evaluate("__overflow()")).x <= 0, "390 px, document mode: horizontal scrolling");
    check(await evaluate(`__inView("#doc-apply")`), "390 px, document mode: Apply is off screen");
    await screenshot("phone-document.png");
    await viewport(1440, 900);
    await evaluate(`document.getElementById("view-text").click(), true`);
    await wait(150);
  } finally {
    rmSync(fixtures, { recursive: true, force: true });
    rmSync(downloads, { recursive: true, force: true });
  }

  // Once the page is loaded, documents need no network, and the last file asked for wins.
  const offline = mkdtempSync(join(tmpdir(), "innomi-files-"));
  try {
    const [first, second] = ["premier.docx", "second.docx"].map((name) => join(offline, name));
    for (const file of [first, second]) writeFileSync(file, makeDocx());
    await evaluate("localStorage.clear()");
    await load(base);
    await wait(1500);
    const cut = (off) =>
      page("Network.emulateNetworkConditions", { offline: off, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await cut(true);
    await click("#view-document");
    await wait(100);
    await setFiles("#doc-input", [first]);
    await setFiles("#doc-input", [second]);
    await until(`!!document.querySelector('[data-testid="doc-name"]')`, "documents do not open without a network");
    await wait(300);
    check((await text('[data-testid="doc-name"]')) === "second.docx", "the last file opened is not the one shown");
    await cut(false);

    // The document code cannot be loaded: say so, then try again.
    expectingErrors = true;
    missing = /worker/;
    await page("Network.setCacheDisabled", { cacheDisabled: true });
    await load(base);
    await click("#view-document");
    await wait(100);
    await setFiles("#doc-input", [first]);
    await until(`/could not be loaded/.test(document.querySelector('[data-testid="doc-status"]').innerText)`, "a failed load is not told");
    missing = null;
    await setFiles("#doc-input", [first]);
    await until(`!!document.querySelector('[data-testid="doc-name"]')`, "a failed load cannot be tried again");
    expectingErrors = false;
  } finally {
    rmSync(offline, { recursive: true, force: true });
  }
  }

  if (part === "journeys") {
  await viewport(1440, 900);
  await load(base);
  // The example shows the whole idea, suggestions included.
  await click("#example");
  await wait(200);
  const shown = await text('[data-testid="output"]');
  check(shown.includes("[ANON_1] ([EMAIL_1]"), `the example gives "${shown.slice(0, 80)}"`);
  const missed = await text('[data-testid="suggestions"]');
  check(missed.includes("+44 20 7946 0958") && missed.includes("Ashworth"), `suggestions: "${missed}"`);
  await screenshot("desktop-example.png");
  await evaluate(`[...document.querySelectorAll('[data-testid="suggestions"] button')].find((b) => b.textContent === "Add all").click(), true`);
  await wait(100);
  check((await values("replace")).includes("[TEL_1]"), "adding the suggestions did not number the phone");
  check(await evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent === "Copy").disabled`), "a stale result can still be copied");
  await click("#apply");
  await wait(150);
  const covered = await text('[data-testid="output"]');
  check(!/Ashworth|7946/.test(covered), "the suggested rules did not apply");
  check((await text('[data-testid="suggestions"]')) === "", "suggestions stay once covered");

  // Select, then hide.
  await evaluate(`(() => {
    const t = document.getElementById("input");
    t.focus();
    const at = t.value.indexOf("3 March");
    t.setSelectionRange(at, at + 7);
    return true;
  })()`);
  await wait(100);
  await click("#make-rule");
  await wait(100);
  check((await values("find")).includes("3 March"), "the selection did not become a rule");
  await click("#undo");
  await wait(100);
  check(!(await values("find")).includes("3 March"), "undo left the rule made from the selection");

  // What is lost by mistake comes back.
  const rulesBefore = JSON.stringify(await values("find"));
  await click("[data-remove]");
  await wait(100);
  check(
    await evaluate(`document.activeElement?.dataset.field === "find"`),
    "deleting a rule loses the keyboard focus",
  );
  await click("#undo");
  await wait(100);
  check(JSON.stringify(await values("find")) === rulesBefore, "undo did not bring the deleted rule back");
  await evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent === "Clear all").click(), true`);
  await wait(100);
  check((await values("find")).join("") === "", "Clear all left rules");
  await click("#undo");
  await wait(100);
  check(JSON.stringify(await values("find")) === rulesBefore, "undo did not bring the rules back");
  const typed = await evaluate(`document.getElementById("input").value`);
  await evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent === "Clear").click(), true`);
  await wait(100);
  check((await evaluate(`document.getElementById("input").value`)) === "", "Clear left the text");
  await click("#undo");
  await wait(100);
  check((await evaluate(`document.getElementById("input").value`)) === typed, "undo did not bring the text back");

  // An AI's reply: markers it rewrote are understood, those it invented are pointed at.
  await click("#direction-restore");
  await wait(100);
  await type("#input", "Dear **\\[ANON\\_1\\]**, see [anon_1] and [ANON_9].");
  await click("#apply");
  await wait(150);
  const reply = await text('[data-testid="output"]');
  check(reply === "Dear **Megan Ashworth**, see Megan Ashworth and [ANON_9].", `a rewritten marker gave "${reply}"`);
  check((await text('[data-testid="unknown-markers"]')).includes("[ANON_9]"), "an unknown marker is not pointed at");
  await click("#direction-anonymize");
  await wait(100);

  // Templates go to a file and back, next to the ones already there.
  const folder = mkdtempSync(join(tmpdir(), "innomi-downloads-"));
  try {
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: folder });
    await type('[aria-label="Template name"]', "Journey");
    await evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent === "Save").click(), true`);
    await wait(100);
    await evaluate("window.confirm = () => true");
    await click("#export-templates");
    const exported = join(folder, "innomi-templates.json");
    for (let i = 0; i < 50 && !existsSync(exported); i++) await wait(100);
    check(existsSync(exported), "the templates were not exported");
    if (existsSync(exported)) {
      await setFiles("#import-input", [exported]);
      await until(`document.querySelector("#templates select").options.length === 3`, "the templates were not imported");
      const names = await evaluate(`[...document.querySelector("#templates select").options].map((o) => o.textContent)`);
      check(names.some((name) => name.startsWith("Journey (2)")), `imported templates: ${JSON.stringify(names)}`);
      await click("#undo");
      await until(`document.querySelector("#templates select").options.length === 2`, "undo did not take the import back");
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  const keptKeys = await evaluate("Object.keys(localStorage)");
  check(JSON.stringify(keptKeys) === JSON.stringify([STORAGE_KEY]), `the journeys wrote ${JSON.stringify(keptKeys)}`);
  check(!(await evaluate(`localStorage.getItem(${JSON.stringify(STORAGE_KEY)})`)).includes("disputes"), "the text reached localStorage");

  // Live preview keeps up with the typing, highlights included.
  await click("#live");
  await type("#input", "Megan Ashworth, again");
  await wait(150);
  check((await text('[data-testid="output"]')) === "[ANON_1], again", "live preview does not follow the text");
  check((await evaluate(`document.querySelectorAll('[data-testid="backdrop"] mark').length`)) === 1, "live preview loses its highlight");
  }

  if (part === "phone") {
  await viewport(1440, 900);
  // Legal notice.
  // French first (saved setting), then English from cleared storage: the
  // English-pinned browser alone decides.
  await load(base);
  const enTitle = await evaluate("document.title");
  check(enTitle === "Innomi — text anonymizer", `English load: document.title is "${enTitle}"`);
  await evaluate(`localStorage.setItem("innomi.settings.v1", '{"locale":"fr"}')`);
  await load(`${base}mentions-legales`);
  const legalFrTitle = await evaluate("document.title");
  check(
    legalFrTitle === "Mentions légales et confidentialité — Innomi",
    `legal notice (fr): document.title is "${legalFrTitle}"`,
  );
  const legalFr = await evaluate("document.body.innerText");
  for (const want of [
    "Vercel Inc.",
    "contact.azlobaki@pm.me",
    "Relisez toujours le résultat",
    "ne remplace rien sans votre accord",
    STORAGE_KEY,
    "https://github.com/azlobaki/innomi",
  ]) {
    check(legalFr.includes(want), `legal notice (fr) misses "${want}"`);
  }
  await evaluate("localStorage.clear()");
  await load(`${base}mentions-legales`);
  const legalEnTitle = await evaluate("document.title");
  check(
    legalEnTitle === "Legal notice and privacy — Innomi",
    `legal notice (en): document.title is "${legalEnTitle}"`,
  );
  const legal = await evaluate("document.body.innerText");
  for (const want of [
    "Vercel Inc.",
    "contact.azlobaki@pm.me",
    "the French text is the legally binding one",
    "replaces nothing without your say",
    "innomi.settings.v1",
  ]) {
    check(legal.includes(want), `legal notice (en) misses "${want}"`);
  }
  await screenshot("desktop-legal.png");
  await evaluate("localStorage.clear()");

  // Phone: the page scrolls, but never sideways, and the actions stay at hand.
  await viewport(390, 844);
  await load(base);
  await fillUp("390 px");
  const listHeight = await evaluate(`document.querySelector('[data-field="find"]').closest("ul").getBoundingClientRect().height`);
  check(listHeight <= 844 * 0.45 + 1, `390 px: the rule list is ${Math.round(listHeight)} px tall`);
  // The result is further down the page: applying brings it into view.
  await wait(700);
  const resultTop = await evaluate(`document.getElementById("output-panel").getBoundingClientRect().top`);
  check(resultTop >= 0 && resultTop < 422, `390 px: after Apply the result starts at ${Math.round(resultTop)} px`);
  await evaluate(`document.getElementById("input").scrollIntoView(), true`);
  await wait(100);
  await checkLayout("390 px, at the text", { fitsWindow: false });
  await screenshot("phone-text.png");
  await evaluate("window.scrollTo(0, document.documentElement.scrollHeight), true");
  await wait(100);
  check((await evaluate("__overflow()")).x <= 0, "390 px, page bottom: horizontal scrolling");
  await load(`${base}mentions-legales`);
  check((await evaluate("__overflow()")).x <= 0, "390 px, legal notice: horizontal scrolling");

  // Templates are folded away on a phone, and one tap away.
  await load(base);
  await screenshot("phone-empty.png");
  check(await evaluate(`__inView('[data-testid="first-steps"] li')`), "390 px: the first steps are off screen");
  check(!(await evaluate(`__inView("#templates select")`)), "390 px: the templates are not folded");
  await click('[aria-controls="templates"]');
  await wait(100);
  check(await evaluate(`__inView("#templates select")`), "390 px: the templates do not unfold");
  }

  if (part === "french") {
  await viewport(390, 844);
  // French: a first visit from a French browser follows it and stores nothing.
  await pinLanguage("fr-FR", "fr-FR,fr");
  await load(base);
  await evaluate("localStorage.clear()");
  await load(base);
  await wait(1500);
  const frLang = await evaluate("document.documentElement.lang");
  check(frLang === "fr", `French browser: <html lang> is "${frLang}"`);
  // Visible text only (a page still hidden must fail); innerText follows
  // CSS text-transform, so compare in lower case.
  const frText = await evaluate("document.body.innerText.toLowerCase()");
  for (const want of ["Appliquer", "Texte d’origine"]) {
    check(frText.includes(want.toLowerCase()), `French browser: the page does not show "${want}"`);
  }
  const frTitle = await evaluate("document.title");
  check(frTitle === "Innomi — anonymiseur de texte", `French browser: document.title is "${frTitle}"`);
  const frStored = await evaluate("localStorage.length");
  check(frStored === 0, `French browser: a first visit wrote ${frStored} localStorage key(s)`);
  await pinLanguage("en-US", "en-US,en");

  // French layout: the language saved, then the same checks as in English.
  await evaluate(`localStorage.setItem("innomi.settings.v1", '{"locale":"fr"}')`);
  await viewport(1440, 900);
  await load(base);
  check((await evaluate("document.documentElement.lang")) === "fr", "saved French: <html lang> is not fr");
  await fillUp("1440 px, French");
  await checkLayout("1440 px, French", { fitsWindow: true });
  await screenshot("desktop-fr.png");
  await viewport(1024, 768);
  await load(base);
  await fillUp("1024 px, French");
  await checkLayout("1024 px, French", { fitsWindow: true });
  const addRuleHeight = await evaluate(`document.getElementById("add-rule").getBoundingClientRect().height`);
  check(addRuleHeight <= 32, `1024 px, French: the rules toolbar wraps (#add-rule is ${Math.round(addRuleHeight)} px tall)`);
  await viewport(390, 844);
  await load(base);
  check((await evaluate("document.documentElement.lang")) === "fr", "saved French at 390 px: <html lang> is not fr");
  await fillUp("390 px, French");
  await evaluate(`document.getElementById("input").scrollIntoView(), true`);
  await wait(100);
  await checkLayout("390 px, French, at the text", { fitsWindow: false });
  await screenshot("phone-fr.png");
  await evaluate("localStorage.clear()");
  }
} finally {
  cdp.close();
  // Chromium keeps writing its profile until it has exited.
  const exited = new Promise((ok) => proc.once("exit", ok));
  proc.kill();
  await exited;
  server.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

if (external.length > 0) failures.push(`External requests:\n  ${[...new Set(external)].join("\n  ")}`);
if (errors.length > 0) failures.push(`Page errors:\n  ${[...new Set(errors)].join("\n  ")}`);
if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log(`${part}: passed`);
