import { ACCOUNT_ID, targets } from "./deployment-targets.mjs";
import { getMigrationPlan, validateMigrationPlan } from "./migration-plan.mjs";

export function validateDeploymentRequest({ component, environment, branch, accountId }) {
  const target = targets[environment];
  if (!target) throw new Error("environment must be dev or production");
  if (!["api", "web"].includes(component)) throw new Error("component must be api or web");
  if (branch !== target.branch) throw new Error(`${environment} requires branch ${target.branch}`);
  if (accountId !== ACCOUNT_ID) throw new Error(`Cloudflare account must be ${ACCOUNT_ID}`);
  return target;
}

export function validateMigrationCompatibility(localNames, appliedNames) {
  const plan = getMigrationPlan({ localNames, appliedNames });
  const errors = validateMigrationPlan(plan).filter((error) => !error.includes("Duplicate migration prefixes"));
  if (errors.length) throw new Error(errors.join("; "));
  if (plan.pending.length || plan.unknownApplied.length) {
    throw new Error(`database schema is incompatible: pending=${plan.pending.length}, unknownApplied=${plan.unknownApplied.length}`);
  }
  return plan;
}
