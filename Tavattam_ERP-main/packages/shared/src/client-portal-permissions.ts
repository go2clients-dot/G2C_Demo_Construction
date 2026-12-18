import { z } from "zod";

export const clientPortalPermissionGroups = ["APPROVAL", "VIEWING", "INTERACTION"] as const;
export type ClientPortalPermissionGroup = typeof clientPortalPermissionGroups[number];

export const clientPortalPermissionKeys = [
  "project_approval",
  "stage_approval",
  "document_drawing_approval",
  "project_details",
  "project_progress",
  "stage_progress",
  "gallery_images",
  "documents_drawings",
  "financial_summary",
  "payment_history",
  "outstanding_payments",
  "project_timeline",
  "view_payment_requests",
  "stage_redo_request",
  "request_document_changes",
  "download_documents",
  "make_payments_submit_proof",
] as const;

export type ClientPortalPermissionKey = typeof clientPortalPermissionKeys[number];

export interface ClientPortalPermissionDefinition {
  key: ClientPortalPermissionKey;
  label: string;
  group: ClientPortalPermissionGroup;
  compatibilityDefault: boolean;
  requires: readonly ClientPortalPermissionKey[];
}

export const clientPortalPermissionRegistry = [
  { key: "project_approval", label: "Project Approval", group: "APPROVAL", compatibilityDefault: true, requires: ["project_details"] },
  { key: "stage_approval", label: "Stage Approval", group: "APPROVAL", compatibilityDefault: true, requires: ["project_details", "stage_progress"] },
  { key: "document_drawing_approval", label: "Document & Drawing Approval", group: "APPROVAL", compatibilityDefault: true, requires: ["documents_drawings"] },
  { key: "project_details", label: "Project Details", group: "VIEWING", compatibilityDefault: true, requires: [] },
  { key: "project_progress", label: "Project Progress", group: "VIEWING", compatibilityDefault: true, requires: ["project_details"] },
  { key: "stage_progress", label: "Stage Progress", group: "VIEWING", compatibilityDefault: true, requires: ["project_details"] },
  { key: "gallery_images", label: "Gallery Images", group: "VIEWING", compatibilityDefault: true, requires: ["project_details"] },
  { key: "documents_drawings", label: "Documents & Drawings", group: "VIEWING", compatibilityDefault: true, requires: ["project_details"] },
  { key: "financial_summary", label: "Financial Summary", group: "VIEWING", compatibilityDefault: true, requires: ["project_details"] },
  { key: "payment_history", label: "Payment History", group: "VIEWING", compatibilityDefault: true, requires: ["financial_summary"] },
  { key: "outstanding_payments", label: "Outstanding Payments", group: "VIEWING", compatibilityDefault: true, requires: ["project_details"] },
  { key: "project_timeline", label: "Project Timeline", group: "VIEWING", compatibilityDefault: true, requires: ["project_details"] },
  { key: "view_payment_requests", label: "View Payment Requests", group: "VIEWING", compatibilityDefault: true, requires: ["outstanding_payments"] },
  { key: "stage_redo_request", label: "Stage Redo Request", group: "INTERACTION", compatibilityDefault: true, requires: ["stage_approval"] },
  { key: "request_document_changes", label: "Request Document Changes", group: "INTERACTION", compatibilityDefault: true, requires: ["documents_drawings"] },
  { key: "download_documents", label: "Download Documents", group: "INTERACTION", compatibilityDefault: true, requires: ["documents_drawings"] },
  { key: "make_payments_submit_proof", label: "Make Payments / Submit Payment Proof", group: "INTERACTION", compatibilityDefault: true, requires: ["view_payment_requests", "outstanding_payments"] },
] as const satisfies readonly ClientPortalPermissionDefinition[];

export const clientPortalPermissionKeySchema = z.enum(clientPortalPermissionKeys);
export const clientPortalPermissionValuesSchema = z.record(clientPortalPermissionKeySchema, z.boolean());

export type ClientPortalPermissionValues = Record<ClientPortalPermissionKey, boolean>;

export const clientPortalCompatibilityDefaults: ClientPortalPermissionValues = Object.fromEntries(
  clientPortalPermissionRegistry.map((permission) => [permission.key, permission.compatibilityDefault]),
) as ClientPortalPermissionValues;

// Keep the stored keys so existing per-project grants and historical records retain their meaning.
export const clientPortalPermissionControls = [
  { key: "project_approval", label: "Project Approval", group: "Approval Permissions", keys: ["project_approval"] },
  { key: "stage_approval", label: "Stage Approval", group: "Approval Permissions", keys: ["stage_approval"] },
  { key: "project_details", label: "Project Details", group: "Project Access", keys: ["project_details"] },
  { key: "project_progress", label: "Project & Stage Progress", group: "Project Access", keys: ["project_progress", "stage_progress"] },
  { key: "gallery_images", label: "Project Gallery", group: "Project Access", keys: ["gallery_images"] },
  { key: "financial_summary", label: "Financial Summary", group: "Financial Access", keys: ["financial_summary", "outstanding_payments"] },
  { key: "payment_history", label: "Payment History", group: "Financial Access", keys: ["payment_history"] },
  { key: "view_payment_requests", label: "Payment Requests", group: "Financial Access", keys: ["view_payment_requests"] },
  { key: "make_payments_submit_proof", label: "Make Payments / Submit Proof", group: "Financial Access", keys: ["make_payments_submit_proof"] },
  { key: "stage_redo_request", label: "Request Stage Rework", group: "Interaction Permissions", keys: ["stage_redo_request"] },
] as const satisfies readonly { key: ClientPortalPermissionKey; label: string; group: string; keys: readonly ClientPortalPermissionKey[] }[];

export const clientPortalNewClientDefaults = Object.fromEntries(
  clientPortalPermissionKeys.map((key) => [key, false]),
) as ClientPortalPermissionValues;

export interface ClientPortalPermissionDependencyIssue {
  permission: ClientPortalPermissionKey;
  missing: ClientPortalPermissionKey;
}

export function validateClientPortalPermissionDependencies(
  values: ClientPortalPermissionValues,
): ClientPortalPermissionDependencyIssue[] {
  const issues: ClientPortalPermissionDependencyIssue[] = [];
  for (const permission of clientPortalPermissionRegistry) {
    if (!values[permission.key]) continue;
    for (const required of permission.requires) {
      if (!values[required]) issues.push({ permission: permission.key, missing: required });
    }
  }
  return issues;
}

export function assertValidClientPortalPermissionConfiguration(
  values: ClientPortalPermissionValues,
): void {
  const parsed = clientPortalPermissionValuesSchema.safeParse(values);
  if (!parsed.success) throw new Error("Invalid client portal permission configuration");
  const issues = validateClientPortalPermissionDependencies(parsed.data);
  if (issues.length > 0) {
    const first = issues[0]!;
    throw new Error(`Permission '${first.permission}' requires '${first.missing}'`);
  }
}
