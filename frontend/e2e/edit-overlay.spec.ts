import { expect, test } from "@playwright/test";
import { foldEffectiveOperations, importTrackEdits } from "../src/lib/editOverlay";

test("append-only undo and redo fold restores the whole edit group", () => {
  const operations = [
    { opId: "chord-1", groupId: "edit-group", type: "chord.set", createdAt: "1", payload: { symbol: "C" } },
    { opId: "tab-1", groupId: "edit-group", type: "tab.set", createdAt: "2", payload: { note: null } },
    { opId: "undo-1", groupId: "history-1", type: "history.undo", createdAt: "3", payload: { targetGroupId: "edit-group" } },
    { opId: "redo-1", groupId: "history-2", type: "history.redo", createdAt: "4", payload: { targetUndoOpId: "undo-1" } },
  ] as const;

  expect(foldEffectiveOperations([...operations] as never).map((operation) => operation.opId))
    .toEqual(["chord-1", "tab-1"]);
  expect(foldEffectiveOperations([...operations.slice(0, 3)] as never)).toEqual([]);
});

test("edit import rejects a mismatched audio hash", async () => {
  const file = JSON.stringify({ schemaVersion: 1, audioHash: "b".repeat(64), revision: 0, operations: [] });
  await expect(importTrackEdits(file, "a".repeat(64))).rejects.toThrow("does not match this track");
});

test("two browser tabs append without clobbering the shared edit record", async ({ browser }) => {
  const context = await browser.newContext();
  const first = await context.newPage();
  const second = await context.newPage();
  await Promise.all([first.goto("/studio/demo"), second.goto("/studio/demo")]);

  const appendInTransaction = async (page: typeof first, opId: string) => page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("chord-xray-edit-overlay", 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("tracks")) request.result.createObjectStore("tracks", { keyPath: "audioHash" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("tracks", "readwrite");
      const store = tx.objectStore("tracks");
      const request = store.get("two-tab-track");
      request.onsuccess = () => {
        const current = request.result ?? { schemaVersion: 1, audioHash: "two-tab-track", revision: 0, operations: [], legacyUnapplied: [] };
        current.operations.push({ opId: id, groupId: id, type: "loop.set", createdAt: new Date().toISOString(),
          anchor: { startSec: 1, endSec: 2, toleranceBeats: .5 }, payload: { startSec: 1, endSec: 2, enabled: true } });
        current.revision += 1;
        store.put(current);
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, opId);

  await Promise.all([appendInTransaction(first, "tab-a"), appendInTransaction(second, "tab-b")]);
  const record = await first.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("chord-xray-edit-overlay", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const value = await new Promise<any>((resolve, reject) => {
      const tx = db.transaction("tracks", "readonly");
      const request = tx.objectStore("tracks").get("two-tab-track");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return value;
  });
  expect(record.revision).toBe(2);
  expect(record.operations.map((operation: { opId: string }) => operation.opId).sort()).toEqual(["tab-a", "tab-b"]);
  await context.close();
});
