import { hasWorkspaceModule } from "@tavattam/shared";
import { Hono } from "hono";
import { approvalDecisionSchema, approvalRequestSchema } from "@tavattam/shared";
import { ApiError, parseJson } from "../lib/http";
import { sha256 } from "../lib/crypto";
import { prepareR2Upload } from "../lib/image-processing";
import { isAdministrativeRole } from "../lib/permissions";
import { assertProjectAccess, hasModulePermission, requirePermission, requireRole } from "../middleware/auth";
import type { AppBindings } from "../types";
import { requireClientPortalPermission } from "../services/client-portal-permissions.service";
import { activateProject } from "../services/project-activation.service";

export const documentRoutes = new Hono<AppBindings>();

documentRoutes.use("*", async (context, next) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  if (user.role === "CLIENT" && /\/documents(?:\/|$)/.test(context.req.path)) {
    throw new ApiError(403, "CLIENT_PORTAL_PERMISSION_DENIED", "Client document access is unavailable");
  }
  if (!context.req.path.includes("/documents")) {
    return await next();
  }
  if (user.role !== "CLIENT" && !hasModulePermission(user, "projects")) {
    throw new ApiError(403, "MODULE_ACCESS_DENIED", "You do not have permission to access this module.");
  }
  await next();
});

documentRoutes.get("/:projectId/documents", requirePermission("drawings.read"), async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  const supervisorClause = context.get("user").role === "SITE_SUPERVISOR" ? "AND d.category IN ('DRAWING','CONSTRUCTION_DRAWING','APPROVED_DRAWING')" : "";
  const result = await context.env.DB.prepare(`SELECT d.id, d.title, d.category, d.current_version currentVersion, d.created_at createdAt,
    dv.id versionId, dv.file_name fileName, dv.content_type contentType, dv.size_bytes sizeBytes, dv.notes, dv.created_at versionCreatedAt,
    u.display_name uploadedBy
    FROM project_documents d
    JOIN document_versions dv ON dv.document_id=d.id AND dv.version=d.current_version
    JOIN users u ON u.id=dv.uploaded_by
    WHERE d.project_id=? ${supervisorClause} ORDER BY d.created_at DESC`).bind(projectId).all();
  return context.json({ items: result.results });
});

documentRoutes.post("/:projectId/documents", requirePermission("drawings.upload"), async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  const body = await context.req.parseBody();
  const file = body.file;
  const title = String(body.title ?? "").trim();
  const category = String(body.category ?? "SUPPORTING_DOCUMENT").trim();
  if (!(file instanceof File) || !title) throw new ApiError(422, "FILE_REQUIRED", "A file and title are required");
  if (file.size > 20 * 1024 * 1024) throw new ApiError(422, "FILE_NOT_ALLOWED", "File type is not allowed or exceeds 20 MB");
  const documentId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const prepared = await prepareR2Upload(context.env.IMAGES, file, `projects/${projectId}/documents/${documentId}/v1/${versionId}`);
  const checksum = await sha256(prepared.body);
  const r2Key = prepared.r2Key;
  await context.env.DOCUMENTS.put(r2Key, prepared.body, { httpMetadata: { contentType: prepared.contentType }, customMetadata: { projectId, documentId, checksum } });
  try {
    await context.env.DB.batch([
      context.env.DB.prepare("INSERT INTO project_documents (id, project_id, category, title, created_by) VALUES (?, ?, ?, ?, ?)").bind(documentId, projectId, category, title, context.get("user").id),
      context.env.DB.prepare("INSERT INTO document_versions (id, document_id, version, r2_key, file_name, content_type, size_bytes, checksum, uploaded_by) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)").bind(versionId, documentId, r2Key, prepared.fileName, prepared.contentType, prepared.sizeBytes, checksum, context.get("user").id),
      context.env.DB.prepare("INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes) VALUES (?, ?, ?, 'DOCUMENT_UPLOADED', 'PROJECT_DOCUMENT', ?, ?)").bind(crypto.randomUUID(), projectId, context.get("user").id, documentId, title),
    ]);
  } catch (error) {
    await context.env.DOCUMENTS.delete(r2Key);
    throw error;
  }
  return context.json({ id: documentId, versionId }, 201);
});

documentRoutes.post("/:projectId/documents/:documentId/versions", requirePermission("drawings.upload"), async (context) => {
  const projectId = context.req.param("projectId");
  const documentId = context.req.param("documentId");
  await assertProjectAccess(context, projectId);
  const document = await context.env.DB.prepare("SELECT current_version FROM project_documents WHERE id=? AND project_id=?").bind(documentId, projectId).first<{ current_version: number }>();
  if (!document) throw new ApiError(404, "DOCUMENT_NOT_FOUND", "Document not found");
  const body = await context.req.parseBody();
  const file = body.file;
  const notes = String(body.notes ?? "").trim().slice(0, 1_000);
  if (!(file instanceof File)) throw new ApiError(422, "FILE_REQUIRED", "A revision file is required");
  if (file.size > 20 * 1024 * 1024) throw new ApiError(422, "FILE_NOT_ALLOWED", "File type is not allowed or exceeds 20 MB");
  const version = document.current_version + 1;
  const versionId = crypto.randomUUID();
  const prepared = await prepareR2Upload(context.env.IMAGES, file, `projects/${projectId}/documents/${documentId}/v${version}/${versionId}`);
  const checksum = await sha256(prepared.body);
  const r2Key = prepared.r2Key;
  await context.env.DOCUMENTS.put(r2Key, prepared.body, { httpMetadata: { contentType: prepared.contentType }, customMetadata: { projectId, documentId, checksum } });
  try {
    await context.env.DB.batch([
      context.env.DB.prepare("INSERT INTO document_versions (id, document_id, version, r2_key, file_name, content_type, size_bytes, checksum, notes, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(versionId, documentId, version, r2Key, prepared.fileName, prepared.contentType, prepared.sizeBytes, checksum, notes, context.get("user").id),
      context.env.DB.prepare("UPDATE project_documents SET current_version=? WHERE id=? AND current_version=?").bind(version, documentId, document.current_version),
      context.env.DB.prepare("INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes) VALUES (?, ?, ?, 'DOCUMENT_REVISION_UPLOADED', 'PROJECT_DOCUMENT', ?, ?)").bind(crypto.randomUUID(), projectId, context.get("user").id, documentId, notes),
    ]);
  } catch (error) {
    await context.env.DOCUMENTS.delete(r2Key);
    throw error;
  }
  return context.json({ id: versionId, version }, 201);
});

documentRoutes.get("/:projectId/approvals", requirePermission("projects.read"), async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  const user = context.get("user");
  if (user.role === "SITE_SUPERVISOR") throw new ApiError(403, "FORBIDDEN", "Site supervisors cannot view project approval records");
  const clientScope = user.role === "CLIENT" ? "AND ar.type='INITIAL_PROJECT_APPROVAL' AND ar.document_version_id IS NULL AND ar.assigned_approver_id=?" : "";
  if (user.role === "CLIENT") await requireClientPortalPermission(context, "project_approval", projectId);
  const result = await context.env.DB.prepare(`SELECT ar.id, ar.type, ar.status, ar.document_version_id documentVersionId, ar.notes,
    ar.decision_notes decisionNotes, ar.assigned_approver_id assignedApproverId, ar.created_at createdAt, ar.decided_at decidedAt,
    ar.requested_by requestedById, requester.display_name requestedBy, approver.display_name assignedApprover, d.title documentTitle, dv.version documentVersion
    FROM approval_requests ar
    JOIN users requester ON requester.id=ar.requested_by
    LEFT JOIN users approver ON approver.id=ar.assigned_approver_id
    LEFT JOIN document_versions dv ON dv.id=ar.document_version_id
    LEFT JOIN project_documents d ON d.id=dv.document_id
    WHERE ar.project_id=? ${clientScope} ORDER BY ar.created_at DESC`)
    .bind(projectId, ...(user.role === "CLIENT" ? [user.id] : [])).all();
  return context.json({ items: result.results });
});

documentRoutes.post("/:projectId/approvals", requirePermission("projects.read"), async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  const user = context.get("user");
  if (user.role === "CLIENT") throw new ApiError(403, "CLIENT_PORTAL_PERMISSION_DENIED", "Use the project or stage approval workflow");
  if (user.role === "SITE_SUPERVISOR") throw new ApiError(403, "FORBIDDEN", "Site supervisors cannot create approval requests");
  const input = await parseJson(context, approvalRequestSchema);
  if (input.documentVersionId) {
    const document = await context.env.DB.prepare("SELECT 1 FROM document_versions dv JOIN project_documents d ON d.id=dv.document_id WHERE dv.id=? AND d.project_id=?").bind(input.documentVersionId, projectId).first();
    if (!document) throw new ApiError(422, "DOCUMENT_VERSION_INVALID", "Document version does not belong to this project");
  }
  let approverId = input.assignedApproverId;
  if (approverId) {
    const targetUser = await context.env.DB.prepare("SELECT role FROM users WHERE id=?").bind(approverId).first<{ role: string }>();
    if (!targetUser || targetUser.role === "CLIENT") {
      throw new ApiError(422, "APPROVER_INVALID", "Assign an internal reviewer");
    }
  } else {
    const engineer = await context.env.DB.prepare(
      "SELECT u.id FROM project_employee_assignments a JOIN employees e ON e.id=a.employee_id JOIN users u ON u.id=e.user_id WHERE a.project_id=? AND a.role='CIVIL_ENGINEER' AND a.removed_at IS NULL AND u.is_active=1 LIMIT 1"
    ).bind(projectId).first<{ id: string }>();
    approverId = engineer?.id ?? user.id;
  }
  if (!approverId) throw new ApiError(422, "APPROVER_REQUIRED", "An approver is required");
  const id = crypto.randomUUID();
  const statements: D1PreparedStatement[] = [
    context.env.DB.prepare("INSERT INTO approval_requests (id, project_id, document_version_id, type, requested_by, assigned_approver_id, notes) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id, projectId, input.documentVersionId, input.type, user.id, approverId, input.notes),
    context.env.DB.prepare("INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes) VALUES (?, ?, ?, 'APPROVAL_REQUESTED', 'APPROVAL_REQUEST', ?, ?)").bind(crypto.randomUUID(), projectId, user.id, id, input.notes),
  ];
  await context.env.DB.batch(statements);
  return context.json({ id, status: "PENDING" }, 201);
});

documentRoutes.put("/:projectId/approvals/:approvalId", requirePermission("projects.read"), async (context) => {
  const { projectId, approvalId } = context.req.param();
  await assertProjectAccess(context, projectId);
  const user = context.get("user");
  if (user.role === "CLIENT") throw new ApiError(403, "CLIENT_PORTAL_PERMISSION_DENIED", "Use the project or stage approval workflow");
  const input = await parseJson(context, approvalRequestSchema);
  const approval = await context.env.DB.prepare(
    "SELECT requested_by requestedById, status FROM approval_requests WHERE id=? AND project_id=?",
  ).bind(approvalId, projectId).first<{ requestedById: string; status: string }>();
  if (!approval) throw new ApiError(404, "APPROVAL_NOT_FOUND", "Approval request not found");
  if (approval.requestedById !== user.id) throw new ApiError(403, "APPROVAL_FORBIDDEN", "Only the request creator can edit this request");
  if (approval.status !== "PENDING") throw new ApiError(409, "APPROVAL_ALREADY_DECIDED", "Only pending requests can be edited");
  const result = await context.env.DB.prepare(
    "UPDATE approval_requests SET document_version_id=?,type=?,notes=?,assigned_approver_id=? WHERE id=? AND project_id=? AND requested_by=? AND status='PENDING'",
  ).bind(input.documentVersionId, input.type, input.notes, input.assignedApproverId, approvalId, projectId, user.id).run();
  if (result.meta.changes !== 1) throw new ApiError(409, "APPROVAL_UPDATE_CONFLICT", "The request changed before it could be updated");
  return context.json({ id: approvalId, status: "PENDING" });
});

documentRoutes.post("/:projectId/approvals/:approvalId/cancel", requirePermission("projects.read"), async (context) => {
  const { projectId, approvalId } = context.req.param();
  await assertProjectAccess(context, projectId);
  const user = context.get("user");
  if (user.role === "CLIENT") throw new ApiError(403, "CLIENT_PORTAL_PERMISSION_DENIED", "Use the project or stage approval workflow");
  const result = await context.env.DB.prepare(
    "UPDATE approval_requests SET status='CANCELLED',decided_by=?,decided_at=CURRENT_TIMESTAMP,decision_notes='Cancelled by requester' WHERE id=? AND project_id=? AND requested_by=? AND status='PENDING'",
  ).bind(user.id, approvalId, projectId, user.id).run();
  if (result.meta.changes !== 1) {
    const approval = await context.env.DB.prepare("SELECT requested_by requestedById,status FROM approval_requests WHERE id=? AND project_id=?").bind(approvalId, projectId).first<any>();
    if (!approval) throw new ApiError(404, "APPROVAL_NOT_FOUND", "Approval request not found");
    if (approval.requestedById !== user.id) throw new ApiError(403, "APPROVAL_FORBIDDEN", "Only the request creator can cancel this request");
    throw new ApiError(409, "APPROVAL_ALREADY_DECIDED", "Only pending requests can be cancelled");
  }
  return context.json({ id: approvalId, status: "CANCELLED" });
});

documentRoutes.post("/:projectId/approvals/:approvalId/decision", requirePermission("projects.read"), async (context) => {
  const projectId = context.req.param("projectId");
  const approvalId = context.req.param("approvalId");
  await assertProjectAccess(context, projectId);
  const user = context.get("user");
  if (user.role === "CLIENT") throw new ApiError(403, "CLIENT_PORTAL_PERMISSION_DENIED", "Use the project or stage approval workflow");
  if (!hasWorkspaceModule(user, "approvals")) {
    throw new ApiError(403, "MODULE_ACCESS_DENIED", "Approvals access is required.");
  }
  const input = await parseJson(context, approvalDecisionSchema);
  const approval = await context.env.DB.prepare("SELECT type, status, requested_by requestedById, assigned_approver_id approverId FROM approval_requests WHERE id=? AND project_id=?").bind(approvalId, projectId).first<{ type: string; status: string; requestedById: string; approverId: string | null }>();
  if (!approval) throw new ApiError(404, "APPROVAL_NOT_FOUND", "Approval request not found");
  if (approval.requestedById === user.id && (!isAdministrativeRole(user.role) || approval.type === "INITIAL_PROJECT_APPROVAL")) {
    throw new ApiError(403, "SELF_APPROVAL_FORBIDDEN", "Request creators cannot decide their own request");
  }
  if (!isAdministrativeRole(user.role) && approval.approverId !== user.id) throw new ApiError(403, "APPROVAL_FORBIDDEN", "Only the assigned approver can decide this request");
  if (approval.status !== "PENDING") throw new ApiError(409, "APPROVAL_ALREADY_DECIDED", "Approval request has already been decided");
  if (approval.type === "INITIAL_PROJECT_APPROVAL" && input.status === "APPROVED") {
    const project = await context.env.DB.prepare("SELECT status FROM projects WHERE id=?").bind(projectId).first<{ status: string }>();
    if (project?.status !== "AWAITING_CLIENT_APPROVAL") throw new ApiError(409, "PROJECT_NOT_APPROVABLE", "Project is not awaiting client approval");
    await requireClientPortalPermission(context, "project_approval", projectId);
  }
  const statements = [
    context.env.DB.prepare("INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, 'DECIDE_APPROVAL', ?, ?)").bind(input.idempotencyKey, user.id, approvalId),
    context.env.DB.prepare("UPDATE approval_requests SET status=?, decided_by=?, decided_at=CURRENT_TIMESTAMP, decision_notes=? WHERE id=? AND status='PENDING'").bind(input.status, user.id, input.notes, approvalId),
    context.env.DB.prepare("INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes, after_json) VALUES (?, ?, ?, 'APPROVAL_DECIDED', 'APPROVAL_REQUEST', ?, ?, ?)").bind(crypto.randomUUID(), projectId, user.id, approvalId, input.notes, JSON.stringify({ status: input.status })),
  ];
  try { await context.env.DB.batch(statements); }
  catch { throw new ApiError(409, "APPROVAL_DECISION_CONFLICT", "Approval decision was already processed or retried"); }
  if (approval.type === "INITIAL_PROJECT_APPROVAL" && input.status === "APPROVED") {
    await activateProject(context.env.DB, { projectId, actorId: user.id, expectedStatus: "AWAITING_CLIENT_APPROVAL", source: "GENERIC_INITIAL_APPROVAL", reason: input.notes });
  }
  return context.json({ id: approvalId, status: input.status });
});

documentRoutes.get("/:projectId/documents/:documentId/download", requirePermission("drawings.read"), async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  const supervisorClause = context.get("user").role === "SITE_SUPERVISOR" ? "AND d.category IN ('DRAWING','CONSTRUCTION_DRAWING','APPROVED_DRAWING')" : "";
  const version = await context.env.DB.prepare(`SELECT dv.r2_key, dv.file_name, dv.content_type FROM document_versions dv JOIN project_documents d ON d.id=dv.document_id WHERE d.id=? AND d.project_id=? ${supervisorClause} ORDER BY dv.version DESC LIMIT 1`).bind(context.req.param("documentId"), projectId).first<{ r2_key: string; file_name: string; content_type: string }>();
  if (!version) throw new ApiError(404, "DOCUMENT_NOT_FOUND", "Document not found");
  const object = await context.env.DOCUMENTS.get(version.r2_key);
  if (!object) throw new ApiError(404, "FILE_NOT_FOUND", "Stored file is unavailable");
  return new Response(object.body, { headers: { "Content-Type": version.content_type, "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(version.file_name)}`, "Cache-Control": "private, no-store" } });
});

documentRoutes.delete("/:projectId/documents/:documentId", requireRole("SUPER_ADMIN"), async (context) => {
  const { projectId, documentId } = context.req.param();
  await assertProjectAccess(context, projectId);

  const document = await context.env.DB.prepare(
    "SELECT id, title FROM project_documents WHERE id = ? AND project_id = ?"
  ).bind(documentId, projectId).first<{ id: string; title: string }>();

  if (!document) throw new ApiError(404, "DOCUMENT_NOT_FOUND", "Document not found");

  const versions = await context.env.DB.prepare(
    "SELECT r2_key FROM document_versions WHERE document_id = ?"
  ).bind(documentId).all<{ r2_key: string }>();

  if (context.env.DOCUMENTS) {
    for (const v of versions.results ?? []) {
      if (v.r2_key) await context.env.DOCUMENTS.delete(v.r2_key).catch(() => {});
    }
  }

  await context.env.DB.batch([
    context.env.DB.prepare("DELETE FROM document_versions WHERE document_id = ?").bind(documentId),
    context.env.DB.prepare("DELETE FROM project_documents WHERE id = ? AND project_id = ?").bind(documentId, projectId),
  ]);

  return context.json({ success: true, message: `Document "${document.title}" deleted successfully` });
});
