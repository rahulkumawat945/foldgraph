/**
 * Renderer acceptance harness for the T5 direct-manipulation UI.
 *
 * Runs the real `src/` modules in Chromium with a fake Tauri command bus that
 * implements plan/apply/undo semantics, so selection, drag targets, external
 * drop-in, conflicts, warnings, rename, and undo can be exercised without a
 * filesystem. The external-drag payloads use the same contract as the Rust
 * window bridge: CSS-pixel positions and a native `copy` flag.
 *
 * Usage (no npm install into this repo; Playwright is only a test peer):
 *
 *   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright \
 *     node scripts/renderer-acceptance.mjs
 *
 * Run it at deviceScaleFactor 2 as well: the script itself does both passes.
 * Chromium at DPR 2 is the reproduction the review used for the Finder
 * coordinate defect; the payloads here are CSS pixels, so a renderer that
 * divided by `devicePixelRatio` would miss the target.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const playwrightModule =
  process.env.PLAYWRIGHT_MODULE || "playwright";
let chromium;
try {
  ({ chromium } = require(playwrightModule));
} catch (error) {
  console.error(
    `Could not load Playwright from "${playwrightModule}".\n` +
      "Set PLAYWRIGHT_MODULE to a node_modules/playwright directory and retry.\n" +
      `(${error.message})`,
  );
  process.exit(2);
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, "..", "src");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

const server = http.createServer((request, response) => {
  const url = new URL(request.url, "http://local");
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/") rel = "/index.html";
  const file = path.join(SRC, rel);
  if (
    !file.startsWith(SRC) ||
    !fs.existsSync(file) ||
    fs.statSync(file).isDirectory()
  ) {
    response.writeHead(404).end("missing");
    return;
  }
  response.writeHead(200, {
    "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
  });
  fs.createReadStream(file).pipe(response);
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

const ROOT = {
  rootId: "root-1",
  path: "/Users/tester/fixture",
  name: "fixture",
  lastOpenedAt: 1765000000,
};
const OTHER = {
  rootId: "root-2",
  path: "/Users/tester/other",
  name: "other",
  lastOpenedAt: 1764000000,
};
const R = ROOT.path;
const O = OTHER.path;

function node(options) {
  return {
    id: options.path,
    parentId: options.parentId ?? null,
    name: options.name,
    path: options.path,
    kind: options.kind ?? "file",
    isSymlink: false,
    isPackage: false,
    isHidden: Boolean(options.isHidden),
    hasChildren: options.hasChildren ?? null,
    childCount: options.childCount ?? null,
    size: options.size ?? 1024,
    modifiedAt: options.modifiedAt ?? 1765000000,
    error: null,
  };
}

const FIXTURE = {
  [R]: [
    node({ name: "Work", path: `${R}/Work`, kind: "folder", hasChildren: true, childCount: 2, size: null }),
    node({ name: "Archive", path: `${R}/Archive`, kind: "folder", hasChildren: true, childCount: 0, size: null }),
    node({ name: "Photos", path: `${R}/Photos`, kind: "folder", hasChildren: true, childCount: 1, size: null }),
    node({ name: "one.txt", path: `${R}/one.txt` }),
    node({ name: "two.txt", path: `${R}/two.txt` }),
    node({ name: "three.txt", path: `${R}/three.txt` }),
    node({ name: "four.txt", path: `${R}/four.txt` }),
    node({ name: "five.txt", path: `${R}/five.txt` }),
    node({ name: "Conflict.txt", path: `${R}/Conflict.txt` }),
    node({ name: "case.txt", path: `${R}/case.txt` }),
  ],
  [`${R}/Work`]: [
    node({ parentId: `${R}/Work`, name: "Deep", path: `${R}/Work/Deep`, kind: "folder", hasChildren: true, childCount: 0, size: null }),
    node({ parentId: `${R}/Work`, name: "Conflict.txt", path: `${R}/Work/Conflict.txt` }),
  ],
  [`${R}/Work/Deep`]: [],
  [`${R}/Archive`]: [],
  [`${R}/Photos`]: [
    node({ parentId: `${R}/Photos`, name: "shot.png", path: `${R}/Photos/shot.png`, size: 4096 }),
  ],
  [O]: [node({ name: "notes.md", path: `${O}/notes.md`, size: 120 })],
};

/** Fake command bus installed before the app modules run. */
function installStub({ fixture, ROOT }) {
  const calls = {
    invoke: [],
    plans: [],
    applies: [],
    undos: [],
    nextNames: [],
    lists: [],
    watches: [],
    privacy: 0,
  };
  const listeners = new Map();
  const plans = new Map();
  const drops = new Map();
  const undos = new Map();
  const failures = new Map();
  const dirs = JSON.parse(JSON.stringify(fixture));
  const journalEntries = [];
  const automationRoots = new Set();
  let permissionHint = null;
  let planSequence = 0;
  let undoSequence = 0;

  const parentOf = (value) => value.slice(0, value.lastIndexOf("/")) || "/";
  const baseName = (value) => value.slice(value.lastIndexOf("/") + 1);
  const join = (dir, name) => `${dir}/${name}`;

  function exists(target) {
    return Object.values(dirs).some((nodes) =>
      nodes.some((entry) => entry.path === target),
    );
  }

  function findNode(target) {
    for (const nodes of Object.values(dirs)) {
      const found = nodes.find((entry) => entry.path === target);
      if (found) return found;
    }
    return null;
  }

  function removePath(target) {
    for (const nodes of Object.values(dirs)) {
      const index = nodes.findIndex((entry) => entry.path === target);
      if (index >= 0) nodes.splice(index, 1);
    }
  }

  function addNode(entry) {
    const parent = entry.parentId ?? parentOf(entry.path);
    if (!dirs[parent]) dirs[parent] = [];
    if (!dirs[parent].some((item) => item.path === entry.path)) {
      dirs[parent].push(entry);
    }
  }

  function nodeAt(target) {
    return (
      findNode(target) ?? {
        id: target,
        parentId: parentOf(target),
        name: baseName(target),
        path: target,
        kind: "file",
        isSymlink: false,
        isPackage: false,
        isHidden: false,
        hasChildren: null,
        childCount: null,
        size: 1,
        modifiedAt: 1765000000,
        error: null,
      }
    );
  }

  /** Bytes a step reports; folders and links report none. */
  function sizeAt(target) {
    if (!target) return null;
    const entry = findNode(target) ?? (dirs[target] ? null : nodeAt(target));
    if (!entry) return null;
    return entry.kind === "file" ? entry.size ?? 0 : null;
  }

  function planStep(operation) {
    const step = {
      operation,
      source: "",
      destination: "",
      conflict: null,
      warning: null,
      sourceBytes: null,
      externalSource: false,
    };
    if (operation.kind === "trash") {
      step.source = operation.path;
      step.sourceBytes = sizeAt(operation.path);
      return step;
    }
    if (operation.kind === "mkdir") {
      step.destination = join(operation.parentDir, operation.name);
      if (exists(step.destination)) step.conflict = "exists";
      return step;
    }
    if (operation.kind === "rename") {
      step.source = operation.path;
      step.destination = join(parentOf(operation.path), operation.newName);
      step.sourceBytes = sizeAt(operation.path);
      if (exists(step.destination) && step.destination !== operation.path) {
        step.conflict = "exists";
      }
      return step;
    }
    step.source = operation.source;
    step.sourceBytes = sizeAt(operation.source);
    step.destination = join(
      operation.destinationDir,
      operation.destinationName || baseName(operation.source),
    );
    if (
      exists(step.destination) &&
      !(operation.kind === "move" && step.destination === operation.source)
    ) {
      step.conflict = "exists";
    }
    return step;
  }

  function planOps(rootId, ops) {
    planSequence += 1;
    const steps = ops.map(planStep);
    return {
      planId: `plan-${planSequence}`,
      rootId,
      steps,
      warnings: [],
      createdAt: 1765000000,
      expiresAt: 1765000600,
    };
  }

  function planImport(rootId, dropId, destinationDir, mode, items) {
    const batch = drops.get(dropId);
    planSequence += 1;
    const steps = [];
    const warnings = [];
    const reserved = new Set();
    for (const item of items) {
      const source = batch?.paths?.[item.index];
      if (!source) {
        warnings.push(`dropped item ${item.index} is missing from the batch`);
        continue;
      }
      const destination = join(
        destinationDir,
        item.destinationName || baseName(source),
      );
      if (reserved.has(destination)) {
        warnings.push(`duplicate drop ignored: ${source}`);
        continue;
      }
      reserved.add(destination);
      const operation = {
        kind: mode,
        source,
        destinationDir,
      };
      if (item.destinationName) operation.destinationName = item.destinationName;
      steps.push({
        operation,
        source,
        destination,
        conflict: exists(destination) ? "exists" : null,
        warning: null,
        sourceBytes: sizeAt(source),
        externalSource: true,
        externalIndex: item.index,
      });
    }
    return {
      planId: `plan-${planSequence}`,
      rootId,
      steps,
      warnings,
      createdAt: 1765000000,
      expiresAt: 1765000600,
    };
  }

  function nextAvailableName(dir, name) {
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : "";
    for (let index = 2; index < 100; index += 1) {
      const candidate = `${stem} ${index}${extension}`;
      if (!exists(join(dir, candidate))) return candidate;
    }
    return `${stem} 100${extension}`;
  }

  function applyStep(step) {
    const operation = step.operation;
    if (operation.kind === "move") {
      const entry = nodeAt(operation.source);
      removePath(operation.source);
      entry.path = step.destination;
      entry.id = step.destination;
      entry.name = baseName(step.destination);
      entry.parentId = parentOf(step.destination);
      addNode(entry);
      return;
    }
    if (operation.kind === "copy") {
      const entry = { ...nodeAt(operation.source) };
      entry.path = step.destination;
      entry.id = step.destination;
      entry.name = baseName(step.destination);
      entry.parentId = parentOf(step.destination);
      addNode(entry);
      return;
    }
    if (operation.kind === "rename") {
      const entry = nodeAt(operation.path);
      removePath(operation.path);
      entry.path = step.destination;
      entry.id = step.destination;
      entry.name = baseName(step.destination);
      addNode(entry);
      return;
    }
    if (operation.kind === "mkdir") {
      addNode({
        id: step.destination,
        parentId: parentOf(step.destination),
        name: baseName(step.destination),
        path: step.destination,
        kind: "folder",
        isSymlink: false,
        isPackage: false,
        isHidden: false,
        hasChildren: true,
        childCount: 0,
        size: null,
        modifiedAt: 1765000000,
        error: null,
      });
      dirs[step.destination] = dirs[step.destination] ?? [];
      return;
    }
    if (operation.kind === "trash") {
      removePath(step.source);
    }
  }

  function applyPlan(rootId, planId) {
    const plan = plans.get(planId);
    calls.applies.push({ planId, rootId });
    let completed = 0;
    const errors = [];
    const outcomes = [];
    plan.steps.forEach((step, index) => {
      try {
        applyStep(step);
        completed += 1;
        outcomes.push({ index, status: "completed", error: null });
        window.__emit("op-progress", {
          planId,
          index,
          status: "completed",
          source: step.source,
          destination: step.destination,
        });
      } catch (error) {
        errors.push({
          index,
          source: step.source,
          destination: step.destination,
          error: String(error),
        });
        outcomes.push({ index, status: "failed", error: String(error) });
      }
    });
    undoSequence += 1;
    const token = `undo-${undoSequence}`;
    if (completed > 0) undos.set(token, plan);
    const undoToken = completed > 0 ? token : null;
    for (const outcome of outcomes) {
      const step = plan.steps[outcome.index];
      journalEntries.push({
        timestamp: new Date().toISOString(),
        actor: "user",
        planId,
        step: outcome.index,
        operation: step.operation.kind,
        source: step.source,
        destination: step.destination,
        result: outcome.status,
        error: outcome.error,
        undoToken,
      });
    }
    return {
      completed,
      failed: errors.length,
      undoToken,
      errors,
    };
  }

  function undo(token) {
    const plan = undos.get(token);
    if (!plan) throw new Error("unknown undo token");
    calls.undos.push(token);
    for (const step of [...plan.steps].reverse()) {
      const operation = step.operation;
      if (operation.kind === "move") {
        const entry = nodeAt(step.destination);
        removePath(step.destination);
        entry.path = operation.source;
        entry.id = operation.source;
        entry.name = baseName(operation.source);
        entry.parentId = parentOf(operation.source);
        addNode(entry);
      } else if (operation.kind === "copy" || operation.kind === "mkdir") {
        removePath(step.destination);
      } else if (operation.kind === "rename") {
        const entry = nodeAt(step.destination);
        removePath(step.destination);
        entry.path = operation.path;
        entry.id = operation.path;
        entry.name = baseName(operation.path);
        addNode(entry);
      }
    }
    undos.delete(token);
    return null;
  }

  async function invoke(command, args = {}) {
    calls.invoke.push(command);
    switch (command) {
      case "app_info":
        return { name: "FoldGraph", version: "0.1.0" };
      case "current_root":
        return ROOT;
      case "recents":
        return [ROOT];
      case "open_root":
      case "close_root":
      case "pick_folder":
      case "reveal":
      case "open_path":
      case "stop_plan":
        return null;
      case "list_children": {
        calls.lists.push({ dir: args.dir });
        if (failures.has(args.dir)) throw new Error(failures.get(args.dir));
        const nodes = dirs[args.dir];
        if (!nodes) throw new Error(`unknown dir: ${args.dir}`);
        return { nodes, total: nodes.length, truncated: false };
      }
      case "watch_dirs":
        calls.watches.push({ rootId: args.rootId, dirs: args.dirs });
        return null;
      case "permission_hint":
        return permissionHint;
      case "open_privacy_settings":
        calls.privacy += 1;
        return null;
      case "node_details":
        return {
          permissions: "rw-r--r--",
          symlinkTarget: null,
          size: 1024,
          modifiedAt: 1765000000,
        };
      case "get_icon":
        return "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
      case "plan_ops": {
        const plan = planOps(args.rootId, args.ops);
        plans.set(plan.planId, plan);
        calls.plans.push({ command, ops: args.ops, planId: plan.planId, steps: plan.steps });
        return plan;
      }
      case "plan_import": {
        const plan = planImport(
          args.rootId,
          args.dropId,
          args.destinationDir,
          args.mode,
          args.items,
        );
        plans.set(plan.planId, plan);
        calls.plans.push({
          command,
          dropId: args.dropId,
          destinationDir: args.destinationDir,
          mode: args.mode,
          items: args.items,
          planId: plan.planId,
        });
        return plan;
      }
      case "next_available_name": {
        const name = nextAvailableName(args.dir, args.name);
        calls.nextNames.push({ dir: args.dir, name: args.name, result: name });
        return name;
      }
      case "apply_plan":
        return applyPlan(args.rootId, args.planId);
      case "undo":
        return undo(args.token);
      case "journal_tail":
        return journalEntries
          .slice()
          .reverse()
          .slice(0, Math.min(args.limit ?? 500, 500));
      case "root_settings":
        return {
          rootId: args.rootId,
          path: ROOT.path,
          automationEnabled: automationRoots.has(ROOT.path),
        };
      case "set_root_automation": {
        if (args.enabled) automationRoots.add(ROOT.path);
        else automationRoots.delete(ROOT.path);
        return {
          rootId: args.rootId,
          path: ROOT.path,
          automationEnabled: automationRoots.has(ROOT.path),
        };
      }
      default:
        throw new Error(`unexpected command: ${command}`);
    }
  }

  window.__TAURI_CALLS__ = calls;
  window.__TAURI__ = {
    core: { invoke },
    event: {
      listen: async (name, handler) => {
        const handlers = listeners.get(name) ?? [];
        handlers.push(handler);
        listeners.set(name, handlers);
        return () => {
          const current = listeners.get(name) ?? [];
          listeners.set(
            name,
            current.filter((candidate) => candidate !== handler),
          );
        };
      },
    },
  };
  window.__emit = (name, payload) => {
    (window.__EMITTED__ ??= []).push({ name, payload });
    for (const handler of listeners.get(name) ?? []) handler({ payload });
  };
  window.__FAKE__ = {
    exists,
    dirs: () => dirs,
    list: (dir) => dirs[dir] ?? [],
    listCalls: () => calls.lists.map((call) => call.dir),
    setFailure(dir, message) {
      if (message == null) failures.delete(dir);
      else failures.set(dir, message);
    },
    setPermissionHint(hint) {
      permissionHint = hint ?? null;
    },
    addNode(entry) {
      addNode(entry);
    },
    removeNode(target) {
      removePath(target);
    },
    recordDrop(paths) {
      const id = `drop-${drops.size + 1}`;
      drops.set(id, { paths });
      return id;
    },
    findNode,
  };
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(
    `${ok ? "PASS" : "FAIL"} ${name}${
      detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""
    }`,
  );
}

async function runPass(deviceScaleFactor) {
  console.log(`\n=== Chromium pass, deviceScaleFactor=${deviceScaleFactor} ===`);
  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  const consoleErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) =>
    consoleErrors.push(`pageerror: ${error.message}`),
  );
  await page.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await page.goto(`http://127.0.0.1:${port}/index.html`);
  await page.waitForSelector(`[data-path="${R}/Work"]`, { timeout: 15000 });
  await page.waitForTimeout(300);

  const prefix = `dpr${deviceScaleFactor}`;

  check(`${prefix}: boot renders groups`, (await page.locator(".dir-group").count()) >= 3);

  const externalTarget = await findExternalTarget();
  check(`${prefix}: found a right-side group target`, Boolean(externalTarget), externalTarget);

  if (externalTarget) {
    const outside = `${R}/../incoming`;
    const source = `${outside}/dropped.txt`;
    const report = await emitExternal({
      paths: [source],
      point: externalTarget.point,
      copy: false,
    });
    const plan = report.plans.at(-1);
    check(
      `${prefix}: external drop hits the group under the CSS point`,
      plan?.command === "plan_import" &&
        plan.destinationDir === externalTarget.path &&
        plan.mode === "move",
      plan,
    );
    check(
      `${prefix}: imported file appears in the target folder`,
      await page.evaluate(
        ({ dir, name }) =>
          window.__FAKE__
            .list(dir)
            .some((entry) => entry.name === name),
        { dir: externalTarget.path, name: "dropped.txt" },
      ),
    );

    const copyTarget = (await findExternalTarget()) ?? externalTarget;
    const copySource = `${outside}/copied.txt`;
    const copyReport = await emitExternal({
      paths: [copySource],
      point: copyTarget.point,
      copy: true,
    });
    const copyPlan = copyReport.plans.at(-1);
    check(
      `${prefix}: native copy flag selects copy mode`,
      copyPlan?.command === "plan_import" && copyPlan.mode === "copy",
      copyPlan,
    );
    check(
      `${prefix}: copied file lands with a new name if needed`,
      await page.evaluate(
        ({ dir }) =>
          window.__FAKE__
            .list(dir)
            .some((entry) => entry.name.startsWith("copied")),
        { dir: copyTarget.path },
      ),
    );
  }
  async function emitExternal({ paths, point, copy, approve = true }) {
    const before = await page.evaluate(() => ({
      plans: window.__TAURI_CALLS__.plans.length,
      applies: window.__TAURI_CALLS__.applies.length,
      undos: window.__TAURI_CALLS__.undos.length,
    }));
    const dropId = await page.evaluate(
      (batch) => window.__FAKE__.recordDrop(batch),
      paths,
    );
    await page.evaluate(
      ({ dropId, point, copy, paths }) => {
        window.__emit("external-drag", {
          phase: "enter",
          dropId,
          paths,
          position: point,
          copy,
        });
        window.__emit("external-drag", {
          phase: "over",
          dropId: null,
          paths: [],
          position: point,
          copy,
        });
        window.__emit("external-drag", {
          phase: "drop",
          dropId,
          paths,
          position: point,
          copy,
        });
      },
      { dropId, point, copy, paths },
    );
    try {
      await page.waitForFunction(
        (counts) => window.__TAURI_CALLS__.plans.length > counts.plans,
        before,
        { timeout: 8000 },
      );
    } catch (error) {
      const state = await page.evaluate(() => ({
        invoke: window.__TAURI_CALLS__.invoke,
        plans: window.__TAURI_CALLS__.plans,
        applies: window.__TAURI_CALLS__.applies,
        toast: document.getElementById("toast-text")?.textContent ?? null,
        toastHidden: document.getElementById("toast")?.hidden ?? null,
        sheetHidden: document.getElementById("sheet-layer")?.hidden ?? null,
        sheetTitle: document.getElementById("sheet-title")?.textContent ?? null,
        progressHidden: document.getElementById("progress-layer")?.hidden ?? null,
        emitted: window.__EMITTED__ ?? [],
      }));
      console.log("DEBUG after timeout", JSON.stringify(state, null, 2));
      throw error;
    }

    const reviewOpen = await page.evaluate(
      () =>
        document.getElementById("sheet-layer")?.hidden === false &&
        document.querySelector(".plan-sheet") !== null,
    );
    if (reviewOpen && !approve) {
      return page.evaluate(() => ({
        plans: window.__TAURI_CALLS__.plans,
        applies: window.__TAURI_CALLS__.applies,
        reviewOpen: true,
      }));
    }
    if (reviewOpen) {
      await page.click('#sheet-footer button:has-text("Approve")');
    }

    await page.waitForFunction(
      (counts) => window.__TAURI_CALLS__.applies.length > counts.applies,
      before,
      { timeout: 8000 },
    );
    // Let runBatch's refresh and closing progress sheet finish before the next
    // batch: the sheet covers the window and would swallow the next drop.
    await page
      .waitForFunction(
        () =>
          document.getElementById("progress-layer")?.hidden !== false &&
          document.getElementById("sheet-layer")?.hidden !== false,
        undefined,
        { timeout: 8000 },
      )
      .catch(() => {});
    await page.waitForTimeout(150);
    return page.evaluate(() => ({
      plans: window.__TAURI_CALLS__.plans,
      applies: window.__TAURI_CALLS__.applies,
      reviewOpen: false,
    }));
  }

  async function approvePlanSheet() {
    const before = await page.evaluate(
      () => window.__TAURI_CALLS__.applies.length,
    );
    await page.click('#sheet-footer button:has-text("Approve")');
    await page.waitForFunction(
      (count) => window.__TAURI_CALLS__.applies.length > count,
      before,
      { timeout: 8000 },
    );
    await page
      .waitForFunction(
        () =>
          document.getElementById("progress-layer")?.hidden !== false &&
          document.getElementById("sheet-layer")?.hidden !== false,
        undefined,
        { timeout: 8000 },
      )
      .catch(() => {});
    await page.waitForTimeout(150);
  }

  /** Resolve a group header that a halved x coordinate would not hit. */
  async function findExternalTarget() {
    return page.evaluate(() => {
      const groups = [...document.querySelectorAll(".dir-group")];
      for (const group of groups) {
        const header = group.querySelector(".dir-group__header");
        if (!header) continue;
        const rect = header.getBoundingClientRect();
        const point = {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        };
        if (point.x < 420) continue;
        const halved = document.elementFromPoint(point.x / 2, point.y);
        const halvedPath =
          halved?.closest("[data-drop-path]")?.dataset.dropPath ?? null;
        if (halvedPath === group.dataset.dropPath) continue;
        return { point, path: group.dataset.dropPath };
      }
      return null;
    });
  }

  // Empty canvas targets the open root (plan step 5: root over empty canvas).
  await page.evaluate(() => window.foldgraph?.graph?.fit?.());
  const canvasPoint = await page.evaluate(() => {
    for (let y = 700; y < 980; y += 20) {
      for (let x = 700; x < 1450; x += 20) {
        const element = document.elementFromPoint(x, y);
        if (!element) continue;
        const holder = element.closest("[data-drop-path]");
        if (holder && holder.id === "viewport") return { x, y };
      }
    }
    return null;
  });
  if (canvasPoint) {
    const report = await emitExternal({
      paths: [`${R}/../incoming/canvas.txt`],
      point: canvasPoint,
      copy: false,
    });
    const plan = report.plans.at(-1);
    check(
      `${prefix}: empty canvas targets the open root`,
      plan?.command === "plan_import" && plan.destinationDir === R,
      plan,
    );
  } else {
    check(`${prefix}: empty canvas targets the open root`, false, "no empty canvas point");
  }

  // A duplicate drop reviews in the Plan Sheet instead of a bare toast.
  const warningReport = await emitExternal({
    paths: [`${R}/../incoming/a/same.txt`, `${R}/../incoming/b/same.txt`],
    point: canvasPoint ?? externalTarget?.point,
    copy: false,
    approve: false,
  });
  const warningPlan = warningReport.plans.at(-1);
  const warningView = await page.evaluate(() => ({
    sheetTitle: document.getElementById("sheet-title")?.textContent ?? "",
    rows: document.querySelectorAll(".plan-row").length,
    warnings: document.querySelector(".sheet__warnings")?.textContent ?? "",
  }));
  check(
    `${prefix}: warning-only plans review in the Plan Sheet`,
    warningReport.reviewOpen === true &&
      warningPlan?.items?.length === 2 &&
      warningView.sheetTitle === "Review plan" &&
      warningView.rows === 1 &&
      warningView.warnings.includes("duplicate drop"),
    { items: warningPlan?.items, ...warningView },
  );
  await approvePlanSheet();

  // Five-item multi-select, one plan, one undo.
  await page.click("#btn-files");
  await page.waitForTimeout(250);
  const five = ["one.txt", "two.txt", "three.txt", "four.txt", "five.txt"];
  await page.click(`[data-path="${R}/one.txt"]`);
  for (const name of five.slice(1)) {
    await page.click(`[data-path="${R}/${name}"]`, { modifiers: ["Meta"] });
  }
  const selectionCount = await page.evaluate(
    () => window.foldgraph?.state?.selection?.size ?? 0,
  );
  check(`${prefix}: five rows selected`, selectionCount === 5, selectionCount);

  const workHeader = await page
    .locator(`[data-path="${R}/Work"] .dir-group__header`)
    .boundingBox();
  const sourceRow = await page
    .locator(`[data-path="${R}/five.txt"]`)
    .boundingBox();
  if (workHeader && sourceRow) {
    await page.mouse.move(
      sourceRow.x + sourceRow.width / 2,
      sourceRow.y + sourceRow.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      sourceRow.x + sourceRow.width / 2 + 12,
      sourceRow.y + sourceRow.height / 2 + 12,
      { steps: 3 },
    );
    await page.mouse.move(
      workHeader.x + workHeader.width / 2,
      workHeader.y + workHeader.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();
    await page.waitForTimeout(500);
  }
  const moveCall = await page.evaluate(() =>
    [...window.__TAURI_CALLS__.plans]
      .reverse()
      .find(
        (plan) =>
          plan.command === "plan_ops" &&
          plan.ops?.filter((operation) => operation.kind === "move").length === 5,
      ),
  );
  check(
    `${prefix}: five selected rows move in one plan`,
    Boolean(moveCall) && moveCall.ops.length === 5,
    moveCall?.ops?.length,
  );
  check(
    `${prefix}: the move landed in the target folder`,
    await page.evaluate(
      ({ dir, names }) =>
        names.every((name) =>
          window.__FAKE__.list(dir).some((entry) => entry.name === name),
        ),
      { dir: `${R}/Work`, names: five.map((name) => `${name}`) },
    ),
  );

  await page.click("#btn-undo");
  await page.waitForTimeout(500);
  const undone = await page.evaluate(
    (root) =>
      ["one", "two", "three", "four", "five"].every((name) =>
        window.__FAKE__
          .list(root)
          .some((entry) => entry.name === `${name}.txt`),
      ),
    R,
  );
  check(`${prefix}: one Undo restores all five rows`, undone);

  // Folder into its own descendant is rejected before planning.
  const plansBefore = await page.evaluate(
    () => window.__TAURI_CALLS__.plans.length,
  );
  const workGroup = await page
    .locator(`[data-path="${R}/Work"] .dir-group__header`)
    .boundingBox();
  const deepGroup =
    (await page
      .locator(`[data-path="${R}/Work/Deep"] .dir-group__header`)
      .boundingBox()
      .catch(() => null)) ??
    (await page
      .locator(`[data-path="${R}/Work/Deep"]`)
      .first()
      .boundingBox()
      .catch(() => null));
  if (workGroup && deepGroup) {
    await page.mouse.move(
      workGroup.x + workGroup.width / 2,
      workGroup.y + workGroup.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      workGroup.x + workGroup.width / 2 + 12,
      workGroup.y + workGroup.height / 2 + 12,
      { steps: 3 },
    );
    await page.mouse.move(
      deepGroup.x + deepGroup.width / 2,
      deepGroup.y + deepGroup.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();
    await page.waitForTimeout(400);
  }
  const afterDescendant = await page.evaluate(
    () => window.__TAURI_CALLS__.plans.length,
  );
  const descendantToast = await page.evaluate(
    () => document.getElementById("toast-text")?.textContent ?? "",
  );
  check(
    `${prefix}: folder into its own descendant is blocked before planning`,
    afterDescendant === plansBefore &&
      descendantToast.includes("can’t be moved into itself"),
    { afterDescendant, plansBefore, toast: descendantToast },
  );

  // Plan Sheet: review every step, reject without mutating, then approve
  // Keep Both and verify the re-plan used a free name.
  async function openConflictPlanSheet() {
    await page.evaluate(() => window.foldgraph.store.clearSelection());
    await page.click(`[data-path="${R}/Conflict.txt"]`);
    const workHeader = await page
      .locator(`[data-path="${R}/Work"] .dir-group__header`)
      .boundingBox();
    const conflictRow = await page
      .locator(`[data-path="${R}/Conflict.txt"]`)
      .first()
      .boundingBox();
    if (!workHeader || !conflictRow) return false;
    await page.mouse.move(
      conflictRow.x + conflictRow.width / 2,
      conflictRow.y + conflictRow.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      conflictRow.x + conflictRow.width / 2 + 12,
      conflictRow.y + conflictRow.height / 2 + 12,
      { steps: 3 },
    );
    await page.mouse.move(
      workHeader.x + workHeader.width / 2,
      workHeader.y + workHeader.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();
    await page.waitForSelector(".plan-row", { timeout: 5000 });
    return true;
  }

  const planSheetOpened = await openConflictPlanSheet();
  const planView = await page.evaluate(() => ({
    title: document.getElementById("sheet-title")?.textContent ?? "",
    rows: document.querySelectorAll(".plan-row").length,
    badge: document.querySelector(".plan-row__badge")?.textContent ?? "",
    active: document.querySelector(".plan-choice.is-active")?.textContent ?? "",
    meta: document.querySelector(".plan-row__meta")?.textContent ?? "",
    approveEnabled: [...document.querySelectorAll("#sheet-footer button")].some(
      (button) => button.textContent === "Approve" && !button.disabled,
    ),
  }));
  check(
    `${prefix}: Plan Sheet shows source, destination, bytes, conflict, and defaults to Keep Both`,
    planSheetOpened &&
      planView.title === "Review plan" &&
      planView.rows >= 1 &&
      planView.badge === "Already exists" &&
      planView.active === "Keep Both" &&
      planView.meta.includes("involved") &&
      planView.approveEnabled,
    planView,
  );

  await page.hover(".plan-row");
  const highlighted = await page.evaluate(
    ({ source, destination }) => ({
      source: document
        .querySelector(`.file-row[data-path="${source}"], .dir-group[data-path="${source}"]`)
        ?.classList.contains("is-plan-source"),
      destination: document
        .querySelector(
          `.file-row[data-path="${destination}"], .dir-group[data-path="${destination}"]`,
        )
        ?.classList.contains("is-plan-destination"),
    }),
    { source: `${R}/Conflict.txt`, destination: `${R}/Work/Conflict.txt` },
  );
  check(
    `${prefix}: hovering a plan row highlights source and destination nodes`,
    highlighted.source === true && highlighted.destination === true,
    highlighted,
  );
  await page.hover("#sheet-footer");
  const highlightCleared = await page.evaluate(
    () => document.querySelectorAll(".is-plan-source, .is-plan-destination").length,
  );
  check(
    `${prefix}: leaving the plan row clears the graph highlight`,
    highlightCleared === 0,
    highlightCleared,
  );

  const appliesBeforeReject = await page.evaluate(
    () => window.__TAURI_CALLS__.applies.length,
  );
  await page.click('#sheet-footer button:has-text("Reject")');
  await page.waitForTimeout(250);
  const rejected = await page.evaluate(
    ({ root, work }) => ({
      applies: window.__TAURI_CALLS__.applies.length,
      sheetHidden: document.getElementById("sheet-layer")?.hidden === true,
      source: window.__FAKE__.exists(`${root}/Conflict.txt`),
      destination: window.__FAKE__.exists(`${work}/Conflict.txt`),
      highlighted: document.querySelectorAll(".is-plan-source, .is-plan-destination").length,
    }),
    { root: R, work: `${R}/Work` },
  );
  check(
    `${prefix}: Reject leaves both files untouched and applies nothing`,
    rejected.applies === appliesBeforeReject &&
      rejected.sheetHidden &&
      rejected.source &&
      rejected.destination &&
      rejected.highlighted === 0,
    { appliesBeforeReject, ...rejected },
  );

  const reopened = await openConflictPlanSheet();
  await page.click('.plan-choice-group .plan-choice:has-text("Keep Both")');
  await approvePlanSheet();
  const keepPlan = await page.evaluate(() =>
    [...window.__TAURI_CALLS__.plans]
      .reverse()
      .find(
        (plan) =>
          plan.command === "plan_ops" &&
          plan.ops?.some((operation) => operation.destinationName),
      ),
  );
  const keepOutcome = await page.evaluate(
    (work) => ({
      original: window.__FAKE__.list(work).some((entry) => entry.name === "Conflict.txt"),
      copy: window.__FAKE__.list(work).some((entry) => entry.name === "Conflict 2.txt"),
    }),
    `${R}/Work`,
  );
  check(
    `${prefix}: Approve Keep Both re-plans with a free destinationName and applies it`,
    reopened &&
      Boolean(keepPlan) &&
      keepPlan.ops.some(
        (operation) => operation.destinationName === "Conflict 2.txt",
      ) &&
      keepOutcome.original &&
      keepOutcome.copy,
    { ops: keepPlan?.ops, ...keepOutcome },
  );

  // The journal is read-only and lists plan ids, results, and undo tokens.
  await page.click("#btn-journal");
  await page.waitForSelector(".journal-row", { timeout: 5000 });
  const journalView = await page.evaluate(() => ({
    title: document.getElementById("sheet-title")?.textContent ?? "",
    rows: document.querySelectorAll(".journal-row").length,
    text: document.querySelector(".journal-list")?.textContent ?? "",
  }));
  check(
    `${prefix}: Journal lists recent entries with plan, result, and undo token`,
    journalView.title === "Journal" &&
      journalView.rows > 0 &&
      journalView.text.includes("Plan: plan-") &&
      journalView.text.includes("Undo: undo-") &&
      journalView.text.includes("completed"),
    journalView,
  );
  await page.click('#sheet-footer button:has-text("Close")');
  await page.waitForTimeout(150);

  // Context menu has the nine T5 actions.
  await page.click(`[data-path="${R}/Archive"]`, { button: "right" });
  await page.waitForTimeout(250);
  const menuLabels = await page.evaluate(() =>
    [...document.querySelectorAll("#context-menu .context-menu__item")]
      .map((item) => item.textContent.trim())
      .filter(Boolean),
  );
  check(
    `${prefix}: context menu lists the nine actions`,
    menuLabels.length === 9 &&
      ["Open", "Reveal", "Rename", "New Folder", "Copy", "Move To…", "Move to Trash", "Copy Path", "Get Info"].every(
        (label) => menuLabels.some((text) => text.startsWith(label)),
      ),
    menuLabels,
  );
  await page.keyboard.press("Escape");

  // The watcher set is the root plus expanded folders, never the whole tree.
  const watchSet = await page.evaluate(
    (root) => window.__TAURI_CALLS__.watches.at(-1) ?? null,
    R,
  );
  check(
    `${prefix}: watch set covers the root and expanded folders`,
    Boolean(watchSet) &&
      watchSet.dirs.includes(R) &&
      watchSet.dirs.includes(`${R}/Work`) &&
      watchSet.dirs.includes(`${R}/Photos`),
    watchSet,
  );

  // An fs-changed event re-lists exactly the affected directory and patches
  // the row in without a reload.
  await page.evaluate(() => {
    if (!window.foldgraph.state.filters.showFiles) {
      document.getElementById("btn-files").click();
    }
  });
  const workDir = `${R}/Work`;
  const addMark = await page.evaluate(
    () => window.__TAURI_CALLS__.lists.length,
  );
  await page.evaluate(({ workDir }) => {
    window.__FAKE__.addNode({
      id: `${workDir}/watched.txt`,
      parentId: workDir,
      name: "watched.txt",
      path: `${workDir}/watched.txt`,
      kind: "file",
      isSymlink: false,
      isPackage: false,
      isHidden: false,
      hasChildren: null,
      childCount: null,
      size: 10,
      modifiedAt: 1765000000,
      error: null,
    });
    window.__emit("fs-changed", {
      rootId: "root-1",
      dir: workDir,
      removed: false,
    });
  }, { workDir });
  await page.waitForSelector(`[data-path="${workDir}/watched.txt"]`, {
    timeout: 8000,
  });
  const addLists = await page.evaluate(
    (mark) => window.__TAURI_CALLS__.lists.slice(mark).map((call) => call.dir),
    addMark,
  );
  check(
    `${prefix}: fs-changed re-lists only the changed directory`,
    addLists.length === 1 && addLists[0] === workDir,
    addLists,
  );

  const removeMark = await page.evaluate(
    () => window.__TAURI_CALLS__.lists.length,
  );
  await page.evaluate(({ workDir }) => {
    window.__FAKE__.removeNode(`${workDir}/watched.txt`);
    window.__emit("fs-changed", {
      rootId: "root-1",
      dir: workDir,
      removed: false,
    });
  }, { workDir });
  await page.waitForFunction(
    (path) => !document.querySelector(`[data-path="${path}"]`),
    `${workDir}/watched.txt`,
    { timeout: 8000 },
  );
  const removeLists = await page.evaluate(
    (mark) => window.__TAURI_CALLS__.lists.slice(mark).map((call) => call.dir),
    removeMark,
  );
  check(
    `${prefix}: an external delete removes the row and re-lists only its folder`,
    removeLists.length === 1 && removeLists[0] === workDir,
    removeLists,
  );

  // Focus re-lists root + expanded dirs, patches in place, and keeps the
  // selection and the pan/zoom transform.
  await page.click(`[data-path="${workDir}"] .dir-group__header`);
  const transformBefore = await page.evaluate(
    () => document.getElementById("world")?.style.transform ?? null,
  );
  const focusMark = await page.evaluate(
    () => window.__TAURI_CALLS__.lists.length,
  );
  await page.evaluate(({ photos }) => {
    window.__FAKE__.addNode({
      id: `${photos}/focus.txt`,
      parentId: photos,
      name: "focus.txt",
      path: `${photos}/focus.txt`,
      kind: "file",
      isSymlink: false,
      isPackage: false,
      isHidden: false,
      hasChildren: null,
      childCount: null,
      size: 4,
      modifiedAt: 1765000000,
      error: null,
    });
    window.dispatchEvent(new Event("focus"));
  }, { photos: `${R}/Photos` });
  await page.waitForSelector(`[data-path="${R}/Photos/focus.txt"]`, {
    timeout: 8000,
  });
  const focusState = await page.evaluate(
    (oldTransform) => ({
      selected: window.foldgraph.state.selected,
      transform: document.getElementById("world")?.style.transform ?? null,
      oldTransform,
      lists: window.__TAURI_CALLS__.lists.map((call) => call.dir),
    }),
    transformBefore,
  );
  check(
    `${prefix}: focus rescan patches in place and keeps selection/transform`,
    focusState.selected === workDir &&
      focusState.transform === focusState.oldTransform,
    { selected: focusState.selected, transform: focusState.transform },
  );
  const focusLists = focusState.lists.slice(focusMark);
  check(
    `${prefix}: focus rescan re-lists root and expanded folders`,
    focusLists.includes(R) &&
      focusLists.includes(workDir) &&
      focusLists.includes(`${R}/Photos`),
    focusLists,
  );

  // Permission failure: a TCC hint appears once, automatic rescans stop, and
  // only Grant Access + focus retries the blocked directory.
  await page.evaluate(({ root, workDir }) => {
    window.__FAKE__.setPermissionHint({
      area: "documents",
      path: root,
      message:
        "FoldGraph cannot read Documents because macOS has not granted access.",
      canOpenSettings: true,
    });
    window.__FAKE__.setFailure(
      workDir,
      `list_children: cannot read ${workDir}: Permission denied (os error 13) (check the folder permissions, or grant access in system settings)`,
    );
    window.__emit("fs-changed", {
      rootId: "root-1",
      dir: workDir,
      removed: false,
    });
  }, { root: R, workDir });
  await page.waitForSelector(".banner--permission", { timeout: 8000 });
  const permissionBanner = await page.evaluate(() => ({
    text: document.querySelector(".banner--permission .banner__text")?.textContent ?? "",
    labels: [...document.querySelectorAll(".banner--permission .banner__button")].map(
      (button) => button.textContent,
    ),
  }));
  check(
    `${prefix}: permission failure shows a Grant Access banner once`,
    permissionBanner.labels.includes("Grant Access") &&
      permissionBanner.labels.includes("Dismiss") &&
      permissionBanner.text.includes("Documents"),
    permissionBanner,
  );

  const permissionMark = await page.evaluate(
    (dir) => window.__TAURI_CALLS__.lists.filter((call) => call.dir === dir).length,
    workDir,
  );

  await page.waitForTimeout(900);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(700);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(700);
  const blockedLists = await page.evaluate(
    (dir) => window.__TAURI_CALLS__.lists.filter((call) => call.dir === dir).length,
    workDir,
  );
  check(
    `${prefix}: a denied directory is not retried by focus alone`,
    blockedLists === permissionMark,
    { blockedLists, permissionMark },
  );

  await page.click('.banner--permission .banner__button:has-text("Grant Access")');
  await page.waitForTimeout(250);
  const granted = await page.evaluate(() => ({
    privacy: window.__TAURI_CALLS__.privacy,
    text: document.querySelector(".banner--permission .banner__text")?.textContent ?? "",
    labels: [...document.querySelectorAll(".banner--permission .banner__button")].map(
      (button) => button.textContent,
    ),
  }));
  check(
    `${prefix}: Grant Access opens privacy settings and asks for a focus retry`,
    granted.privacy === 1 && granted.text.includes("click back into this window"),
    granted,
  );

  await page.waitForTimeout(900);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForFunction(
    (count) =>
      window.__TAURI_CALLS__.lists.filter((call) => call.dir === count.dir)
        .length > count.before,
    { dir: workDir, before: blockedLists },
    { timeout: 8000 },
  );
  const retried = await page.evaluate(
    (dir) => window.__TAURI_CALLS__.lists.filter((call) => call.dir === dir).length,
    workDir,
  );
  check(
    `${prefix}: Grant Access plus focus retries the blocked directory`,
    retried > blockedLists,
    { retried, blockedLists },
  );

  // Root disappearance: the existing Locate/Close banner, and Close returns to
  // the welcome state without a crash.
  await page.evaluate((root) => {
    window.__FAKE__.setFailure(
      root,
      `list_children: path does not exist: ${root}`,
    );
    window.dispatchEvent(new Event("focus"));
  }, R);
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll("#banner .banner__button")].some(
        (button) => button.textContent === "Locate",
      ),
    undefined,
    { timeout: 8000 },
  );
  const missingBanner = await page.evaluate(() => ({
    labels: [...document.querySelectorAll("#banner .banner__button")].map(
      (button) => button.textContent,
    ),
    text: document.getElementById("banner")?.textContent ?? "",
  }));
  check(
    `${prefix}: a missing root shows the Locate/Close banner`,
    missingBanner.labels.includes("Locate") &&
      missingBanner.labels.includes("Close") &&
      missingBanner.text.includes("no longer available"),
    missingBanner,
  );
  await page.click('#banner .banner__button:has-text("Close")');
  await page.waitForFunction(
    () => window.foldgraph.state.view === "welcome",
    undefined,
    { timeout: 5000 },
  );
  check(
    `${prefix}: Close from the missing-root banner returns to welcome`,
    await page.evaluate(
      () =>
        window.foldgraph.state.view === "welcome" &&
        document.getElementById("welcome")?.hidden === false,
    ),
  );

  check(`${prefix}: no console errors`, consoleErrors.length === 0, consoleErrors);

  await browser.close();
  return results.filter((result) => result.name.startsWith(prefix));
}

const first = await runPass(1);
const second = await runPass(2);
server.close();

const all = [...first, ...second];
const failed = all.filter((result) => !result.ok);
console.log(
  `\n${all.length - failed.length}/${all.length} checks passed ` +
    `(${first.length} at DPR 1, ${second.length} at DPR 2)`,
);
process.exit(failed.length > 0 ? 1 : 0);
