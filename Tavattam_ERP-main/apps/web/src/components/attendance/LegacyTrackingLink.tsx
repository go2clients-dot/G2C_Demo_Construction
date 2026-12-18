import { Navigate, useLocation, useParams } from "react-router-dom";

export function LegacyTrackingLink({ self = false }: { self?: boolean }) {
  const { employeeId } = useParams();
  const { search } = useLocation();
  const query = new URLSearchParams(search);
  if (employeeId && !self) {
    query.set("employeeId", employeeId);
    query.set("tab", "timeline");
  }
  query.delete("mode");
  return <Navigate replace to={{ pathname: self ? "/live-location/me" : "/live-location", search: query.toString() }} />;
}
