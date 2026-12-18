import type { Context } from "hono";
import type { AppBindings, Env } from "../types";

export type RequestPerformance = {
  startedAt: number;
  phases: Record<string, { count: number; totalMs: number }>;
  d1: { count: number; totalMs: number; queries: Record<string, { count: number; totalMs: number }> };
  durableObjects: { count: number; totalMs: number };
};

const baseDatabaseByProxy = new WeakMap<object, D1Database>();
const baseStatementByProxy = new WeakMap<object, D1PreparedStatement>();

function enabled(env: Pick<Env, "PERFORMANCE_INSTRUMENTATION">) {
  return env.PERFORMANCE_INSTRUMENTATION === "true";
}

export function startRequestPerformance(env: Pick<Env, "PERFORMANCE_INSTRUMENTATION">): RequestPerformance | undefined {
  if (!enabled(env)) return undefined;
  return { startedAt: performance.now(), phases: {}, d1: { count: 0, totalMs: 0, queries: {} }, durableObjects: { count: 0, totalMs: 0 } };
}

export function getRequestPerformance(context: Context<AppBindings>) {
  return context.get("performance");
}

export async function measurePerformancePhase<T>(performanceState: RequestPerformance | undefined, name: string, work: () => Promise<T>): Promise<T> {
  if (!performanceState) return work();
  const startedAt = performance.now();
  try {
    return await work();
  } finally {
    const phase = performanceState.phases[name] ?? { count: 0, totalMs: 0 };
    phase.count += 1;
    phase.totalMs += performance.now() - startedAt;
    performanceState.phases[name] = phase;
  }
}

export async function measureDurableObject<T>(performanceState: RequestPerformance | undefined, work: () => Promise<T>): Promise<T> {
  if (!performanceState) return work();
  performanceState.durableObjects.count += 1;
  const startedAt = performance.now();
  try {
    return await work();
  } finally {
    performanceState.durableObjects.totalMs += performance.now() - startedAt;
  }
}

function queryIdentifier(sql: string) {
  const normalized = sql.replace(/\s+/g, " ").trim().toLowerCase();
  const operation = normalized.match(/^(select|insert|update|delete|pragma|with)/)?.[1] ?? "other";
  const tables = [...normalized.matchAll(/\b(?:from|join|into|update)\s+([a-z_][a-z0-9_]*)/g)]
    .map((match) => match[1])
    .filter((table, index, values) => values.indexOf(table) === index)
    .slice(0, 4);
  return `${operation}:${tables.join(",") || "statement"}`;
}

function recordQuery(performanceState: RequestPerformance, identifier: string, elapsedMs: number) {
  performanceState.d1.count += 1;
  performanceState.d1.totalMs += elapsedMs;
  const query = performanceState.d1.queries[identifier] ?? { count: 0, totalMs: 0 };
  query.count += 1;
  query.totalMs += elapsedMs;
  performanceState.d1.queries[identifier] = query;
}

function wrapPreparedStatement(statement: D1PreparedStatement, performanceState: RequestPerformance, identifier: string): D1PreparedStatement {
  const proxy = new Proxy(statement, {
    get(target, property, receiver) {
      if (property === "bind") {
        return (...values: unknown[]) => wrapPreparedStatement(target.bind(...values), performanceState, identifier);
      }
      if (property === "run" || property === "all" || property === "first" || property === "raw") {
        return async (...args: unknown[]) => {
          const startedAt = performance.now();
          try {
            return await (target[property] as (...input: unknown[]) => Promise<unknown>)(...args);
          } finally {
            recordQuery(performanceState, identifier, performance.now() - startedAt);
          }
        };
      }
      return Reflect.get(target, property, receiver);
    },
  });
  baseStatementByProxy.set(proxy, statement);
  return proxy;
}

export function instrumentDatabase(db: D1Database, performanceState: RequestPerformance | undefined): D1Database {
  if (!performanceState) return db;
  const proxy = new Proxy(db, {
    get(target, property, receiver) {
      if (property === "prepare") {
        return (query: string) => wrapPreparedStatement(target.prepare(query), performanceState, queryIdentifier(query));
      }
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          const startedAt = performance.now();
          try {
            return await target.batch(statements.map((statement) => baseStatementByProxy.get(statement as unknown as object) ?? statement));
          } finally {
            const elapsedMs = performance.now() - startedAt;
            performanceState.d1.count += statements.length;
            performanceState.d1.totalMs += elapsedMs;
            const query = performanceState.d1.queries["batch"] ?? { count: 0, totalMs: 0 };
            query.count += statements.length;
            query.totalMs += elapsedMs;
            performanceState.d1.queries.batch = query;
          }
        };
      }
      return Reflect.get(target, property, receiver);
    },
  });
  baseDatabaseByProxy.set(proxy, db);
  return proxy;
}

export function unwrapInstrumentedDatabase(db: D1Database) {
  return baseDatabaseByProxy.get(db as unknown as object) ?? db;
}

export function finishRequestPerformance(context: Context<AppBindings>, state: RequestPerformance | undefined, status: number) {
  if (!state) return;
  const phases = Object.fromEntries(Object.entries(state.phases).map(([name, phase]) => [name, {
    count: phase.count,
    ms: Math.round(phase.totalMs * 100) / 100,
  }]));
  console.log(JSON.stringify({
    event: "erp_request_performance",
    method: context.req.method,
    path: context.req.path.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ":id").replace(/\d+/g, ":id"),
    status,
    totalMs: Math.round((performance.now() - state.startedAt) * 100) / 100,
    phases,
    d1: {
      count: state.d1.count,
      ms: Math.round(state.d1.totalMs * 100) / 100,
      queries: Object.fromEntries(Object.entries(state.d1.queries).map(([id, query]) => [id, {
        count: query.count,
        ms: Math.round(query.totalMs * 100) / 100,
      }])),
    },
    durableObjects: { count: state.durableObjects.count, ms: Math.round(state.durableObjects.totalMs * 100) / 100 },
  }));
}
