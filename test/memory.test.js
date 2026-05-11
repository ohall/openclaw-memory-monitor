import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MemoryAccessError, MemoryInspector, parseVector } from "../src/memory.js";

test("parses JSON embeddings", () => {
  assert.deepEqual(parseVector("[1, 2.5, -3]"), [1, 2.5, -3]);
});

test("rejects path traversal", () => {
  const dir = mkdtempSync(join(tmpdir(), "oc-memory-"));
  try {
    const inspector = new MemoryInspector(dir);
    assert.throws(() => inspector.resolvePath("../outside"), MemoryAccessError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reads sqlite schema and vector samples", () => {
  const dir = mkdtempSync(join(tmpdir(), "oc-memory-"));
  try {
    const dbPath = join(dir, "main.sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE chunks (id TEXT PRIMARY KEY, text TEXT, embedding TEXT)");
    db.prepare("INSERT INTO chunks (id, text, embedding) VALUES (?, ?, ?)").run("a", "hello", "[0.1,0.2,0.3]");
    db.close();

    const inspector = new MemoryInspector(dir);
    const schema = inspector.sqliteSchema("main.sqlite");
    assert.equal(schema.objects[0].name, "chunks");
    const vectors = inspector.vectorSummary("main.sqlite");
    assert.equal(vectors.candidates[0].column, "embedding");
    const points = inspector.vectorPoints("main.sqlite", "chunks", "embedding");
    assert.equal(points.points.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
