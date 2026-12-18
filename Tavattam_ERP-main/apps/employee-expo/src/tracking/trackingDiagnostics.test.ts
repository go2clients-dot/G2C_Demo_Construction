import { describe, expect, it } from "vitest";
import {
  MAX_TRACKING_DIAGNOSTICS, TRACKING_DIAGNOSTICS_KEY,
  readTrackingDiagnostics, recordTrackingDiagnostic,
} from "./trackingDiagnostics";

function storage() {
  const values = new Map<string, string>();
  return {
    values,
    get: async (key: string) => values.get(key) ?? null,
    set: async (key: string, value: string) => { values.set(key, value); },
  };
}

describe("bounded tracking diagnostics", () => {
  it("records only bounded metadata and evicts older entries", async () => {
    const store = storage();
    for (let i = 0; i < MAX_TRACKING_DIAGNOSTICS + 5; i++) {
      await recordTrackingDiagnostic(store, "provider_received", { count: 1, queueSize: i });
    }
    const entries = await readTrackingDiagnostics(store);
    expect(entries).toHaveLength(MAX_TRACKING_DIAGNOSTICS);
    expect(entries[0]).toMatchObject({ kind: "provider_received", count: 1, queueSize: 5 });
    expect(JSON.stringify(entries)).not.toMatch(/latitude|longitude|permit|employee/i);
  });

  it("does not throw when diagnostic storage is unavailable", async () => {
    await expect(recordTrackingDiagnostic({
      get: async () => { throw new Error("locked"); },
      set: async () => { throw new Error("locked"); },
    }, "sync_failed")).resolves.toBeUndefined();
    expect(TRACKING_DIAGNOSTICS_KEY).toBe("tracking_diagnostics_v1");
  });
});
