import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { readMigrationNames } from "./migration-plan.mjs";

const [leftPath, rightPath, thirdPath] = process.argv.slice(2).filter((value) => !value.startsWith("--"));
if (!leftPath || !rightPath) throw new Error("Usage: node scripts/compare-schema-snapshots.mjs <dev.sql|db> <production.sql|db> [fresh.db]");

function normalize(sql) {
  return String(sql ?? "")
    .replace(/\s+/g, " ")
    .replace(/\s*([(),])\s*/g, "$1")
    .toLowerCase()
    .trim();
}

function openDatabase(path) {
  if (!existsSync(path)) throw new Error(`Schema input does not exist: ${path}`);
  const isFile = [".sqlite", ".db"].includes(extname(path).toLowerCase());
  const db = new DatabaseSync(isFile ? path : ":memory:");
  db.exec("PRAGMA foreign_keys=OFF");
  if (!isFile) db.exec(readFileSync(path, "utf8")
    .replace(/CREATE TABLE IF NOT EXISTS\s+sqlite_sequence\(name,seq\);\s*/g, "")
    .replace(/DELETE FROM sqlite_sequence;\s*/g, "")
    .replace(/INSERT INTO sqlite_sequence\s+VALUES\([^;]+\);\s*/g, ""));
  return db;
}

function objects(path, applyPending = false) {
  const db = openDatabase(path);
  if (applyPending) {
    const applied = new Set(db.prepare("SELECT name FROM d1_migrations").all().map((row) => row.name));
    for (const file of readMigrationNames()) {
      if (applied.has(file)) continue;
      db.exec("BEGIN");
      for (const statement of readFileSync(resolve("packages", "database", "migrations", file), "utf8").split(/--> statement-breakpoint/g)) {
        const sql = statement.trim();
        if (sql) db.exec(sql);
      }
      db.exec("COMMIT");
      db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(file);
    }
  }
  const rows = db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name <> '_cf_KV' ORDER BY type,name").all();
  const tables = {};
  for (const { name: table } of rows.filter((row) => row.type === "table")) {
    const quote = `\"${String(table).replaceAll('"', '""')}\"`;
    tables[table] = {
      columns: db.prepare(`PRAGMA table_info(${quote})`).all(),
      foreignKeys: db.prepare(`PRAGMA foreign_key_list(${quote})`).all(),
      indexes: db.prepare(`PRAGMA index_list(${quote})`).all().map((index) => ({
        ...index,
        columns: db.prepare(`PRAGMA index_info(\"${String(index.name).replaceAll('"', '""')}\")`).all(),
      })),
    };
  }
  db.close();
  return { rows, tables };
}

function compare(left, right) {
  const leftObjects = new Map(left.rows.map((row) => [`${row.type}:${row.name}`, normalize(row.sql)]));
  const rightObjects = new Map(right.rows.map((row) => [`${row.type}:${row.name}`, normalize(row.sql)]));
  const tableStructureDifferences = [];
  for (const table of new Set([...Object.keys(left.tables), ...Object.keys(right.tables)])) {
    if (JSON.stringify(left.tables[table] ?? null) !== JSON.stringify(right.tables[table] ?? null)) tableStructureDifferences.push(table);
  }
  const definitionDifferences = [...leftObjects.keys()].filter((key) => rightObjects.has(key) && leftObjects.get(key) !== rightObjects.get(key));
  const leftRaw = new Map(left.rows.map((row) => [`${row.type}:${row.name}`, row.sql ?? null]));
  const rightRaw = new Map(right.rows.map((row) => [`${row.type}:${row.name}`, row.sql ?? null]));
  return {
    leftObjectCount: left.rows.length,
    rightObjectCount: right.rows.length,
    missingFromRight: [...leftObjects.keys()].filter((key) => !rightObjects.has(key)),
    extraInRight: [...rightObjects.keys()].filter((key) => !leftObjects.has(key)),
    definitionDifferences,
    definitionDetails: definitionDifferences.map((key) => ({ object: key, left: leftRaw.get(key), right: rightRaw.get(key) })),
    tableStructureDifferences,
  };
}

const inputs = [
  { label: "development", path: leftPath, applyPending: false },
  { label: "production-after-pending", path: rightPath, applyPending: true },
];
if (thirdPath) inputs.push({ label: "fresh-all-repository-migrations", path: thirdPath, applyPending: false });
const snapshots = Object.fromEntries(inputs.map((input) => [input.label, objects(input.path, input.applyPending)]));
const comparisons = {};
for (let index = 0; index < inputs.length; index += 1) {
  for (let next = index + 1; next < inputs.length; next += 1) comparisons[`${inputs[index].label} vs ${inputs[next].label}`] = compare(snapshots[inputs[index].label], snapshots[inputs[next].label]);
}
console.log(JSON.stringify({ inputs, comparisons }, null, 2));
