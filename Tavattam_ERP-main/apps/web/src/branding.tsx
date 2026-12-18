import { createContext, useContext, useCallback, useEffect, type PropsWithChildren } from "react";
import { api, API_URL } from "./lib/api";
import { useAuth } from "./auth";
import { useWorkspaceResource } from "./hooks/useWorkspaceResource";

export interface CompanyBranding {
  companyName: string;
  companySubtitle: string;
  logoUrl: string | null;
  hasCustomLogo: boolean;
}

export const DEFAULT_BRANDING: CompanyBranding = {
  companyName: "G2C Construction",
  companySubtitle: "CONSTRUCTION MANAGEMENT ERP",
  logoUrl: null,
  hasCustomLogo: false,
};

interface BrandingContextValue {
  branding: CompanyBranding;
  loading: boolean;
  updateBrandingState: (updated: Partial<CompanyBranding>) => void;
}

const BrandingContext = createContext<BrandingContextValue | null>(null);

const brandingUpdated = "tavattam:branding-updated";
const brandingEvents = [brandingUpdated];

export function notifyBrandingUpdated() {
  window.dispatchEvent(new Event(brandingUpdated));
  try { localStorage.setItem(brandingUpdated, crypto.randomUUID()); } catch { /* This tab already received the update. */ }
}

export function BrandingProvider({ children }: PropsWithChildren) {
  const { user } = useAuth();
  const userId = user?.id;
  const loadBranding = useCallback(async (): Promise<CompanyBranding> => {
    const res = await api<CompanyBranding>("/admin/branding");
    return {
      companyName: res.companyName || DEFAULT_BRANDING.companyName,
      companySubtitle: res.companySubtitle ?? DEFAULT_BRANDING.companySubtitle,
      logoUrl: res.logoUrl ? (res.logoUrl.startsWith("http") ? res.logoUrl : `${API_URL}${res.logoUrl}`) : null,
      hasCustomLogo: Boolean(res.hasCustomLogo),
    };
  }, [userId]);
  const { data, update, loading, refresh } = useWorkspaceResource(userId ? loadBranding : null, brandingEvents, 0);
  useEffect(() => {
    if (!userId) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === brandingUpdated) void refresh(true);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [userId, refresh]);
  const branding = data ?? DEFAULT_BRANDING;
  const updateBrandingState = useCallback((updated: Partial<CompanyBranding>) => {
    update((previous) => ({ ...(previous ?? DEFAULT_BRANDING), ...updated }));
  }, [update]);

  return (
    <BrandingContext.Provider value={{ branding, loading, updateBrandingState }}>
      {children}
    </BrandingContext.Provider>
  );
}

export function useBranding() {
  const context = useContext(BrandingContext);
  if (!context) {
    return {
      branding: DEFAULT_BRANDING,
      loading: false,
      updateBrandingState: () => {},
    };
  }
  return context;
}
