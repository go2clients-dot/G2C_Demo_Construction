import { lazy, useEffect, useState, type ComponentType, type FormEvent } from "react";
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { AlertCircle, Eye, EyeOff, KeyRound, Loader2 } from "lucide-react";
import { usesSimpleEmployeeAttendance, canUsePaymentsModule, hasWorkspaceModule, workspaceModuleFeatures, type WorkspaceModuleId, type ErpModuleId, type PlanFeature } from "@tavattam/shared";
import { useAuth } from "./auth";
import { api, ApiClientError, setCsrfToken } from "./lib/api";
import { SuperAdminLoginPage } from "./pages/SuperAdminLoginPage";
import { RouteModuleBoundary } from "./components/RouteModuleBoundary";
import { LegacyTrackingLink } from "./components/attendance/LegacyTrackingLink";

function lazyExport<K extends string, Module extends Record<K, ComponentType<any>>>(load: () => Promise<Module>, name: K) {
  return lazy(async () => ({ default: (await load())[name] }));
}

const PlanHistoryPage = lazyExport(() => import("./pages/PlanHistoryPage"), "PlanHistoryPage");
const AppLayout = lazyExport(() => import("./layouts/AppLayout"), "AppLayout");
const CompanyExpensesPage = lazyExport(() => import("./pages/AdminListPages"), "CompanyExpensesPage");
const DepartmentsPage = lazyExport(() => import("./pages/AdminListPages"), "DepartmentsPage");
const EmployeesPage = lazyExport(() => import("./pages/AdminListPages"), "EmployeesPage");
const ExpenseTypesPage = lazyExport(() => import("./pages/AdminListPages"), "ExpenseTypesPage");
const StagesPage = lazyExport(() => import("./pages/AdminListPages"), "StagesPage");
const ClientPaymentsPage = lazyExport(() => import("./pages/ClientPaymentsPage"), "ClientPaymentsPage");
const PaymentsPage = lazyExport(() => import("./pages/PaymentsPage"), "PaymentsPage");
const ExpensesPage = lazyExport(() => import("./pages/ExpensesPage"), "ExpensesPage");
const ClientDashboardPage = lazyExport(() => import("./pages/ClientDashboardPage"), "ClientDashboardPage");
const loadDashboardPage = () => import("./pages/DashboardPage");
const DashboardPage = lazyExport(loadDashboardPage, "DashboardPage");
const EditProjectPage = lazyExport(() => import("./pages/EditProjectPage"), "EditProjectPage");
const FinancialReportsPage = lazyExport(() => import("./pages/FinancialReportsPage"), "FinancialReportsPage");
const ReportsPage = lazyExport(() => import("./pages/ReportsPage"), "ReportsPage");
const LoginPage = lazyExport(() => import("./pages/LoginPage"), "LoginPage");
const ResetPasswordPage = lazyExport(() => import("./pages/ResetPasswordPage"), "ResetPasswordPage");
const NewProjectPage = lazyExport(() => import("./pages/NewProjectPage"), "NewProjectPage");
const ProjectDetailPage = lazyExport(() => import("./pages/ProjectDetailPage"), "ProjectDetailPage");
const GalleryPage = lazyExport(() => import("./pages/ProjectGalleryPage"), "GalleryPage");
const ProjectGalleryPage = lazyExport(() => import("./pages/ProjectGalleryPage"), "ProjectGalleryPage");
const ProjectsPage = lazyExport(() => import("./pages/ProjectsPage"), "ProjectsPage");
const SiteReportsPage = lazyExport(() => import("./pages/SiteReportsPage"), "SiteReportsPage");
const SiteReviewsPage = lazyExport(() => import("./pages/SiteReviewsPage"), "SiteReviewsPage");
const ConstructionStagesPage = lazyExport(() => import("./pages/ConstructionStagesPage"), "ConstructionStagesPage");
const loadEmployeeDashboardPage = () => import("./pages/EmployeeDashboardPage");
const EmployeeDashboardPage = lazyExport(loadEmployeeDashboardPage, "EmployeeDashboardPage");
const SupervisorExpensesPage = lazyExport(() => import("./pages/SupervisorExpensesPage"), "SupervisorExpensesPage");
const SupervisorProjectDetailsPage = lazyExport(() => import("./pages/SupervisorProjectsPage"), "SupervisorProjectDetailsPage");
const SupervisorProjectsPage = lazyExport(() => import("./pages/SupervisorProjectsPage"), "SupervisorProjectsPage");
const SupervisorStagesPage = lazyExport(() => import("./pages/SupervisorStagesPage"), "SupervisorStagesPage");
const LabourManagementPage = lazyExport(() => import("./pages/LabourManagementPage"), "LabourManagementPage");
const LabourAttendancePage = lazyExport(() => import("./pages/LabourAttendancePage"), "LabourAttendancePage");
const ProjectAttendancePage = lazyExport(() => import("./pages/ProjectAttendancePage"), "ProjectAttendancePage");
const StandardEmployeeAttendancePage = lazyExport(() => import("./pages/StandardEmployeeAttendancePage"), "StandardEmployeeAttendancePage");
const EmployeeAttendancePage = lazyExport(() => import("./pages/EmployeeAttendancePage"), "EmployeeAttendancePage");
const EmployeeLeaveApprovalsSection = lazyExport(() => import("./components/attendance/EmployeeLeaveApprovalsSection"), "EmployeeLeaveApprovalsSection");
const MyAttendancePage = lazyExport(() => import("./pages/MyAttendancePage"), "MyAttendancePage");
const MySalaryPage = lazyExport(() => import("./pages/MySalaryPage"), "MySalaryPage");
const VendorsPage = lazyExport(() => import("./pages/VendorsPage"), "VendorsPage");
const PurchasesPage = lazyExport(() => import("./pages/PurchasesPage"), "PurchasesPage");
const MoneyManagementPage = lazyExport(() => import("./pages/MoneyManagementPage"), "MoneyManagementPage");
const EmployeeMoneyManagementPage = lazyExport(() => import("./pages/EmployeeMoneyManagementPage"), "EmployeeMoneyManagementPage");
const WalletPassbookPage = lazyExport(() => import("./pages/WalletPassbookPage"), "WalletPassbookPage");
const ProjectMoneyDetailPage = lazyExport(() => import("./pages/ProjectMoneyDetailPage"), "ProjectMoneyDetailPage");
const SettingsPage = lazyExport(() => import("./pages/SettingsPage"), "SettingsPage");
const AdminSettingsPage = lazyExport(() => import("./pages/AdminSettingsPage"), "AdminSettingsPage");
const AlignSidebarPage = lazyExport(() => import("./pages/AlignSidebarPage"), "AlignSidebarPage");
const PayrollSettingsPage = lazyExport(() => import("./pages/PayrollSettingsPage"), "PayrollSettingsPage");
const PayrollConfigurationPage = lazyExport(() => import("./pages/PayrollConfigurationPage"), "PayrollConfigurationPage");
const PayrollCalculationPage = lazyExport(() => import("./pages/PayrollCalculationPage"), "PayrollCalculationPage");
const BusinessPayrollPage = lazyExport(() => import("./pages/payroll/BusinessPayrollPage"), "BusinessPayrollPage");
const PayrollProcessingPage = lazyExport(() => import("./pages/PayrollProcessingPage"), "PayrollProcessingPage");
const ProjectExpenseReportPage = lazyExport(() => import("./pages/ProjectExpenseReportPage"), "ProjectExpenseReportPage");
const ProfitLossPage = lazyExport(() => import("./pages/ProfitLossPage"), "ProfitLossPage");
const UpdateTaskPage = lazyExport(() => import("./pages/UpdateTaskPage"), "UpdateTaskPage");
const NotificationsPage = lazyExport(() => import("./pages/NotificationsPage"), "NotificationsPage");
const EmployeeTrackingPage = lazyExport(() => import("./pages/EmployeeTrackingPage"), "EmployeeTrackingPage");
const ConfigurationPage = lazyExport(() => import("./pages/ConfigurationPage"), "ConfigurationPage");
const ApprovalsPage = lazyExport(() => import("./pages/ApprovalsPage"), "ApprovalsPage");
const ClientApprovalsPage = lazyExport(() => import("./pages/ClientApprovalsPage"), "ClientApprovalsPage");
const ClientProjectApprovalReviewPage = lazyExport(() => import("./pages/ClientApprovalsPage"), "ClientProjectApprovalReviewPage");
const BoqCalculatorPage = lazyExport(() => import("./pages/BoqCalculatorPage"), "BoqCalculatorPage");
const ConstructionCalculatorsPage = lazyExport(() => import("./pages/ConstructionCalculatorsPage"), "ConstructionCalculatorsPage");

function PlanFeatureGuard({
  feature,
  children,
}: {
  feature: PlanFeature;
  children: React.ReactNode;
}) {
  const { user, plan, loading } = useAuth();
  if (loading) return null;
  if (feature === "payments" && (!user || !canUsePaymentsModule(user))) {
    return <Navigate to="/" replace />;
  }
  const hasPlanAccess = Boolean(plan?.valid && plan.features.includes(feature));
  if (!hasPlanAccess) {
    return (
      <div className="p-8 text-center max-w-md mx-auto my-12 bg-white rounded-xl border border-stone-200 shadow-sm">
        <h2 className="text-lg font-semibold text-stone-900 mb-2">Feature Unavailable</h2>
        <p className="text-stone-600 mb-6">
          This feature is not available under your active subscription plan.
        </p>
        <Link
          to="/"
          className="inline-flex items-center justify-center px-4 py-2 text-sm font-medium text-white bg-amber-600 rounded-lg hover:bg-amber-700 transition"
        >
          Go to Dashboard
        </Link>
      </div>
    );
  }
  return <>{children}</>;
}

function WorkspaceGuard({ module, children }: { module: WorkspaceModuleId; children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  const portalRoute = user?.role === "CLIENT" && (module === "gallery" || module === "approvals");
  if (!user || (!portalRoute && !hasWorkspaceModule(user, module))) return <Navigate to="/" replace />;
  return <PlanFeatureGuard feature={workspaceModuleFeatures[module]}>{children}</PlanFeatureGuard>;
}

function PayrollRecordsRoute() {
  const { plan } = useAuth();
  const [params] = useSearchParams();
  return plan?.name === "BUSINESS" && params.get("tab") !== "reports" ? <BusinessPayrollPage /> : <PayrollProcessingPage />;
}

function EmployeeAttendanceRoute() {
  const { user, plan, loading } = useAuth();
  if (loading) return null;
  if (plan && usesSimpleEmployeeAttendance(plan)) {
    if (user?.role !== "ADMIN" && user?.role !== "SUPER_ADMIN" && user?.role !== "OWNER") return <Navigate to="/" replace />;
    return <StandardEmployeeAttendancePage canManageAttendance={hasWorkspaceModule(user, "attendance_workspace")} />;
  }
  return <PlanFeatureGuard feature="employee_attendance_automation"><EmployeeAttendancePage /></PlanFeatureGuard>;
}

function LegacyEmployeePaymentsRoute() {
  const { user, plan, loading } = useAuth();
  if (loading) return null;
  const canPay = Boolean(plan && usesSimpleEmployeeAttendance(plan) && (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER"));
  return <Navigate to={canPay ? "/employee-attendance" : "/"} replace />;
}

function PersonalAttendanceRoute() {
  const { user } = useAuth();
  if (!user?.employeeId || ["OWNER", "SUPER_ADMIN", "CLIENT"].includes(user.role)) return <Navigate to="/" replace />;
  return <MyAttendancePage />;
}

function EmployeeSalaryGuard() {
  const { user, plan, loading } = useAuth();
  if (loading) return null;
  if (!user?.employeeId || ["OWNER", "SUPER_ADMIN", "CLIENT"].includes(user.role)) return <Navigate to="/" replace />;
  return plan?.valid ? <MySalaryPage /> : <Navigate to="/" replace />;
}

function ModuleGuard({
  module,
  feature = module as PlanFeature,
  children,
}: {
  module: ErpModuleId;
  feature?: PlanFeature;
  children: React.ReactNode;
}) {
  const { user, plan, loading } = useAuth();
  if (loading) return null;

  // Authoritative subscription plan feature check (applies to all roles including SUPER_ADMIN)
  const hasPlanAccess = Boolean(plan?.valid && plan.features.includes(feature));
  if (!hasPlanAccess) {
    return (
      <div className="p-8 text-center max-w-md mx-auto my-12 bg-white rounded-xl border border-stone-200 shadow-sm">
        <h2 className="text-lg font-semibold text-stone-900 mb-2">Feature Unavailable</h2>
        <p className="text-stone-600 mb-6">
          This feature is not available under your active subscription plan.
        </p>
        <Link
          to="/"
          className="inline-flex items-center justify-center px-4 py-2 text-sm font-medium text-white bg-amber-600 rounded-lg hover:bg-amber-700 transition"
        >
          Go to Dashboard
        </Link>
      </div>
    );
  }

  if (user?.role === "SUPER_ADMIN" || user?.role === "CLIENT") {
    return <>{children}</>;
  }

  const hasAccess = user?.modules?.includes(module);
  if (!hasAccess) {
    return (
      <div className="p-8 text-center max-w-md mx-auto my-12 bg-white rounded-xl border border-stone-200 shadow-sm">
        <h2 className="text-lg font-semibold text-stone-900 mb-2">Access Denied</h2>
        <p className="text-stone-600 mb-6">You do not have permission to access this module.</p>
        <Link
          to="/"
          className="inline-flex items-center justify-center px-4 py-2 text-sm font-medium text-white bg-amber-600 rounded-lg hover:bg-amber-700 transition"
        >
          Go to Dashboard
        </Link>
      </div>
    );
  }
  return <>{children}</>;
}

function FirstLoginPasswordScreen() {
  const { user, refresh, logout } = useAuth();
  const navigate = useNavigate();
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");

    if (!newPassword || newPassword.length < 8) {
      setError("Password must contain at least 8 characters");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New password and confirm password must match");
      return;
    }
    if (user?.email && newPassword.toLowerCase() === user.email.toLowerCase()) {
      setError("New password cannot be identical to your registered email address");
      return;
    }

    setSubmitting(true);
    try {
      const res = await api<{ success: boolean; csrfToken?: string }>("/auth/password", {
        method: "POST",
        body: JSON.stringify({
          newPassword,
          confirmPassword,
        }),
      });
      if (res?.csrfToken) {
        setCsrfToken(res.csrfToken);
      }
      await refresh();
      navigate("/", { replace: true });
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : "Failed to update password");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-stone-100 flex flex-col justify-center py-12 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="flex justify-center">
          <div className="h-12 w-12 rounded-xl bg-amber-600 flex items-center justify-center text-white shadow-md">
            <KeyRound size={24} />
          </div>
        </div>
        <h2 className="mt-4 text-center text-2xl font-bold tracking-tight text-stone-900">
          Set New Password
        </h2>
        <p className="mt-2 text-center text-sm text-stone-600 max-w-sm mx-auto">
          Welcome{user?.displayName ? `, ${user.displayName}` : ""}! Because you are logging in for the first time, you must create a new password to access your dashboard.
        </p>
      </div>

      <div className="mt-6 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white py-8 px-6 shadow-sm rounded-xl border border-stone-200 sm:px-10">
          {error && (
            <div className="mb-4 rounded-lg bg-red-50 p-3 border border-red-200 flex items-start gap-2.5 text-xs text-red-700">
              <AlertCircle size={16} className="text-red-500 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                New Password
              </label>
              <div className="relative">
                <input
                  type={showNewPassword ? "text" : "password"}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  autoComplete="new-password"
                  required
                  className="w-full h-10 px-3 pr-10 text-sm rounded-lg border border-stone-300 focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-600"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPassword(!showNewPassword)}
                  className="absolute right-2.5 top-2.5 text-stone-400 hover:text-stone-600"
                  tabIndex={-1}
                  title={showNewPassword ? "Hide password" : "Show password"}
                >
                  {showNewPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Confirm Password
              </label>
              <div className="relative">
                <input
                  type={showConfirmPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your new password"
                  autoComplete="new-password"
                  required
                  className="w-full h-10 px-3 pr-10 text-sm rounded-lg border border-stone-300 focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-600"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                  className="absolute right-2.5 top-2.5 text-stone-400 hover:text-stone-600"
                  tabIndex={-1}
                  title={showConfirmPassword ? "Hide password" : "Show password"}
                >
                  {showConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>

            <div className="pt-2">
              <button
                type="submit"
                disabled={submitting}
                className="w-full h-10 rounded-lg bg-amber-600 text-white font-medium text-sm hover:bg-amber-700 transition flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {submitting ? (
                  <>
                    <Loader2 size={16} className="animate-spin" />
                    <span>Updating Password…</span>
                  </>
                ) : (
                  <span>Update Password</span>
                )}
              </button>
            </div>
          </form>

          <div className="mt-6 pt-4 border-t border-stone-100 flex justify-center">
            <button
              type="button"
              onClick={() => void logout()}
              className="text-xs text-stone-500 hover:text-stone-800 transition"
            >
              Sign out and return to login
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Protected() {
  const { user, plan, loading, loadingError, loginPath, refresh } = useAuth();
  const { pathname } = useLocation();
  useEffect(() => {
    if ((pathname !== "/" && pathname !== "/dashboard") || loading || !user || user.role === "CLIENT" ||
      user.mustChangePassword || !plan?.valid || !plan.features.includes("dashboard") || !hasWorkspaceModule(user, "dashboard")) return;
    const admin = user.role === "SUPER_ADMIN" || user.role === "ADMIN" || user.role === "OWNER";
    // Start the authorized landing module while the workspace shell is loading.
    void (admin ? loadDashboardPage() : loadEmployeeDashboardPage()).catch(() => {});
  }, [pathname, loading, user, plan]);
  if (loading)
    return (
      <main aria-busy="true" aria-label="Loading application" className="min-h-screen bg-stone-50 px-6 py-8">
        <div className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-7xl flex-col gap-8">
          <div className="flex items-center justify-between">
            <div className="h-8 w-44 animate-pulse rounded-lg bg-stone-200" />
            <div className="h-10 w-10 animate-pulse rounded-full bg-stone-200" />
          </div>
          <div className="grid flex-1 gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(280px,1fr)]">
            <div className="min-h-64 animate-pulse rounded-2xl border border-stone-200 bg-white" />
            <div className="space-y-4">
              <div className="h-28 animate-pulse rounded-2xl border border-stone-200 bg-white" />
              <div className="h-40 animate-pulse rounded-2xl border border-stone-200 bg-white" />
            </div>
          </div>
          <div className="mx-auto h-2 w-24 overflow-hidden rounded-full bg-stone-200">
            <div className="h-full w-1/2 animate-pulse rounded-full bg-blue-600" />
          </div>
        </div>
      </main>
    );
  if (loadingError)
    return (
      <main className="grid min-h-screen place-items-center bg-stone-50 px-6 py-8">
        <section role="alert" className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-sm">
          <h1 className="text-lg font-semibold text-stone-900">Workspace unavailable</h1>
          <p className="mt-2 text-sm text-stone-500">{loadingError}</p>
          <button
            type="button"
            onClick={() => void refresh()}
            className="mt-6 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700"
          >
            Retry
          </button>
        </section>
      </main>
    );
  if (!user) return <Navigate to={loginPath} replace />;
  if (user.mustChangePassword) {
    return <FirstLoginPasswordScreen />;
  }
  return <RouteModuleBoundary><AppLayout /></RouteModuleBoundary>;
}

function PermissionOnly({
  permission,
  children,
}: {
  permission: string;
  children: React.ReactNode;
}) {
  const { user } = useAuth();
  return user?.permissions.includes(permission) ? (
    children
  ) : (
    <Navigate to="/" replace />
  );
}

function AnyPermission({
  permissions,
  children,
}: {
  permissions: string[];
  children: React.ReactNode;
}) {
  const { user } = useAuth();
  return permissions.some((permission) =>
    user?.permissions.includes(permission),
  ) ? (
    children
  ) : (
    <Navigate to="/" replace />
  );
}

function ClientOrDashboard() {
  const { user, plan, loading } = useAuth();
  if (loading) return null;
  if (!plan?.valid) {
    return (
      <div className="p-8 text-center max-w-md mx-auto my-12 bg-white rounded-xl border border-stone-200 shadow-sm">
        <h2 className="text-lg font-semibold text-stone-900 mb-2">Subscription Plan Inactive</h2>
        <p className="text-stone-600 mb-6">
          A valid plan activation key must be configured in Cloudflare D1 to activate ERP modules. Essential account settings and profile remain accessible.
        </p>
        <Link
          to="/settings#profile"
          className="inline-flex items-center justify-center px-4 py-2 text-sm font-medium text-white bg-amber-600 rounded-lg hover:bg-amber-700 transition"
        >
          Go to My Profile
        </Link>
      </div>
    );
  }
  if (!plan.features.includes("dashboard")) {
    return (
      <div className="p-8 text-center max-w-md mx-auto my-12 bg-white rounded-xl border border-stone-200 shadow-sm">
        <h2 className="text-lg font-semibold text-stone-900 mb-2">Feature Unavailable</h2>
        <p className="text-stone-600 mb-6">The dashboard is not available under your active subscription plan.</p>
        <Link
          to="/settings#profile"
          className="inline-flex items-center justify-center px-4 py-2 text-sm font-medium text-white bg-amber-600 rounded-lg hover:bg-amber-700 transition"
        >
          Go to My Profile
        </Link>
      </div>
    );
  }
  if (user?.role === "CLIENT") {
    return <Navigate to="/client/dashboard" replace />;
  }
  if (user && !hasWorkspaceModule(user, "dashboard")) {
    return <Navigate to="/settings#profile" replace />;
  }
  if (user?.role !== "SUPER_ADMIN" && user?.role !== "ADMIN" && user?.role !== "OWNER") {
    return <EmployeeDashboardPage />;
  }
  return <DashboardPage />;
}

function ClientOrProjects() {
  const { user } = useAuth();
  if (user?.role === "SITE_SUPERVISOR")
    return <Navigate to="/my-projects" replace />;
  return <ProjectsPage />;
}

function ClientOrProjectDetail() {
  const { user } = useAuth();
  if (user?.role === "SITE_SUPERVISOR")
    return <Navigate to="/my-projects" replace />;
  return <ProjectDetailPage />;
}

function MyProjectRedirect() {
  const params = useParams();
  const [searchParams] = useSearchParams();
  const projectId = params.projectId || searchParams.get("projectId");
  if (projectId) {
    return <Navigate to={`/projects/${projectId}`} replace />;
  }
  return <Navigate to="/projects" replace />;
}

function InternalOnly({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (user?.role === "CLIENT") {
    return <Navigate to="/client/dashboard" replace />;
  }
  return <>{children}</>;
}

function ClientOnly({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (user?.role !== "CLIENT") {
    return <Navigate to="/projects" replace />;
  }
  return <>{children}</>;
}

function PortalApprovals() {
  const { user } = useAuth();
  return user?.role === "CLIENT"
    ? <PlanFeatureGuard feature="projects"><PermissionOnly permission="projects.approve"><ClientApprovalsPage /></PermissionOnly></PlanFeatureGuard>
    : <ApprovalsPage />;
}

function RoleOnly({
  role,
  children,
}: {
  role: string;
  children: React.ReactNode;
}) {
  const { user } = useAuth();
  return user?.role === role ? <>{children}</> : <Navigate to="/" replace />;
}

function AdminOnly({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const roleUpper = user?.role?.toUpperCase();
  const isAuthorized = roleUpper === "SUPER_ADMIN" || roleUpper === "ADMIN" || roleUpper === "OWNER";
  return isAuthorized ? <>{children}</> : <Navigate to="/" replace />;
}

function SuperAdminOnly({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  return user?.role === "SUPER_ADMIN" ? (
    <>{children}</>
  ) : (
    <Navigate to="/" replace />
  );
}

function DepartmentRoute() {
  const { plan } = useAuth();
  if (plan?.name === "BASIC") {
    return <Navigate to="/configuration/departments" replace />;
  }
  return <DepartmentsPage />;
}

function StagesRoute() {
  const { plan } = useAuth();
  if (plan?.name === "BASIC") {
    return <Navigate to="/configuration/stages" replace />;
  }
  return <StagesPage />;
}

function ExpenseTypesRoute() {
  const { plan } = useAuth();
  if (plan?.name === "BASIC") {
    return <Navigate to="/configuration/expense-types" replace />;
  }
  return <ExpenseTypesPage />;
}

export function App() {
  return (
    <RouteModuleBoundary><Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/super-admin/login" element={<SuperAdminLoginPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route element={<Protected />}>
        {/* Landing Page: Dashboard for employees/admins, My Project for Clients */}
        <Route index element={<ClientOrDashboard />} />
        <Route path="dashboard" element={<ClientOrDashboard />} />

        {/* Client Portal dedicated routes */}
        <Route
          path="client/dashboard"
          element={
            <ClientOnly>
              <ClientDashboardPage />
            </ClientOnly>
          }
        />
        <Route
          path="my-project"
          element={
            <ClientOnly>
              <MyProjectRedirect />
            </ClientOnly>
          }
        />
        <Route
          path="my-project/:projectId"
          element={
            <ClientOnly>
              <MyProjectRedirect />
            </ClientOnly>
          }
        />
        <Route
          path="payments"
          element={
            <PlanFeatureGuard feature="payments">
              <PaymentsPage />
            </PlanFeatureGuard>
          }
        />
        <Route
          path="expenses"
          element={
            <PlanFeatureGuard feature="expenses">
              <ModuleGuard module="company_expenses" feature="expenses">
                <InternalOnly>
                  <ExpensesPage />
                </InternalOnly>
              </ModuleGuard>
            </PlanFeatureGuard>
          }
        />
        <Route
          path="profit-loss"
          element={
            <AdminOnly>
              <ModuleGuard module="financial_reports">
                <PermissionOnly permission="reports.read">
                  <ProfitLossPage />
                </PermissionOnly>
              </ModuleGuard>
            </AdminOnly>
          }
        />

        <Route
          path="approvals"
          element={
            <AnyPermission
              permissions={[
                "projects.approve",
                "project_stages.approve",
                "projects.read",
                "payments.approve",
                "site_reimbursements.approve",
              ]}
            >
              <WorkspaceGuard module="approvals"><PortalApprovals /></WorkspaceGuard>
            </AnyPermission>
          }
        />
        <Route
          path="approvals/projects/:projectId"
          element={
            <RoleOnly role="CLIENT">
              <PlanFeatureGuard feature="projects">
                <PermissionOnly permission="projects.approve">
                  <ClientProjectApprovalReviewPage />
                </PermissionOnly>
              </PlanFeatureGuard>
            </RoleOnly>
          }
        />

        {/* Projects routes */}
        <Route path="gallery" element={<WorkspaceGuard module="gallery"><GalleryPage /></WorkspaceGuard>} />
        <Route
          path="projects"
          element={
            <ModuleGuard module="projects">
              <ClientOrProjects />
            </ModuleGuard>
          }
        />
        <Route
          path="projects/new"
          element={
            <ModuleGuard module="projects">
              <PermissionOnly permission="projects.create">
                <NewProjectPage />
              </PermissionOnly>
            </ModuleGuard>
          }
        />
        <Route
          path="projects/:projectId"
          element={
            <ModuleGuard module="projects">
              <ClientOrProjectDetail />
            </ModuleGuard>
          }
        />
        <Route
          path="projects/:projectId/gallery"
          element={
            <WorkspaceGuard module="gallery">
              <ProjectGalleryPage />
            </WorkspaceGuard>
          }
        />
        <Route
          path="projects/:projectId/edit"
          element={
            <ModuleGuard module="projects">
              <PermissionOnly permission="projects.update">
                <EditProjectPage />
              </PermissionOnly>
            </ModuleGuard>
          }
        />

        <Route
          path="my-projects"
          element={
            <RoleOnly role="SITE_SUPERVISOR">
              <SupervisorProjectsPage />
            </RoleOnly>
          }
        />
        <Route
          path="my-projects/:projectId"
          element={
            <RoleOnly role="SITE_SUPERVISOR">
              <SupervisorProjectDetailsPage />
            </RoleOnly>
          }
        />
        <Route
          path="project-stages"
          element={
            <RoleOnly role="SITE_SUPERVISOR">
              <SupervisorStagesPage />
            </RoleOnly>
          }
        />
        <Route
          path="site-expenses"
          element={
            <RoleOnly role="SITE_SUPERVISOR">
              <SupervisorExpensesPage />
            </RoleOnly>
          }
        />
        <Route
          path="site-reports"
          element={
            <RoleOnly role="SITE_SUPERVISOR">
              <SiteReportsPage />
            </RoleOnly>
          }
        />
        <Route
          path="construction-stages"
          element={
            <PermissionOnly permission="project_stages.read">
              <ConstructionStagesPage />
            </PermissionOnly>
          }
        />
        <Route
          path="update-task"
          element={
            <ModuleGuard module="update_task">
              <PermissionOnly permission="tasks.read">
                <UpdateTaskPage />
              </PermissionOnly>
            </ModuleGuard>
          }
        />

        <Route
          path="site-reviews"
          element={
            <ModuleGuard module="site_reviews">
              <AnyPermission
                permissions={[
                  "project_stages.approve",
                  "site_reimbursements.pay",
                ]}
              >
                <SiteReviewsPage />
              </AnyPermission>
            </ModuleGuard>
          }
        />

        {/* Administration routes */}
        <Route
          path="users"
          element={
            <ModuleGuard module="user_management">
              <PermissionOnly permission="users.read">
                <EmployeesPage />
              </PermissionOnly>
            </ModuleGuard>
          }
        />
        <Route
          path="employees"
          element={
            <ModuleGuard module="user_management">
              <PermissionOnly permission="users.read">
                <EmployeesPage />
              </PermissionOnly>
            </ModuleGuard>
          }
        />
        <Route
          path="clients"
          element={
            <WorkspaceGuard module="clients">
              <PermissionOnly permission="users.read">
                <EmployeesPage key="clients" scope="clients" />
              </PermissionOnly>
            </WorkspaceGuard>
          }
        />
        <Route path="live-location" element={<EmployeeTrackingPage />} />
        <Route path="live-location/me" element={<EmployeeTrackingPage self />} />
        <Route path="employees/:employeeId/tracking" element={<LegacyTrackingLink />} />
        <Route path="employee-tracking" element={<LegacyTrackingLink />} />
        <Route path="my-tracking" element={<LegacyTrackingLink self />} />
        <Route path="my-location-tracking" element={<LegacyTrackingLink self />} />
        <Route
          path="departments"
          element={
            <ModuleGuard module="departments">
              <PermissionOnly permission="users.read">
                <DepartmentRoute />
              </PermissionOnly>
            </ModuleGuard>
          }
        />
        <Route
          path="stages"
          element={
            <ModuleGuard module="manage_stages">
              <PermissionOnly permission="settings.manage">
                <StagesRoute />
              </PermissionOnly>
            </ModuleGuard>
          }
        />
        <Route
          path="configuration"
          element={
            <ModuleGuard module="configuration">
              <ConfigurationPage />
            </ModuleGuard>
          }
        />
        <Route
          path="configuration/:tab"
          element={
            <ModuleGuard module="configuration">
              <ConfigurationPage />
            </ModuleGuard>
          }
        />
        <Route
          path="money-management"
          element={
            <ModuleGuard module="money_management">
              <MoneyManagementPage />
            </ModuleGuard>
          }
        />
        <Route
          path="money-management/projects/:projectId"
          element={
            <ModuleGuard module="money_management">
              <ProjectMoneyDetailPage />
            </ModuleGuard>
          }
        />
        <Route
          path="employee-money-management"
          element={
            <InternalOnly>
              <ModuleGuard module="employee_money_management">
                <EmployeeMoneyManagementPage />
              </ModuleGuard>
            </InternalOnly>
          }
        />
        <Route path="wallet-passbook" element={<PlanFeatureGuard feature="money_management"><InternalOnly><WalletPassbookPage /></InternalOnly></PlanFeatureGuard>} />
        <Route
          path="company-expenses"
          element={
            <ModuleGuard module="company_expenses">
              <PermissionOnly permission="reports.read">
                <CompanyExpensesPage />
              </PermissionOnly>
            </ModuleGuard>
          }
        />
        <Route
          path="expense-types"
          element={
            <ModuleGuard module="expense_types">
              <PermissionOnly permission="settings.manage">
                <ExpenseTypesRoute />
              </PermissionOnly>
            </ModuleGuard>
          }
        />
        <Route
          path="vendors"
          element={
            <ModuleGuard module="vendors">
              <PermissionOnly permission="vendors.read">
                <VendorsPage />
              </PermissionOnly>
            </ModuleGuard>
          }
        />
        <Route
          path="purchases"
          element={
            <PlanFeatureGuard feature="purchases">
              <ModuleGuard module="purchases" feature="purchases">
                <PurchasesPage />
              </ModuleGuard>
            </PlanFeatureGuard>
          }
        />
        <Route
          path="reports"
          element={
            <ModuleGuard module="financial_reports">
              <PermissionOnly permission="reports.read">
                <ReportsPage />
              </PermissionOnly>
            </ModuleGuard>
          }
        />
        <Route
          path="tools/boq-calculator"
          element={
            <InternalOnly>
              <WorkspaceGuard module="tools"><BoqCalculatorPage /></WorkspaceGuard>
            </InternalOnly>
          }
        />
        <Route
          path="tools/construction-calculators/:calculatorId?"
          element={<WorkspaceGuard module="tools"><ConstructionCalculatorsPage /></WorkspaceGuard>}
        />
        <Route
          path="financial-reports"
          element={
            <ModuleGuard module="financial_reports">
              <PermissionOnly permission="reports.read">
                <FinancialReportsPage />
              </PermissionOnly>
            </ModuleGuard>
          }
        />
        <Route
          path="project-expense-report"
          element={
            <ModuleGuard module="financial_reports">
              <PermissionOnly permission="reports.read">
                <ProjectExpenseReportPage />
              </PermissionOnly>
            </ModuleGuard>
          }
        />
        <Route
          path="labours"
          element={
            <WorkspaceGuard module="labour_register">
              <LabourManagementPage />
            </WorkspaceGuard>
          }
        />
        <Route
          path="labour-attendance"
          element={
            <WorkspaceGuard module="labour_records">
              <LabourAttendancePage />
            </WorkspaceGuard>
          }
        />
        <Route
          path="labour-payments"
          element={
            <WorkspaceGuard module="labour_payments">
              <Navigate to="/labour-attendance" replace />
            </WorkspaceGuard>
          }
        />
        <Route
          path="attendance"
          element={
            <PlanFeatureGuard feature="labour_attendance">
              <WorkspaceGuard module="labour_records">
                <ProjectAttendancePage />
              </WorkspaceGuard>
            </PlanFeatureGuard>
          }
        />
        <Route
          path="employee-attendance"
          element={<EmployeeAttendanceRoute />}
        />
        <Route
          path="my-attendance"
          element={
            <PlanFeatureGuard feature="employee_attendance_automation">
              <PersonalAttendanceRoute />
            </PlanFeatureGuard>
          }
        />
        <Route path="leave-approvals" element={<WorkspaceGuard module="leave_approvals"><EmployeeLeaveApprovalsSection /></WorkspaceGuard>} />
        <Route path="my-salary" element={<EmployeeSalaryGuard />} />
        <Route path="historical-records" element={<PlanHistoryPage />} />
        {/* Payroll Management routes */}
        <Route path="employee-payments" element={<LegacyEmployeePaymentsRoute />} />
        <Route
          path="payroll"
          element={
            <PlanFeatureGuard feature="payroll_management"><AnyPermission permissions={["payroll.view"]}>
              <Navigate to="/payroll/records" replace />
            </AnyPermission></PlanFeatureGuard>
          }
        />
        <Route
          path="payroll/configuration"
          element={
            <PlanFeatureGuard feature="payroll_management"><AnyPermission permissions={["payroll.view"]}>
              <PayrollConfigurationPage />
            </AnyPermission></PlanFeatureGuard>
          }
        />
        <Route
          path="payroll/calculation"
          element={
            <PlanFeatureGuard feature="payroll_management"><AnyPermission permissions={["payroll.view"]}>
              <PayrollCalculationPage />
            </AnyPermission></PlanFeatureGuard>
          }
        />
        <Route
          path="payroll/records"
          element={
            <PlanFeatureGuard feature="payroll_management"><AnyPermission permissions={["payroll.view"]}>
              <PayrollRecordsRoute />
            </AnyPermission></PlanFeatureGuard>
          }
        />
        <Route path="profile" element={<Navigate to="/settings#profile" replace />} />
        <Route
          path="notifications"
          element={
            <PlanFeatureGuard feature="notifications">
              <NotificationsPage />
            </PlanFeatureGuard>
          }
        />
        <Route path="settings" element={<SettingsPage />} />
        <Route
          path="settings/attendance"
          element={
            <PlanFeatureGuard feature="employee_attendance_automation">
              <AdminOnly>
                <SettingsPage allowCompanySettings />
              </AdminOnly>
            </PlanFeatureGuard>
          }
        />
        <Route
          path="settings/attendance-settings"
          element={
            <PlanFeatureGuard feature="employee_attendance_automation">
              <AdminOnly>
                <SettingsPage allowCompanySettings />
              </AdminOnly>
            </PlanFeatureGuard>
          }
        />
        <Route
          path="settings/shifts"
          element={
            <PlanFeatureGuard feature="employee_attendance_automation">
              <AdminOnly>
                <SettingsPage allowCompanySettings />
              </AdminOnly>
            </PlanFeatureGuard>
          }
        />
        <Route
          path="settings/shift-management"
          element={
            <PlanFeatureGuard feature="employee_attendance_automation">
              <AdminOnly>
                <SettingsPage allowCompanySettings />
              </AdminOnly>
            </PlanFeatureGuard>
          }
        />
        <Route
          path="settings/leaves"
          element={
            <PlanFeatureGuard feature="employee_attendance_automation">
              <AdminOnly>
                <SettingsPage allowCompanySettings />
              </AdminOnly>
            </PlanFeatureGuard>
          }
        />
        <Route
          path="settings/leave-settings"
          element={
            <PlanFeatureGuard feature="employee_attendance_automation">
              <AdminOnly>
                <SettingsPage allowCompanySettings />
              </AdminOnly>
            </PlanFeatureGuard>
          }
        />
        <Route
          path="settings/payroll"
          element={
            <PlanFeatureGuard feature="payroll_management">
              <AnyPermission permissions={["payroll.configure"]}>
                <PayrollSettingsPage />
              </AnyPermission>
            </PlanFeatureGuard>
          }
        />
        <Route
          path="settings/align-sidebar"
          element={
            <PlanFeatureGuard feature="settings">
              <SuperAdminOnly>
                <AlignSidebarPage />
              </SuperAdminOnly>
            </PlanFeatureGuard>
          }
        />
        <Route
          path="settings/office-admin"
          element={
            <PlanFeatureGuard feature="settings">
              <AdminOnly>
                <AdminSettingsPage />
              </AdminOnly>
            </PlanFeatureGuard>
          }
        />
        <Route
          path="settings/admin"
          element={
            <PlanFeatureGuard feature="settings">
              <SuperAdminOnly>
                <AdminSettingsPage />
              </SuperAdminOnly>
            </PlanFeatureGuard>
          }
        />
        <Route
          path="settings/office"
          element={
            <PlanFeatureGuard feature="settings">
              <AdminOnly>
                <AdminSettingsPage />
              </AdminOnly>
            </PlanFeatureGuard>
          }
        />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes></RouteModuleBoundary>
  );
}
