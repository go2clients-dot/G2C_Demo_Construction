import { ApiError } from "./http";
import type { AuthUser } from "../types";

export function assertIndependentEmploymentAction(
  actor: Pick<AuthUser, "role" | "employeeId">,
  ...employeeIds: readonly (string | null | undefined)[]
) {
  if (actor.role === "ADMIN" && actor.employeeId && employeeIds.includes(actor.employeeId)) {
    throw new ApiError(403, "SELF_EMPLOYMENT_ACTION_FORBIDDEN", "Another authorized administrator must make changes to your employment records.");
  }
}
