import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { LocalStore, type StoredDraft } from "../src/host/store";

test("formula draft and its target survive store reload without touching unrelated Chinese draft", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bls-formula-store-"));
  const store = new LocalStore(directory);
  await store.load();
  const base: StoredDraft = {
    uri: "file:///synthetic/paper.tex", id: "formula-block", kind: "paragraph",
    source: "Test $x$.", sourceStart: 0, sourceEnd: 9, baseHash: "block-hash",
    baseDocumentHash: "doc-hash", baseChinese: "测试[[LOCK_a1]]。", text: "x+y",
    revision: 2, savedAt: Date.now(), operationType: "formula", formulaId: "a1",
  };
  const other: StoredDraft = { ...base, id: "another-block", operationType: "revise",
    formulaId: undefined, text: "无关中文草稿", revision: 8 };
  store.putDraft(other);
  store.putDraft(base);
  store.putOperation({ id: "op-1", uri: base.uri, blockId: base.id, baseHash: base.baseHash,
    revision: base.revision, beforeHash: "before", afterHash: "after", status: "pending", savedAt: Date.now() });
  await store.save();
  await store.flush();
  const loaded = new LocalStore(directory);
  await loaded.load();
  assert.deepEqual(loaded.draft(base.uri, base.id), base);
  assert.deepEqual(loaded.draft(other.uri, other.id), JSON.parse(JSON.stringify(other)));
  assert.equal(loaded.operation("op-1")?.status, "pending");
  loaded.deleteDraft(base.uri, base.id);
  await loaded.save();
  const again = new LocalStore(directory);
  await again.load();
  assert.equal(again.draft(base.uri, base.id), undefined);
  assert.deepEqual(again.draft(other.uri, other.id), JSON.parse(JSON.stringify(other)));
  assert.equal(again.operation("op-1")?.revision, base.revision);
});
