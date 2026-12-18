import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const MIGRATION_NAME = /^\d+_[a-z0-9_]+\.sql$/;

export function readMigrationNames(migrationsDir = resolve("packages", "database", "migrations")) {
  return readdirSync(migrationsDir)
    .filter((name) => MIGRATION_NAME.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

export function numericPrefix(name) {
  return Number(name.slice(0, name.indexOf("_")));
}

export function duplicatePrefixes(names) {
  const groups = new Map();
  for (const name of names) {
    const prefix = numericPrefix(name);
    const group = groups.get(prefix) ?? [];
    group.push(name);
    groups.set(prefix, group);
  }
  return [...groups.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([prefix, namesForPrefix]) => ({ prefix, names: namesForPrefix }));
}

export function getMigrationPlan({ localNames, appliedNames }) {
  const localSet = new Set(localNames);
  const applied = [...new Set(appliedNames)];
  const unknownApplied = applied.filter((name) => !localSet.has(name));
  const pending = localNames.filter((name) => !new Set(applied).has(name));
  return {
    localCount: localNames.length,
    appliedCount: applied.length,
    pending,
    unknownApplied,
    duplicatePrefixes: duplicatePrefixes(localNames),
  };
}

export function readJournalTags(journalPath = resolve("packages/database/migrations/meta/_journal.json")) {
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  return (journal.entries ?? []).map((entry) => `${entry.tag}.sql`);
}

export function validateMigrationPlan(plan) {
  const errors = [];
  if (plan.unknownApplied.length) {
    errors.push(`Applied migrations are missing from the repository: ${plan.unknownApplied.join(", ")}`);
  }
  if (plan.duplicatePrefixes.length) {
    errors.push(`Duplicate migration prefixes require explicit review: ${plan.duplicatePrefixes.map((group) => `${group.prefix} (${group.names.join(", ")})`).join("; ")}`);
  }
  return errors;
}
