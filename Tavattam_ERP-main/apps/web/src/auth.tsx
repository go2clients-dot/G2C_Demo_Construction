import { createContext, useContext, useCallback, useEffect, useMemo, useRef, useState, type PropsWithChildren } from "react";
import type { UserRole, ErpModuleId, PlanInfo, PlanFeature, ClientPortalPermissionKey, ClientPortalPermissionValues } from "@tavattam/shared";
import { api, ApiClientError, sessionInvalidatedEvent, setCsrfToken } from "./lib/api";

export interface CurrentUser { id: string; email: string; displayName: string; role: UserRole; permissions: string[]; modules?: ErpModuleId[]; department: string | null; departmentId?: string | null; mustChangePassword: boolean; employeeId: string | null; employeeCode: string | null; clientId: string | null; clientCode?: string | null; contactNumber?: string | null; avatarUrl?: string | null }
export const superAdminLoginPath = "/super-admin/login";
const customerLoginPath = "/login";
type LoginPath = typeof superAdminLoginPath | typeof customerLoginPath;
const loginPathStorageKey = "tavattam.last-login-entry";

function initialLoginPath(): LoginPath {
  try { return localStorage.getItem(loginPathStorageKey) === superAdminLoginPath ? superAdminLoginPath : customerLoginPath; }
  catch { return customerLoginPath; }
}

export interface AuthValue {
  user: CurrentUser | null;
  plan: PlanInfo | null;
  loading: boolean;
  loadingError: string | null;
  loginPath: LoginPath;
  hasPlanFeature(feature: PlanFeature): boolean;
  login(identifier: string, password: string, portal?: "ADMIN" | "EMPLOYEE" | "CLIENT"): Promise<void>;
  loginSuperAdmin(email: string, password: string): Promise<void>;
  logout(): Promise<void>;
  refresh(): Promise<void>;
  clientCapabilities: { defaults: ClientPortalPermissionValues; projects: Record<string, ClientPortalPermissionValues> } | null;
  refreshClientCapabilities(): Promise<void>;
  hasClientCapability(permission: ClientPortalPermissionKey, projectId?: string): boolean;
}
const AuthContext = createContext<AuthValue | null>(null);
type Session = { user: CurrentUser; csrfToken: string; plan: PlanInfo };

function keepUnchanged<T>(current: T, next: T): T {
  return JSON.stringify(current) === JSON.stringify(next) ? current : next;
}

export function AuthProvider({ children }: PropsWithChildren) {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [plan, setPlan] = useState<PlanInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingError, setLoadingError] = useState<string | null>(null);
  const [loginPath, setLoginPath] = useState(initialLoginPath);
  const [clientCapabilities, setClientCapabilities] = useState<AuthValue["clientCapabilities"]>(null);
  const sessionVersion = useRef(0);
  const sessionCheck = useRef<{ controller: AbortController; promise: Promise<void> } | null>(null);
  const signingIn = useRef(false);
  const lastCheckStartedAt = useRef(-Infinity);

  const cancelSessionCheck = useCallback(() => {
    sessionVersion.current += 1;
    sessionCheck.current?.controller.abort();
    sessionCheck.current = null;
  }, []);
  const fetchClientCapabilities = useCallback(async (currentUser: CurrentUser | null, signal?: AbortSignal) => {
    const version = sessionVersion.current;
    if (currentUser?.role !== "CLIENT") {
      setClientCapabilities(null);
      return;
    }
    const capabilities = await api<NonNullable<AuthValue["clientCapabilities"]>>("/projects/client-capabilities", { signal });
    if (version === sessionVersion.current && !signal?.aborted) setClientCapabilities((previous) => keepUnchanged(previous, capabilities));
  }, []);
  const clearSession = useCallback(() => {
    cancelSessionCheck();
    setLoading(false);
    setLoadingError(null);
    setUser(null);
    setPlan(null);
    setCsrfToken(null);
    setClientCapabilities(null);
  }, [cancelSessionCheck]);
  const applySession = useCallback((session: Session) => {
    const path = session.user.role === "SUPER_ADMIN" ? superAdminLoginPath : customerLoginPath;
    setLoginPath(path);
    // The persisted value only selects the sign-in page.
    try { localStorage.setItem(loginPathStorageKey, path); } catch { /* The current tab still has the path. */ }
    setCsrfToken(session.csrfToken);
    setUser((previous) => keepUnchanged(previous, session.user));
    setPlan((previous) => keepUnchanged(previous, session.plan));
    setLoading(false);
    setLoadingError(null);
  }, []);
  const refresh = useCallback(() => {
    if (signingIn.current) return Promise.resolve();
    if (sessionCheck.current) return sessionCheck.current.promise;
    const controller = new AbortController();
    lastCheckStartedAt.current = Date.now();
    const request = api<Session>("/auth/me", { signal: controller.signal })
      .then(async (result) => {
        if (controller.signal.aborted) return;
        applySession(result);
        await fetchClientCapabilities(result.user, controller.signal).catch(() => {
          if (!controller.signal.aborted) setClientCapabilities(null);
        });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiClientError && error.status === 401) {
          clearSession();
          return;
        }
        setLoading(false);
        setLoadingError("The workspace could not be loaded. Check your connection and try again.");
      })
      .finally(() => {
        if (sessionCheck.current?.controller === controller) sessionCheck.current = null;
      });
    sessionCheck.current = { controller, promise: request };
    return request;
  }, [applySession, clearSession, fetchClientCapabilities]);
  const signIn = useCallback(async (endpoint: string, payload: object) => {
    if (signingIn.current) return;
    signingIn.current = true;
    const interruptedSessionCheck = Boolean(sessionCheck.current);
    cancelSessionCheck();
    try {
      const result = await api<Session>(endpoint, { method: "POST", body: JSON.stringify(payload) });
      applySession(result);
      const version = sessionVersion.current;
      await fetchClientCapabilities(result.user).catch(() => {
        if (version === sessionVersion.current) setClientCapabilities(null);
      });
    } catch (error) {
      if (interruptedSessionCheck) {
        signingIn.current = false;
        void refresh();
      }
      throw error;
    } finally {
      signingIn.current = false;
      setLoading(false);
    }
  }, [applySession, cancelSessionCheck, fetchClientCapabilities, refresh]);
  useEffect(() => {
    void refresh();
    window.addEventListener(sessionInvalidatedEvent, clearSession);
    return () => window.removeEventListener(sessionInvalidatedEvent, clearSession);
  }, [clearSession, refresh]);
  const authenticatedUserId = user?.id;
  useEffect(() => {
    if (!authenticatedUserId) return;
    const revalidate = () => { if (document.visibilityState === "visible") void refresh(); };
    const onReturn = () => {
      if (Date.now() - lastCheckStartedAt.current >= 1000) revalidate();
    };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    const interval = window.setInterval(revalidate, 30_000);
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
      window.clearInterval(interval);
    };
  }, [authenticatedUserId, refresh]);
  useEffect(() => {
    if (user?.role !== "CLIENT") return;
    const revalidate = () => {
      const outstanding = sessionCheck.current?.promise;
      if (outstanding) void outstanding.then(refresh);
      else void refresh();
    };
    window.addEventListener("client-permissions-updated", revalidate);
    return () => window.removeEventListener("client-permissions-updated", revalidate);
  }, [user?.role, refresh]);
  const value = useMemo<AuthValue>(() => ({
    user,
    plan,
    loading,
    loadingError,
    loginPath,
    hasPlanFeature: (feature: PlanFeature) => {
      return Boolean(plan?.valid && plan.features.includes(feature));
    },
    refresh,
    clientCapabilities,
    refreshClientCapabilities: refresh,
    hasClientCapability: (permission, projectId) => {
      if (user?.role !== "CLIENT") return true;
      if (!clientCapabilities) return false;
      return (projectId ? clientCapabilities.projects[projectId] : undefined)?.[permission]
        ?? clientCapabilities.defaults[permission]
        ?? false;
    },
    login: (identifier, password, portal) => signIn("/auth/login", { identifier, password, portal }),
    loginSuperAdmin: (email, password) => signIn("/auth/super-admin/login", { email, password }),
    logout: async () => {
      try { await api("/auth/logout", { method: "POST" }); }
      catch (error) {
        if (!(error instanceof ApiClientError) || !["AUTH_REQUIRED", "SESSION_EXPIRED"].includes(error.code)) throw error;
      }
      window.dispatchEvent(new Event("tavattam:browser-tracking-signed-out"));
      clearSession();
    },
  }), [user, plan, loading, loadingError, loginPath, clientCapabilities, clearSession, refresh, signIn]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() { const value = useContext(AuthContext); if (!value) throw new Error("AuthProvider is missing"); return value; }
