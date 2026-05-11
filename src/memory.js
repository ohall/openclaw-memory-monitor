import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const SQLITE_SUFFIXES = new Set([".sqlite", ".sqlite3", ".db"]);
const TEXT_SUFFIXES = new Set([".txt", ".md", ".json", ".jsonl", ".yaml", ".yml", ".csv", ".log", ".env"]);
const VECTOR_HINTS = ["embedding", "vector", "vec", "embeddings", "vectors"];

export class MemoryAccessError extends Error {}

export class MemoryInspector {
  constructor(memoryDir) {
    this.memoryDir = resolve(memoryDir);
  }

  resolvePath(relPath) {
    const clean = String(relPath || "").replace(/^\/+/, "");
    const target = resolve(this.memoryDir, clean);
    const rel = relative(this.memoryDir, target);
    if (rel.startsWith("..") || rel === ".." || rel.includes(`..${sep}`)) {
      throw new MemoryAccessError("Path is outside the memory directory.");
    }
    return target;
  }

  listFiles() {
    return walkFiles(this.memoryDir).map((file) => {
      const suffix = extname(file).toLowerCase();
      const stat = statSync(file);
      return {
        path: relative(this.memoryDir, file).split(sep).join("/"),
        name: file.split(sep).at(-1),
        kind: fileKind(suffix),
        suffix,
        size: stat.size,
        modified: stat.mtimeMs
      };
    });
  }

  summary() {
    const files = this.listFiles();
    const databases = files.filter((file) => file.kind === "sqlite").map((file) => {
      try {
        return { ...file, schema: this.sqliteSchema(file.path), vectors: this.vectorSummary(file.path) };
      } catch (error) {
        return { ...file, error: error.message };
      }
    });
    return { memoryDir: this.memoryDir, files, databases };
  }

  readFile(relPath, limit = 200_000) {
    const file = this.resolvePath(relPath);
    const stat = statSync(file);
    const suffix = extname(file).toLowerCase();
    const raw = readFileSync(file).subarray(0, limit);
    const payload = {
      path: relative(this.memoryDir, file).split(sep).join("/"),
      name: file.split(sep).at(-1),
      size: stat.size,
      suffix,
      truncated: stat.size > limit
    };
    if (suffix === ".json" || TEXT_SUFFIXES.has(suffix)) {
      const text = raw.toString("utf8");
      payload.text = text;
      if (suffix === ".json") {
        try {
          payload.json = JSON.parse(text);
        } catch {
          payload.jsonError = "Invalid or truncated JSON.";
        }
      }
      return payload;
    }
    payload.hex = raw.subarray(0, 4096).toString("hex").match(/.{1,2}/g)?.join(" ") || "";
    payload.binaryPreviewBytes = Math.min(raw.length, 4096);
    return payload;
  }

  withDatabase(relPath, fn) {
    const file = this.resolvePath(relPath);
    if (!SQLITE_SUFFIXES.has(extname(file).toLowerCase())) {
      throw new MemoryAccessError("Not a SQLite database.");
    }
    const url = pathToFileURL(file);
    url.searchParams.set("mode", "ro");
    url.searchParams.set("immutable", "1");
    const db = new DatabaseSync(url.href);
    try {
      db.enableDefensive(true);
      db.exec("PRAGMA query_only = ON");
      return fn(db);
    } finally {
      db.close();
    }
  }

  sqliteSchema(relPath) {
    return this.withDatabase(relPath, (db) => {
      const objects = db.prepare(`
        SELECT name, type, sql
        FROM sqlite_master
        WHERE type IN ('table', 'view')
        ORDER BY type, name
      `).all().map((row) => {
        const columns = safe(() => db.prepare(`PRAGMA table_info(${quoteIdent(row.name)})`).all(), []);
        const rowCount = row.type === "table" && !isInternal(row.name)
          ? safe(() => db.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdent(row.name)}`).get().count, null)
          : null;
        return { ...row, columns, rowCount, internal: isInternal(row.name) };
      });
      return { path: relPath, objects };
    });
  }

  tableRows(relPath, table, { limit = 100, offset = 0, q = "" } = {}) {
    limit = Math.max(1, Math.min(Number(limit) || 100, 500));
    offset = Math.max(0, Number(offset) || 0);
    return this.withDatabase(relPath, (db) => {
      assertTable(db, table);
      const columns = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all().map((row) => row.name);
      const params = {};
      let where = "";
      if (q && columns.length > 0) {
        where = ` WHERE ${columns.map((col) => `CAST(${quoteIdent(col)} AS TEXT) LIKE $q`).join(" OR ")}`;
        params.$q = `%${q}%`;
      }
      const total = db.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdent(table)}${where}`).get(params).count;
      const rows = db.prepare(`SELECT rowid AS _rowid_, * FROM ${quoteIdent(table)}${where} LIMIT $limit OFFSET $offset`)
        .all({ ...params, $limit: limit, $offset: offset })
        .map(serializeRow);
      return { path: relPath, table, columns: ["_rowid_", ...columns], total, limit, offset, rows };
    });
  }

  vectorSummary(relPath) {
    const schema = this.sqliteSchema(relPath);
    return this.withDatabase(relPath, (db) => {
      const candidates = [];
      for (const obj of schema.objects) {
        if (obj.type !== "table") continue;
        for (const col of obj.columns || []) {
          if (!looksVectorish(obj.name, col.name, col.type, obj.sql || "")) continue;
          candidates.push({ table: obj.name, column: col.name, declaredType: col.type, ...this.sampleVectorColumn(db, obj.name, col.name) });
        }
      }
      return { path: relPath, candidates };
    });
  }

  vectorPoints(relPath, table, column, limit = 250) {
    limit = Math.max(1, Math.min(Number(limit) || 250, 1000));
    return this.withDatabase(relPath, (db) => {
      assertTable(db, table);
      const columns = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all().map((row) => row.name);
      if (!columns.includes(column)) throw new MemoryAccessError("Column not found.");
      const labels = ["id", "path", "key", "hash", "provider_key"].filter((col) => columns.includes(col));
      const selected = [`rowid AS _rowid_`, quoteIdent(column), ...labels.map(quoteIdent)];
      const rows = db.prepare(`SELECT ${selected.join(", ")} FROM ${quoteIdent(table)} LIMIT $limit`).all({ $limit: limit });
      const parsed = rows.flatMap((row) => {
        const vector = parseVector(row[column]);
        if (!vector) return [];
        return [{ rowid: row._rowid_, label: buildLabel(row, labels), dims: vector.length, norm: vectorNorm(vector), preview: vector.slice(0, 12), vector }];
      });
      const points = projectVectors(parsed).map(({ vector, ...point }) => point);
      return { path: relPath, table, column, points };
    });
  }

  sampleVectorColumn(db, table, column) {
    const rowCount = safe(() => db.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdent(table)}`).get().count, null);
    const sampleRows = safe(() => db.prepare(`SELECT rowid AS _rowid_, ${quoteIdent(column)} FROM ${quoteIdent(table)} LIMIT 20`).all(), []);
    const dimensions = new Set();
    const formats = {};
    const norms = [];
    for (const row of sampleRows) {
      const raw = row[column];
      formats[classifyVectorValue(raw)] = (formats[classifyVectorValue(raw)] || 0) + 1;
      const vector = parseVector(raw);
      if (vector) {
        dimensions.add(vector.length);
        norms.push(vectorNorm(vector));
      }
    }
    return {
      rowCount,
      sampled: sampleRows.length,
      parseable: norms.length,
      dimensions: [...dimensions].sort((a, b) => a - b),
      formats,
      normMin: norms.length ? Math.min(...norms) : null,
      normMax: norms.length ? Math.max(...norms) : null
    };
  }
}

function walkFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walkFiles(path);
    if (entry.isFile()) return [path];
    return [];
  }).sort();
}

function fileKind(suffix) {
  if (SQLITE_SUFFIXES.has(suffix)) return "sqlite";
  if (suffix === ".json") return "json";
  if (TEXT_SUFFIXES.has(suffix)) return "text";
  return "binary";
}

function quoteIdent(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function isInternal(name) {
  return name.startsWith("sqlite_") || name.includes("_fts_") || name.includes("_vec_");
}

function assertTable(db, table) {
  const row = db.prepare("SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?").get(table);
  if (!row) throw new MemoryAccessError("Table not found.");
}

function serializeRow(row) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => {
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
      const buf = Buffer.from(value);
      return [key, { type: "blob", bytes: buf.length, hex: buf.subarray(0, 64).toString("hex").match(/.{1,2}/g)?.join(" ") || "" }];
    }
    return [key, value];
  }));
}

function looksVectorish(table, column, type, sql) {
  const columnHaystack = `${column} ${type || ""}`.toLowerCase();
  if (VECTOR_HINTS.some((hint) => columnHaystack.includes(hint))) return true;
  if (columnHaystack.includes("float[")) return true;
  const tableHaystack = `${table} ${sql || ""}`.toLowerCase();
  return tableHaystack.includes("vec0") && VECTOR_HINTS.some((hint) => column.toLowerCase().includes(hint));
}

function classifyVectorValue(value) {
  if (value == null) return "null";
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return "blob";
  if (typeof value === "string") {
    const stripped = value.trim();
    if (stripped.startsWith("[")) return "json-array";
    if (stripped.includes(",")) return "csv-numbers";
    return "text";
  }
  return typeof value;
}

export function parseVector(value) {
  if (value == null) return null;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return parseBlobVector(Buffer.from(value));
  if (typeof value !== "string") return null;
  const stripped = value.trim();
  if (!stripped) return null;
  if (stripped.startsWith("[")) {
    try {
      return numericList(JSON.parse(stripped));
    } catch {
      return null;
    }
  }
  if (stripped.includes(",")) return numericList(stripped.split(","));
  return null;
}

function parseBlobVector(buf) {
  if (!buf.length) return null;
  if (buf.length % 4 === 0 && buf.length / 4 <= 8192) {
    const out = [];
    for (let i = 0; i < buf.length; i += 4) out.push(buf.readFloatLE(i));
    return out;
  }
  if (buf.length % 8 === 0 && buf.length / 8 <= 8192) {
    const out = [];
    for (let i = 0; i < buf.length; i += 8) out.push(buf.readDoubleLE(i));
    return out;
  }
  return null;
}

function numericList(items) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const values = items.map(Number);
  return values.every(Number.isFinite) ? values : null;
}

function vectorNorm(vector) {
  return Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
}

function buildLabel(row, columns) {
  const parts = columns.slice(0, 2).map((col) => row[col]).filter((value) => value != null).map(String);
  return parts.join(" / ") || `row ${row._rowid_}`;
}

function projectVectors(items) {
  if (!items.length) return [];
  const dims = Math.max(...items.map((item) => item.dims));
  const rng = mulberry32(hashNumber(String(dims)));
  const wx = Array.from({ length: dims }, () => rng() * 2 - 1);
  const wy = Array.from({ length: dims }, () => rng() * 2 - 1);
  const points = items.map((item) => ({ ...item, x: dot(item.vector, wx), y: dot(item.vector, wy) }));
  normalizePoints(points);
  return points;
}

function dot(vector, weights) {
  return vector.reduce((sum, value, index) => sum + value * weights[index], 0);
}

function normalizePoints(points) {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const spanX = Math.max(maxX - minX, 1e-9);
  const spanY = Math.max(maxY - minY, 1e-9);
  for (const point of points) {
    point.x = ((point.x - minX) / spanX) * 2 - 1;
    point.y = ((point.y - minY) / spanY) * 2 - 1;
  }
}

function hashNumber(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed) {
  return function next() {
    let t = seed += 0x6D2B79F5;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function safe(fn, fallback) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}
