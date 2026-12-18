import { useCallback, useEffect, useMemo, useState } from "react";

// Share only overlapping reads for this mounted resource and its current scope.
export function useWorkspaceResource<T>(
  load: (() => Promise<T>) | null,
  refreshEvents: readonly string[],
  intervalMs = 30_000,
) {
  const request = useMemo(() => ({
    active: false,
    pending: null as Promise<void> | null,
    invalidated: false,
    lastStarted: -Infinity,
  }), [load]);
  const [snapshot, setSnapshot] = useState<{ request: typeof request; data?: T }>();

  const refresh = useCallback(function run(invalidate = false): Promise<void> {
    if (!load || !request.active) return Promise.resolve();
    if (intervalMs && document.visibilityState !== "visible") {
      request.invalidated ||= invalidate;
      return Promise.resolve();
    }
    if (request.pending) {
      request.invalidated ||= invalidate;
      return request.pending;
    }
    request.invalidated = false;
    request.lastStarted = Date.now();
    request.pending = load()
      .then((data) => {
        if (request.active && !request.invalidated) setSnapshot({ request, data });
      })
      .catch(() => {
        if (request.active) setSnapshot((previous) => previous?.request === request ? previous : { request });
      })
      .finally(() => {
        request.pending = null;
        if (request.active && request.invalidated) void run();
      });
    return request.pending;
  }, [load, request, intervalMs]);

  useEffect(() => {
    if (!load) return;
    request.active = true;
    void refresh();
    const poll = async () => {
      if (document.visibilityState === "visible") await refresh();
      schedulePoll();
    };
    let timer: number | undefined;
    const schedulePoll = () => {
      timer = intervalMs ? window.setTimeout(() => { void poll(); }, intervalMs) : undefined;
    };
    const onReturn = () => {
      if (request.invalidated || Date.now() - request.lastStarted >= 1000) void refresh();
    };
    const invalidate = () => { void refresh(true); };
    schedulePoll();
    if (intervalMs) {
      document.addEventListener("visibilitychange", onReturn);
      window.addEventListener("focus", onReturn);
    }
    const events = [...new Set([...refreshEvents, "tavattam:workspace-reset"])] as string[];
    for (const event of events) window.addEventListener(event, invalidate);
    return () => {
      request.active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
      for (const event of events) window.removeEventListener(event, invalidate);
    };
  }, [load, request, refresh, refreshEvents, intervalMs]);

  const update = useCallback((apply: (data?: T) => T | undefined) => {
    if (request.active) {
      setSnapshot((current) => ({ request, data: apply(current?.request === request ? current.data : undefined) }));
    }
  }, [request]);

  return {
    refresh,
    update,
    data: snapshot?.request === request ? snapshot.data : undefined,
    loading: Boolean(load) && snapshot?.request !== request,
  };
}
