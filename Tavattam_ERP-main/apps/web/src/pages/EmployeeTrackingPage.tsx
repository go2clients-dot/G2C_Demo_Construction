import { Navigate } from "react-router-dom";
import { useAuth } from "../auth";
import { canViewTeamLocation } from "../lib/employee-tracking-access";
import { LiveEmployeeTrackingPanel } from "../components/attendance/LiveEmployeeTrackingPanel";

export function EmployeeTrackingPage({ self = false }: { self?: boolean }) {
  const { user, hasPlanFeature } = useAuth();
  if (!user || user.role === "CLIENT" || !hasPlanFeature("employee_tracking") || !hasPlanFeature("employee_attendance_automation")) {
    return <Navigate to="/" replace />;
  }
  if (!self && canViewTeamLocation(user)) return <LiveEmployeeTrackingPanel />;
  return user.employeeId ? <LiveEmployeeTrackingPanel selfId={user.employeeId} /> : <Navigate to="/" replace />;
}
