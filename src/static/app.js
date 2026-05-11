const state = {
  summary: null,
  activeDb: null,
  activeTable: null,
  activeVector: null,
  tableOffset: 0,
  tableLimit: 100
};

const $ = (id) => document.getElementById(id);

async function api(path, params = {}) {
  const url = new URL(path, window.location.origin);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, value);
  }
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

async function load() {
  state.summary = await api("/api/summary");
  state.activeDb = state.summary.databases[0]?.path || null;
  $("memory-dir").textContent = state.summary.memoryDir;
  renderFiles();
  renderOverview();
  await renderTables();
  await renderVectors();
}

function renderFiles() {
  $("file-list").innerHTML = "";
  for (const file of state.summary.files) {
    const button = document.createElement("button");
    button.className = "file";
    button.innerHTML = `${escapeHtml(file.path)}<small>${file.kind} · ${formatBytes(file.size)}</small>`;
    button.onclick = async () => {
      if (file.kind === "sqlite") {
        state.activeDb = file.path;
        setView("tables");
        await renderTables();
        await renderVectors();
      } else {
        setView("reader");
        await readFile(file.path);
      }
    };
    $("file-list").append(button);
  }
}

function renderOverview() {
  const files = state.summary.files;
  const dbs = state.summary.databases;
  const vectors = dbs.reduce((sum, db) => sum + (db.vectors?.candidates?.length || 0), 0);
  $("cards").innerHTML = [
    card("Files", files.length),
    card("SQLite DBs", dbs.length),
    card("Tables", dbs.reduce((sum, db) => sum + (db.schema?.objects?.filter((o) => o.type === "table").length || 0), 0)),
    card("Vector Columns", vectors)
  ].join("");

  $("database-list").innerHTML = "";
  for (const db of dbs) {
    const button = document.createElement("button");
    button.className = "db-item";
    const tables = db.schema?.objects?.filter((o) => o.type === "table").length || 0;
    const vectorCount = db.vectors?.candidates?.length || 0;
    button.innerHTML = `${escapeHtml(db.path)}<small>${tables} tables · ${vectorCount} vector candidates · ${formatBytes(db.size)}</small>`;
    button.onclick = async () => {
      state.activeDb = db.path;
      setView("tables");
      await renderTables();
      await renderVectors();
    };
    $("database-list").append(button);
  }
}

function card(label, value) {
  return `<div class="card"><strong>${value}</strong><span class="muted">${label}</span></div>`;
}

async function renderTables() {
  $("table-list").innerHTML = "";
  if (!state.activeDb) return;
  const schema = await api("/api/db/schema", { db: state.activeDb });
  const tables = schema.objects.filter((obj) => obj.type === "table");
  state.activeTable ||= tables.find((table) => !table.internal)?.name || tables[0]?.name;
  for (const table of tables) {
    const button = document.createElement("button");
    button.className = "table-item";
    if (table.name === state.activeTable) button.classList.add("active");
    button.innerHTML = `${escapeHtml(table.name)}<small>${table.rowCount ?? "?"} rows · ${table.columns.length} cols${table.internal ? " · internal" : ""}</small>`;
    button.onclick = async () => {
      state.activeTable = table.name;
      state.tableOffset = 0;
      await loadTableRows();
      await renderTables();
    };
    $("table-list").append(button);
  }
  await loadTableRows();
}

async function loadTableRows() {
  if (!state.activeDb || !state.activeTable) return;
  try {
    const rows = await api("/api/db/table", {
      db: state.activeDb,
      table: state.activeTable,
      limit: state.tableLimit,
      offset: state.tableOffset,
      q: $("table-search").value
    });
    $("active-title").textContent = state.activeDb;
    $("active-subtitle").textContent = state.activeTable;
    $("table-meta").textContent = `${rows.total} rows · showing ${rows.offset + 1}-${Math.min(rows.offset + rows.rows.length, rows.total)}`;
    renderTable(rows);
  } catch (error) {
    $("table-wrap").innerHTML = `<div class="panel error">${escapeHtml(error.message)}</div>`;
  }
}

function renderTable(data) {
  const head = `<tr>${data.columns.map((col) => `<th>${escapeHtml(col)}</th>`).join("")}</tr>`;
  const body = data.rows.map((row) => `<tr>${data.columns.map((col) => `<td>${formatCell(row[col])}</td>`).join("")}</tr>`).join("");
  $("table-wrap").innerHTML = `<table><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

async function renderVectors() {
  $("vector-list").innerHTML = "";
  if (!state.activeDb) return;
  const vectors = await api("/api/db/vectors", { db: state.activeDb });
  for (const candidate of vectors.candidates) {
    const button = document.createElement("button");
    button.className = "vector-item";
    button.innerHTML = `${escapeHtml(candidate.table)}.${escapeHtml(candidate.column)}<small>${candidate.parseable}/${candidate.sampled} parseable · dims ${candidate.dimensions.join(", ") || "?"}</small>`;
    button.onclick = async () => {
      state.activeVector = candidate;
      await drawVector(candidate);
    };
    $("vector-list").append(button);
  }
  if (!state.activeVector && vectors.candidates[0]) {
    state.activeVector = vectors.candidates[0];
    await drawVector(state.activeVector);
  }
}

async function drawVector(candidate) {
  const data = await api("/api/db/vector-points", {
    db: state.activeDb,
    table: candidate.table,
    column: candidate.column,
    limit: 500
  });
  const canvas = $("vector-canvas");
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = "#d9dee7";
  ctx.strokeRect(0, 0, canvas.width, canvas.height);
  for (const point of data.points) {
    const x = ((point.x + 1) / 2) * (canvas.width - 40) + 20;
    const y = ((1 - point.y) / 2) * (canvas.height - 40) + 20;
    ctx.beginPath();
    ctx.fillStyle = "#1b6f8f";
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  $("vector-meta").textContent = `${candidate.table}.${candidate.column} · ${data.points.length} projected points`;
}

async function readFile(path) {
  const file = await api("/api/file", { path });
  $("active-title").textContent = path;
  $("active-subtitle").textContent = `${formatBytes(file.size)}${file.truncated ? " · truncated" : ""}`;
  if (file.json) {
    $("reader-content").textContent = JSON.stringify(file.json, null, 2);
  } else {
    $("reader-content").textContent = file.text || file.hex || "";
  }
}

function setView(name) {
  document.querySelectorAll(".view").forEach((view) => view.classList.toggle("active", view.id === name));
  document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.view === name));
}

function formatCell(value) {
  if (value == null) return "";
  if (typeof value === "object") return `<code>${escapeHtml(JSON.stringify(value))}</code>`;
  const text = String(value);
  return escapeHtml(text.length > 500 ? `${text.slice(0, 500)}...` : text);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char]));
}

document.querySelectorAll(".tab").forEach((tab) => tab.addEventListener("click", () => setView(tab.dataset.view)));
$("refresh").onclick = load;
$("table-search").oninput = () => {
  state.tableOffset = 0;
  loadTableRows();
};
$("table-prev").onclick = () => {
  state.tableOffset = Math.max(0, state.tableOffset - state.tableLimit);
  loadTableRows();
};
$("table-next").onclick = () => {
  state.tableOffset += state.tableLimit;
  loadTableRows();
};

load().catch((error) => {
  $("active-title").textContent = "Failed to load memory";
  $("active-subtitle").innerHTML = `<span class="error">${escapeHtml(error.message)}</span>`;
});
