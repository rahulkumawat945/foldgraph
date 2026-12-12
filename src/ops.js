/**
 * Renderer-side operations flow.
 *
 * Every mutation still goes through `plan_ops`/`plan_import`, `apply_plan`,
 * and `undo`. This module only decides which operations to send, resolves
 * destination conflicts through the sheet, renders progress, and keeps one
 * undo/redo entry per applied batch.
 */

import * as store from "./store.js";
import * as ui from "./ui.js";
import {
  baseName,
  friendlyError,
  joinPath,
  parentPath,
  plural,
} from "./format.js";

const MAX_HISTORY = 20;

/**
 * @param {object} options
 * @param {(command: string, args?: object) => Promise<any>} options.invoke
 * @param {() => string | null} options.getRootId
 * @param {(mapping: { moves?: { from: string, to: string }[], remove?: string[] }) => Promise<void>} options.refreshAfter
 * @param {(highlight: { sources: string[], destinations: string[] } | null) => void} [options.onPlanHighlight]
 */
export function createOperations({ invoke, getRootId, refreshAfter, onPlanHighlight }) {
  /** @type {{ token: string, request: any, label: string, moves: { from: string, to: string }[] }[]} */
  const undoStack = [];
  /** @type {{ token: string, request: any, label: string, moves: { from: string, to: string }[] }[]} */
  const redoStack = [];
  let busy = false;

  function notifyHistory() {
    ui.renderHistory({
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
      undoLabel: undoStack.at(-1)?.label,
      redoLabel: redoStack.at(-1)?.label,
    });
  }

  function toastError(error) {
    ui.showToast(friendlyError(error).message, null, "error");
  }

  function rootId() {
    return getRootId();
  }

  async function planRequest(request) {
    const id = rootId();
    if (!id) throw new Error("open a folder first");
    if (request.kind === "import") {
      return invoke("plan_import", {
        rootId: id,
        dropId: request.import.dropId,
        destinationDir: request.import.destinationDir,
        mode: request.import.mode,
        items: request.import.items,
      });
    }
    return invoke("plan_ops", { rootId: id, ops: request.ops });
  }

  /**
   * The first free name in `destination`'s folder, also unique among names
   * already reserved by this batch. Linux volumes are case-sensitive; macOS
   * and Windows reserve case-insensitively so Keep Both never suggests a name
   * that would collide on those volumes.
   * @param {string} destination
   * @param {Map<string, Set<string>>} usedByDir
   */
  async function availableName(destination, usedByDir) {
    const dir = parentPath(destination);
    const name = baseName(destination);
    if (!dir) throw new Error(`cannot resolve the destination folder of ${destination}`);
    const caseSensitive = ui.platformKey() === "linux";
    const key = (value) => (caseSensitive ? value : value.toLowerCase());
    let used = usedByDir.get(dir);
    if (!used) {
      used = new Set();
      usedByDir.set(dir, used);
    }
    let candidate = await invoke("next_available_name", {
      rootId: rootId(),
      dir,
      name,
    });
    for (let guard = 0; guard < 64 && used.has(key(candidate)); guard += 1) {
      candidate = await invoke("next_available_name", {
        rootId: rootId(),
        dir,
        name: candidate,
      });
    }
    used.add(key(candidate));
    return candidate;
  }

  /**
   * Turn the Plan Sheet decisions into a re-planned request. Replace first
   * moves the existing destination to Trash (confirmed, not undoable), then
   * the surviving operations are planned again.
   */
  async function resolveConflicts(request, plan, decisions) {
    const replaceIndexes = [...decisions.entries()]
      .filter(([, decision]) => decision === "replace")
      .map(([index]) => index)
      .filter((index) => plan.steps[index]?.destination);

    if (replaceIndexes.length > 0) {
      const confirmed = await ui.showConfirmSheet({
        title: "Replace existing items?",
        message: `Replace moves ${plural(replaceIndexes.length, "existing item")} to Trash, then applies the new operation. The replaced items cannot be restored with Undo; you can reveal them in Trash.`,
        confirmLabel: "Replace",
        destructive: true,
      });
      if (!confirmed) return null;

      const trashOps = replaceIndexes.map((index) => ({
        kind: "trash",
        path: plan.steps[index].destination,
      }));
      const trashPlan = await invoke("plan_ops", {
        rootId: rootId(),
        ops: trashOps,
      });
      const result = await invoke("apply_plan", {
        rootId: rootId(),
        planId: trashPlan.planId,
        approval: "user",
      });
      if ((result?.failed ?? 0) > 0) {
        const first = result.errors?.[0]?.error ?? "the existing item could not be removed";
        throw new Error(first);
      }
    }

    const usedByDir = new Map();
    if (request.kind === "import") {
      const items = [];
      for (const [index, step] of plan.steps.entries()) {
        const decision = decisions.get(index) ?? "keep";
        if (decision === "skip") continue;
        if (step.externalIndex == null) continue;
        let destinationName = step.operation.destinationName ?? null;
        if (decision === "keep" && step.conflict === "exists") {
          destinationName = await availableName(step.destination, usedByDir);
        }
        const item = { index: step.externalIndex };
        if (destinationName) item.destinationName = destinationName;
        items.push(item);
      }
      if (items.length === 0) return null;
      return {
        request: {
          ...request,
          import: { ...request.import, items },
        },
      };
    }

    const ops = [];
    for (const [index, step] of plan.steps.entries()) {
      const decision = decisions.get(index) ?? "keep";
      if (decision === "skip") continue;
      const operation = { ...step.operation };
      if (decision === "keep" && step.conflict === "exists") {
        const nextName = await availableName(step.destination, usedByDir);
        if (operation.kind === "move" || operation.kind === "copy") {
          operation.destinationName = nextName;
        } else if (operation.kind === "mkdir") {
          operation.name = nextName;
        }
      }
      ops.push(operation);
    }
    if (ops.length === 0) return null;
    return { request: { ...request, ops } };
  }

  /**
   * Subscribe to op-progress for one plan. Returns the unlisten function and
   * the status map filled by events.
   */
  async function listenProgress(plan, progressSheet) {
    /** @type {Map<number, string>} */
    const statuses = new Map();
    const listen = window.__TAURI__?.event?.listen;
    if (typeof listen !== "function") {
      return { statuses, unlisten: () => {} };
    }
    try {
      const unlisten = await listen("op-progress", (event) => {
        const payload = event?.payload;
        if (!payload || payload.planId !== plan.planId) return;
        progressSheet.update(payload);
        statuses.set(payload.index, payload.status);
      });
      return { statuses, unlisten: typeof unlisten === "function" ? unlisten : () => {} };
    } catch {
      return { statuses, unlisten: () => {} };
    }
  }

  /** How completed steps remap the loaded graph. */
  function mappingFor(plan, result, statuses) {
    const moves = [];
    const remove = [];
    const allCompleted =
      statuses.size === 0 && result.completed === plan.steps.length;
    for (const [index, step] of plan.steps.entries()) {
      const status = statuses.get(index);
      const completed = status ? status === "completed" : allCompleted;
      if (!completed) continue;
      const operation = step.operation;
      if (operation.kind === "trash") {
        remove.push(step.source);
        continue;
      }
      if (step.externalSource) continue;
      if (operation.kind === "move" || operation.kind === "rename") {
        if (step.source && step.destination) {
          moves.push({ from: step.source, to: step.destination });
        }
      }
    }
    return { moves, remove };
  }

  async function revealTrash(fallbackParent) {
    try {
      await invoke("reveal_trash");
      return;
    } catch {
      if (fallbackParent) {
        try {
          await invoke("reveal", { rootId: rootId(), path: fallbackParent });
          return;
        } catch {
          // Fall through to the toast below.
        }
      }
      ui.showToast("Could not open the Trash folder.", null, "error");
    }
  }

  /**
   * Plan, resolve conflicts, apply, refresh, and record one undo entry.
   * @returns {Promise<{ ok: boolean, result?: any, plan?: any, request?: any, invalidName?: string }>}
   */
  async function runBatch(request) {
    if (busy) {
      ui.showToast("Another file operation is still running.", null, "error");
      return { ok: false };
    }
    if (!rootId()) return { ok: false };
    busy = true;
    try {
      let plan = await planRequest(request);

      const invalidStep = plan.steps.find(
        (step) => step.conflict === "invalidName",
      );
      if (invalidStep && request.inline) {
        const message =
          invalidStep.warning ??
          `“${baseName(invalidStep.destination || invalidStep.source)}” is not a valid name.`;
        ui.showToast(message, null, "error");
        return { ok: false, invalidName: message };
      }

      if (request.inline) {
        const blocked = plan.steps.find((step) => step.conflict === "exists");
        if (blocked) {
          return {
            ok: false,
            invalidName: `“${baseName(blocked.destination || blocked.source)}” already exists in this folder.`,
          };
        }
      }

      const hasExists = plan.steps.some(
        (step) => step.conflict === "exists",
      );
      // The Plan Sheet is the review surface for anything ambiguous: conflicts,
      // plan warnings, and per-step warnings. Clean drags keep the M2 path, and
      // inline rename/new-folder keep their editor flow.
      const reviewed =
        !request.inline &&
        (plan.steps.some((step) => step.conflict || step.warning) ||
          (plan.warnings ?? []).length > 0);
      let finalRequest = request;

      if (reviewed) {
        if (hasExists && request.rejectConflicts) {
          ui.showToast(
            "The folder changed since the last undo, so redo was cancelled.",
            null,
            "error",
          );
          await refreshAfter({});
          return { ok: false };
        }
        const resolution = await ui.showPlanSheet({
          plan,
          onHighlight: (highlight) => onPlanHighlight?.(highlight),
        });
        if (!resolution.approved) {
          onPlanHighlight?.(null);
          return { ok: false };
        }
        if (hasExists) {
          const resolved = await resolveConflicts(
            request,
            plan,
            resolution.decisions,
          );
          if (!resolved) return { ok: false };
          finalRequest = resolved.request;
          plan = await planRequest(finalRequest);
          if (plan.steps.some((step) => step.conflict === "exists")) {
            ui.showToast(
              "The destinations changed while resolving conflicts. Nothing was applied.",
              null,
              "error",
            );
            return { ok: false };
          }
        }
      }

      const progressSheet = ui.openProgress({
        plan,
        onStop: () => {
          invoke("stop_plan", { planId: plan.planId }).catch(() => {});
        },
      });
      const { statuses, unlisten } = await listenProgress(plan, progressSheet);

      // The Plan Sheet already renders plan warnings beside the decisions.
      // When it never opened (a clean batch), a dropped duplicate or a
      // same-folder item would otherwise disappear without a trace; carry the
      // first warning into the batch's closing toast instead.
      const warnings = reviewed ? [] : plan.warnings ?? [];
      const warningNote =
        warnings.length > 0
          ? `${warnings[0]}${warnings.length > 1 ? ` (+${warnings.length - 1} more)` : ""}`
          : "";
      const closing = (message) =>
        warningNote ? `${message}. ${warningNote}` : message;

      let result;
      try {
        result = await invoke("apply_plan", {
          rootId: rootId(),
          planId: plan.planId,
          approval: "user",
        });
      } catch (error) {
        progressSheet.fail(friendlyError(error).message);
        return { ok: false, error };
      } finally {
        unlisten();
      }

      progressSheet.finish(result);
      // Progress events and the apply response share the IPC channel; give
      // the last events a beat to land before deriving the refresh mapping.
      await new Promise((resolve) => setTimeout(resolve, 30));
      const mapping = mappingFor(plan, result, statuses);
      await refreshAfter(mapping);

      if ((result.completed ?? 0) > 0) {
        if (result.undoToken && !request.noUndo) {
          undoStack.push({
            token: result.undoToken,
            request: finalRequest,
            label: request.label ?? "the last change",
            moves: mapping.moves,
          });
          while (undoStack.length > MAX_HISTORY) undoStack.shift();
          redoStack.length = 0;
        }
        if ((result.failed ?? 0) > 0) {
          ui.showToast(
            closing(
              `${result.completed} done, ${result.failed} failed. Open the progress list for details.`,
            ),
            null,
            "error",
          );
        } else if (request.trash) {
          ui.showToast(closing(request.label ?? "Moved items to Trash"), {
            label: "Reveal",
            onClick: () => revealTrash(request.trashParent),
          });
        } else if (result.undoToken && !request.noUndo) {
          ui.showToast(closing(request.label ?? "Done"), {
            label: "Undo",
            onClick: () => undo(),
          });
        } else {
          ui.showToast(closing(request.label ?? "Done"));
        }
      } else if (warningNote) {
        ui.showToast(warningNote);
      }
      return { ok: true, result, plan, request: finalRequest };
    } catch (error) {
      toastError(error);
      return { ok: false, error };
    } finally {
      busy = false;
      notifyHistory();
    }
  }

  /* ------------------------------------------------------------- commands */

  /**
   * Move or copy the current selection onto one folder.
   * @param {{ sources: string[], destination: string, copy: boolean }} options
   */
  async function moveSelection({ sources, destination, copy }) {
    const root = store.state.root;
    if (!root) return { ok: false };
    const paths = (sources ?? store.selectedPaths()).filter(
      (path) => path !== root.path,
    );
    if (paths.length === 0) return { ok: false };

    // Folder into its own descendant is blocked before planning.
    const descendant = paths.some(
      (path) =>
        store.nodeFor(path)?.kind === "folder" &&
        (destination === path || store.isDescendant(destination, path)),
    );
    if (descendant) {
      ui.showToast(
        "A folder can’t be moved into itself or one of its own folders.",
        null,
        "error",
      );
      return { ok: false };
    }

    const effective = paths.filter((path) => {
      const parent = store.parentOf(path);
      return copy || parent !== destination;
    });
    if (effective.length === 0) {
      ui.showToast("Those items are already in this folder.");
      return { ok: false };
    }

    const ops = effective.map((path) => ({
      kind: copy ? "copy" : "move",
      source: path,
      destinationDir: destination,
    }));
    const targetName = store.nodeFor(destination)?.name ?? baseName(destination);
    const verb = copy ? "Copied" : "Moved";
    const label = `${verb} ${plural(effective.length, "item")} to ${targetName}`;
    return runBatch({ kind: "ops", ops, label });
  }

  /** Drop a recorded external batch into a folder. */
  async function importBatch({ dropId, paths, destination, copy }) {
    if (!paths || paths.length === 0) return { ok: false };
    const items = paths.map((_, index) => ({ index }));
    const targetName = store.nodeFor(destination)?.name ?? baseName(destination);
    const verb = copy ? "Copied" : "Moved";
    return runBatch({
      kind: "import",
      import: {
        dropId,
        paths,
        destinationDir: destination,
        mode: copy ? "copy" : "move",
        items,
      },
      label: `${verb} ${plural(paths.length, "item")} to ${targetName}`,
    });
  }

  /** Rename one node inline. */
  async function rename(path, newName) {
    const node = store.nodeFor(path);
    if (!node) return { ok: false };
    if (newName === node.name) return { ok: true, unchanged: true };
    return runBatch({
      kind: "ops",
      ops: [{ kind: "rename", path, newName }],
      label: `Renamed “${node.name}” to “${newName}”`,
      inline: true,
    });
  }

  /** Create a folder inside `dir`. */
  async function createFolder(dir, name) {
    return runBatch({
      kind: "ops",
      ops: [{ kind: "mkdir", parentDir: dir, name }],
      label: `Created “${name}”`,
      inline: true,
    });
  }

  /** Duplicate every selected item beside itself, using Keep Both names. */
  async function copySelection() {
    const paths = store.selectedPaths().filter(
      (path) => path !== store.state.root?.path,
    );
    if (paths.length === 0) return { ok: false };
    const usedByDir = new Map();
    const ops = [];
    for (const path of paths) {
      const dir = parentPath(path);
      if (!dir) continue;
      const destination = joinPath(dir, baseName(path));
      const name = await availableName(destination, usedByDir);
      ops.push({
        kind: "copy",
        source: path,
        destinationDir: dir,
        destinationName: name,
      });
    }
    if (ops.length === 0) return { ok: false };
    return runBatch({
      kind: "ops",
      ops,
      label: `Duplicated ${plural(ops.length, "item")}`,
    });
  }

  /** Move the selection to a folder picked from Move To…. */
  async function moveSelectionTo(destination) {
    return moveSelection({
      sources: store.selectedPaths(),
      destination,
      copy: false,
    });
  }

  /** Move the selection to Trash, confirming folders and batches. */
  async function trashSelection() {
    const paths = store.selectedPaths().filter(
      (path) => path !== store.state.root?.path,
    );
    if (paths.length === 0) return { ok: false };
    const hasFolder = paths.some(
      (path) => store.nodeFor(path)?.kind === "folder",
    );
    if (paths.length > 1 || hasFolder) {
      const confirmed = await ui.showConfirmSheet({
        title: `Move ${plural(paths.length, "item")} to Trash?`,
        message:
          "Trash is not undoable. The items stay recoverable from the system Trash.",
        confirmLabel: "Move to Trash",
        destructive: true,
      });
      if (!confirmed) return { ok: false };
    }
    const firstParent = parentPath(paths[0]);
    return runBatch({
      kind: "ops",
      ops: paths.map((path) => ({ kind: "trash", path })),
      label: `Moved ${plural(paths.length, "item")} to Trash`,
      noUndo: true,
      trash: true,
      trashParent: firstParent,
    });
  }

  /** Undo the newest applied batch. */
  async function undo() {
    if (busy) {
      ui.showToast("Wait for the current batch to finish.", null, "error");
      return;
    }
    const entry = undoStack.pop();
    if (!entry) {
      notifyHistory();
      return;
    }
    busy = true;
    try {
      await invoke("undo", { rootId: rootId(), token: entry.token });
      redoStack.push(entry);
      await refreshAfter({
        moves: entry.moves.map((move) => ({ from: move.to, to: move.from })),
      });
      ui.showToast(`Undid ${entry.label}.`);
    } catch (error) {
      // The backend keeps a failed token while steps remain; keep the entry so
      // the user can retry.
      undoStack.push(entry);
      toastError(error);
      await refreshAfter({});
    } finally {
      busy = false;
      notifyHistory();
    }
  }

  /** Redo the newest undone batch by planning it again. */
  async function redo() {
    if (busy) {
      ui.showToast("Wait for the current batch to finish.", null, "error");
      return;
    }
    const entry = redoStack.pop();
    if (!entry) {
      notifyHistory();
      return;
    }
    const outcome = await runBatch({
      ...entry.request,
      rejectConflicts: true,
      fromRedo: true,
    });
    if (!outcome.ok) {
      redoStack.push(entry);
      notifyHistory();
    }
  }

  /**
   * Newest-first journal entries for the read-only Journal sheet.
   * @param {number} [limit]
   */
  function journal(limit = 200) {
    return invoke("journal_tail", { limit });
  }

  return {
    moveSelection,
    importBatch,
    rename,
    createFolder,
    copySelection,
    moveSelectionTo,
    trashSelection,
    undo,
    redo,
    journal,
    notifyHistory,
    resetHistory() {
      undoStack.length = 0;
      redoStack.length = 0;
      notifyHistory();
    },
    isBusy: () => busy,
  };
}
