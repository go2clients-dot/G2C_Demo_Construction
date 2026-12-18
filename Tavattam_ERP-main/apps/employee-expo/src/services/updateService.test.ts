import { beforeEach, describe, expect, it, vi } from "vitest";

const fx = vi.hoisted(() => ({
  enabled: true,
  check: vi.fn(),
  fetch: vi.fn(),
  reload: vi.fn(),
}));

vi.mock("expo-updates", () => ({
  get isEnabled() { return fx.enabled; },
  checkForUpdateAsync: fx.check,
  fetchUpdateAsync: fx.fetch,
  reloadAsync: fx.reload,
}));

import { applyDownloadedUpdateIfSafe, checkForCompatibleUpdate, resetUpdateServiceForTests } from "./updateService";

beforeEach(() => {
  vi.useRealTimers();
  resetUpdateServiceForTests();
  fx.enabled = true;
  fx.check.mockReset().mockResolvedValue({ isAvailable: false });
  fx.fetch.mockReset().mockResolvedValue({ isNew: true });
  fx.reload.mockReset().mockResolvedValue(undefined);
});

describe("safe Expo OTA update service", () => {
  it("checks compatible updates without reloading during startup", async () => {
    expect(await checkForCompatibleUpdate(true)).toMatchObject({ state: "up_to_date" });
    expect(fx.check).toHaveBeenCalledOnce();
    expect(fx.reload).not.toHaveBeenCalled();
  });

  it("downloads once, defers while tracking is active, and applies at a safe point", async () => {
    fx.check.mockResolvedValueOnce({ isAvailable: true });
    expect(await checkForCompatibleUpdate(true)).toMatchObject({ state: "ready" });
    expect(fx.fetch).toHaveBeenCalledOnce();
    expect(await applyDownloadedUpdateIfSafe(false)).toMatchObject({ state: "deferred" });
    expect(fx.reload).not.toHaveBeenCalled();
    expect(await applyDownloadedUpdateIfSafe(true)).toMatchObject({ updated: true });
    expect(fx.reload).toHaveBeenCalledOnce();
  });

  it("deduplicates simultaneous checks and retains the working bundle on failure", async () => {
    let finish!: (value: { isAvailable: boolean }) => void;
    fx.check.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const first = checkForCompatibleUpdate(true);
    const second = checkForCompatibleUpdate(true);
    expect(fx.check).toHaveBeenCalledOnce();
    finish({ isAvailable: false });
    await expect(Promise.all([first, second])).resolves.toMatchObject([{ state: "up_to_date" }, { state: "up_to_date" }]);
    fx.check.mockRejectedValueOnce(new Error("offline"));
    expect(await checkForCompatibleUpdate(true)).toMatchObject({ state: "failed" });
    expect(fx.reload).not.toHaveBeenCalled();
  });
});
