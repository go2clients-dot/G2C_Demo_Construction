import { describe, expect, it } from "vitest";
import { instrumentDatabase, startRequestPerformance } from "./performance-instrumentation";

function fakeDatabase() {
  return {
    prepare(sql: string) {
      const statement = {
        bind(..._values: unknown[]) { return statement; },
        async first() { await Promise.resolve(); return { ok: true }; },
        async run() { await Promise.resolve(); return { meta: { changes: 1 } }; },
      };
      void sql;
      return statement;
    },
    async batch(_statements: unknown[]) { await Promise.resolve(); return []; },
  } as unknown as D1Database;
}

describe("request performance instrumentation", () => {
  it("keeps overlapping request counters and database proxies isolated", async () => {
    const database = fakeDatabase();
    const first = startRequestPerformance({ PERFORMANCE_INSTRUMENTATION: "true" })!;
    const second = startRequestPerformance({ PERFORMANCE_INSTRUMENTATION: "true" })!;
    const firstDatabase = instrumentDatabase(database, first);
    const secondDatabase = instrumentDatabase(database, second);

    await Promise.all([
      firstDatabase.prepare("SELECT 1 FROM projects").first(),
      secondDatabase.prepare("SELECT 1 FROM notifications").first(),
    ]);

    expect(first.d1.count).toBe(1);
    expect(second.d1.count).toBe(1);
    expect(first.d1.queries["select:projects"]?.count).toBe(1);
    expect(second.d1.queries["select:notifications"]?.count).toBe(1);
    expect(firstDatabase).not.toBe(secondDatabase);
    expect(database).not.toBe(firstDatabase);
  });
});
