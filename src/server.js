import { createServer } from "node:http";
import { readFileSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryInspector, MemoryAccessError } from "./memory.js";

const ROOT = dirname(fileURLToPath(import.meta.url));
const STATIC_ROOT = resolve(ROOT, "static");

export async function serve({ memoryDir, host = "127.0.0.1", port = 8765 }) {
  const inspector = new MemoryInspector(memoryDir);
  const server = createServer((request, response) => {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      handleApi(inspector, url, response);
      return;
    }
    serveStatic(url.pathname, response);
  });

  await new Promise((resolveListen) => server.listen(port, host, resolveListen));
  await new Promise((resolveClose) => {
    process.on("SIGINT", () => server.close(resolveClose));
    process.on("SIGTERM", () => server.close(resolveClose));
  });
}

function handleApi(inspector, url, response) {
  try {
    const q = url.searchParams;
    if (url.pathname === "/api/summary") return writeJson(response, inspector.summary());
    if (url.pathname === "/api/files") return writeJson(response, { files: inspector.listFiles() });
    if (url.pathname === "/api/file") return writeJson(response, inspector.readFile(required(q, "path"), intArg(q, "limit", 200000)));
    if (url.pathname === "/api/db/schema") return writeJson(response, inspector.sqliteSchema(required(q, "db")));
    if (url.pathname === "/api/db/table") {
      return writeJson(response, inspector.tableRows(required(q, "db"), required(q, "table"), {
        limit: intArg(q, "limit", 100),
        offset: intArg(q, "offset", 0),
        q: q.get("q") || ""
      }));
    }
    if (url.pathname === "/api/db/vectors") return writeJson(response, inspector.vectorSummary(required(q, "db")));
    if (url.pathname === "/api/db/vector-points") {
      return writeJson(response, inspector.vectorPoints(required(q, "db"), required(q, "table"), required(q, "column"), intArg(q, "limit", 250)));
    }
    writeJson(response, { error: "Not found." }, 404);
  } catch (error) {
    const status = error instanceof MemoryAccessError || error instanceof TypeError ? 400 : 500;
    writeJson(response, { error: error.message }, status);
  }
}

function serveStatic(pathname, response) {
  const clean = normalize(pathname === "/" ? "/index.html" : pathname).replace(/^\/+/, "");
  const target = resolve(STATIC_ROOT, clean);
  if (!target.startsWith(STATIC_ROOT)) return notFound(response);
  try {
    if (!statSync(target).isFile()) return notFound(response);
    const body = readFileSync(target);
    response.writeHead(200, { "content-type": contentType(extname(target)), "cache-control": "no-store" });
    response.end(body);
  } catch {
    notFound(response);
  }
}

function writeJson(response, payload, status = 200) {
  const body = JSON.stringify(payload, null, 2);
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(body);
}

function notFound(response) {
  response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  response.end("Not found");
}

function contentType(ext) {
  if (ext === ".html") return "text/html; charset=utf-8";
  if (ext === ".css") return "text/css; charset=utf-8";
  if (ext === ".js") return "application/javascript; charset=utf-8";
  return "application/octet-stream";
}

function required(params, key) {
  const value = params.get(key);
  if (!value) throw new TypeError(`Missing required query parameter: ${key}`);
  return value;
}

function intArg(params, key, fallback) {
  const value = Number(params.get(key) || fallback);
  return Number.isFinite(value) ? value : fallback;
}
