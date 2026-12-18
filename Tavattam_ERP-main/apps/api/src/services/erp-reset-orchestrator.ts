import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { ApiError } from "../lib/http";
import type { Env } from "../types";
import { activeReset, advanceResetFromWorkflow, type ResetWorkflowState } from "./erp-reset.service";

export type ResetWorkflowParams = { jobId: string };

const workflowContext = (env: Env) => ({ env, req: { header: () => undefined } });

/**
 * Durable server-side continuation for Safe Reset Data. Each checkpoint is a
 * Workflow step, while the authoritative state remains in erp_reset_jobs and
 * the existing reset checkpoints and R2 cleanup stages.
 */
export class ErpResetWorkflow extends WorkflowEntrypoint<Env, ResetWorkflowParams> {
  override async run(event: Readonly<WorkflowEvent<ResetWorkflowParams>>, step: WorkflowStep) {
    let iteration = 0;
    for (;;) {
      iteration += 1;
      const state = await step.do<ResetWorkflowState>(
        `advance reset checkpoint-${iteration}`,
        {
          retries: { limit: 3, delay: "5 seconds", backoff: "exponential" },
          timeout: "5 minutes",
        },
        async () => advanceResetFromWorkflow(workflowContext(this.env), event.payload.jobId),
      );
      if (state.phase === "COMPLETE" || state.phase === "FAILED") return state;
      // DRAINING intentionally waits between checks. Other checkpoints are
      // advanced immediately because the runner already bounds each call.
      if (state.phase === "DRAINING") await step.sleep(`wait for workspace drain-${iteration}`, "1 second");
      else if (state.reason) await step.sleep(`wait before checkpoint retry-${iteration}`, "5 seconds");
    }
  }
}

export async function ensureResetWorkflow(env: Env, jobId: string) {
  const workflow = env.ERP_RESET_WORKFLOW;
  if (!workflow) throw new ApiError(503, "RESET_ORCHESTRATION_UNAVAILABLE", "Server-side reset orchestration is not configured.");
  try {
    await workflow.create({ id: jobId, params: { jobId } });
  } catch (createError) {
    // A retry of the start request or the recovery cron may encounter the
    // already-created instance. Reuse it when healthy; restart only a
    // terminally interrupted instance with the same persisted job checkpoint.
    const instance = await workflow.get(jobId).catch(() => undefined);
    if (!instance) throw createError;
    const status = await instance.status();
    if (["queued", "running", "paused", "waiting", "waitingForPause"].includes(status.status)) return;
    if (status.status === "errored" || status.status === "terminated") {
      await instance.restart();
      return;
    }
    if (status.status === "complete") {
      const job = await activeReset(env);
      if (!job) return;
      // A Workflow can finish after the Worker has persisted an active
      // checkpoint (for example after a platform interruption). The DB
      // checkpoint is authoritative and every stage is idempotent, so resume
      // the same instance instead of leaving the reset stranded.
      await instance.restart();
      return;
    }
    throw createError;
  }
}

export async function ensureActiveResetWorkflow(env: Env) {
  if (!env.ERP_RESET_WORKFLOW) return;
  const job = await activeReset(env);
  if (job) await ensureResetWorkflow(env, job.id);
}
