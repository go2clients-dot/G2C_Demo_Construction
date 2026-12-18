import type { ErpModuleId, UserRole } from "@tavattam/shared";
import type { PlanValidationResult } from "./services/plan-validator.service";
import type { Permission } from "./lib/permissions";

export interface Env {
  DB: D1Database;
  DOCUMENTS: R2Bucket;
  IMAGES: ImagesBinding;
  ENVIRONMENT: string;
  /** Deployment identity reported by /api/health: "local", "testing" or "production". */
  DEPLOY_ENVIRONMENT?: "local" | "testing" | "production";
  /** Source commit injected by the controlled deployment command. */
  DEPLOYED_COMMIT?: string;
  ALLOW_TEST_RESET_SIMULATION?: string;
  DEV_EMPLOYEE_ATTENDANCE_OVERRIDE?: string;
  COMPANY_WALLET_FUNDING_ENABLED?: string;
  COMPANY_WALLET_CUTOVER_ENABLED?: string;
  WEB_ORIGIN: string;
  SESSION_TTL_HOURS: string;
  SESSION_IDLE_MINUTES?: string;
  SECURITY_RETENTION_DAYS?: string;
  BOOTSTRAP_ADMIN_EMAIL?: string;
  BOOTSTRAP_ADMIN_PASSWORD?: string;
  SESSION_PEPPER: string;
  RESEND_API_KEY?: string;
  GOOGLE_ROADS_API_KEY?: string;
  EMAIL_FROM?: string;
  SEND_EMAIL?: any;
  MIN_ANDROID_VERSION_CODE?: string;
  LATEST_ANDROID_VERSION_CODE?: string;
  LATEST_ANDROID_VERSION_NAME?: string;
  ANDROID_APK_DOWNLOAD_URL?: string;
  MOBILE_RELEASE_UPLOAD_SECRET?: string;
  /** Retained until a reviewed Cloudflare Durable Object migration removes the class. */
  MAINTENANCE_GATE?: DurableObjectNamespace;
  ERP_RESET_WORKFLOW?: {
    create(options?: { id?: string; params?: { jobId: string } }): Promise<{ id: string }>;
    get(id: string): Promise<{
      status(): Promise<{ status: string }>;
      restart(): Promise<void>;
    }>;
  };
  /** Opt-in local/diagnostic request-phase timing. Disabled unless exactly "true". */
  PERFORMANCE_INSTRUMENTATION?: string;
}

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  permissions: Permission[];
  modules: ErpModuleId[];
  department: string | null;
  departmentId?: string | null;
  mustChangePassword: boolean;
  employeeId: string | null;
  employeeCode: string | null;
  clientId: string | null;
  clientCode?: string | null;
  contactNumber?: string | null;
  avatarUrl?: string | null;
  avatarR2Key?: string | null;
}

export type Variables = { user: AuthUser; sessionId: string; csrfToken: string; observePlanChanges?: boolean; planResolution?: Promise<PlanValidationResult>; performance?: import("./lib/performance-instrumentation").RequestPerformance };
export type AppBindings = { Bindings: Env; Variables: Variables };
