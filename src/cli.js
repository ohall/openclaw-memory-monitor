import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { MemoryInspector } from "./memory.js";
import { serve } from "./server.js";

const DEFAULT_PORT = 8765;

export async function main(argv = []) {
  const args = parseArgs(argv);
  if (args.help) {
    printHelp();
    return;
  }

  const memoryDir = resolve(expandHome(args.memoryDir || "~/.openclaw/memory"));
  if (!existsSync(memoryDir) || !statSync(memoryDir).isDirectory()) {
    throw new Error(`Memory directory not found: ${memoryDir}`);
  }

  if (args.command === "snapshot") {
    const inspector = new MemoryInspector(memoryDir);
    console.log(JSON.stringify(inspector.summary(), null, 2));
    return;
  }

  const host = args.host || "127.0.0.1";
  const port = Number(args.port || DEFAULT_PORT);
  console.log(`OpenClaw Memory Monitor serving ${memoryDir}`);
  console.log(`http://${host}:${port}`);
  await serve({ memoryDir, host, port });
}

function parseArgs(argv) {
  const out = { command: "serve" };
  const rest = [...argv];
  if (rest[0] === "snapshot") {
    out.command = "snapshot";
    rest.shift();
  }
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--memory-dir") out.memoryDir = rest[++i];
    else if (arg === "--host") out.host = rest[++i];
    else if (arg === "--port") out.port = rest[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

function expandHome(value) {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return `${homedir()}${value.slice(1)}`;
  return value;
}

function printHelp() {
  console.log(`OpenClaw Memory Monitor

Usage:
  openclaw-memory-monitor [--memory-dir DIR] [--host HOST] [--port PORT]
  openclaw-memory-monitor snapshot [--memory-dir DIR]

Options:
  --memory-dir DIR   OpenClaw memory directory. Defaults to ~/.openclaw/memory
  --host HOST        Host to bind. Defaults to 127.0.0.1
  --port PORT        Port to bind. Defaults to 8765
  -h, --help         Show this help
`);
}
