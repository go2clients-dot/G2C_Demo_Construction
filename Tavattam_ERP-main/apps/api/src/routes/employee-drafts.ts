import { Hono, type Context } from "hono";
import { z } from "zod";
import { employeeDraftFormSchema, type EmployeeDraftForm } from "@tavattam/shared";
import { sha256 } from "../lib/crypto";
import { safeStorageSegment } from "../lib/file-upload";
import { ApiError } from "../lib/http";
import { prepareR2Upload } from "../lib/image-processing";
import { canAssignRole } from "../lib/permissions";
import { requireModule, requirePermission, requireRole } from "../middleware/auth";
import type { AppBindings } from "../types";

type DraftDocument = {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  checksum: string;
  key: string;
};

export type EmployeeDraftRow = {
  id: string;
  formData: string | null;
  role: EmployeeDraftForm["role"];
  version: number;
  files: string;
  completedUserId: string | null;
};

const saveDraftSchema = z.object({
  form: employeeDraftFormSchema,
  version: z.number().int().positive().optional(),
  documentIds: z.array(z.string().uuid()).default([]),
});

export const employeeDraftRoutes = new Hono<AppBindings>();
employeeDraftRoutes.use("*", requireModule("user_management"), requirePermission("users.read"), requirePermission("users.create"), requireRole("SUPER_ADMIN", "ADMIN", "OWNER"));

export async function findEmployeeDraft(context: Context<AppBindings>, id: string) {
  const draft = await context.env.DB.prepare(`SELECT id, form_data formData, role, version, documents files,
    completed_user_id completedUserId FROM employee_drafts WHERE id = ?`).bind(id).first<EmployeeDraftRow>();
  if (!draft || !canAssignRole(context.get("user").role, draft.role)) {
    throw new ApiError(404, "EMPLOYEE_DRAFT_NOT_FOUND", "Employee draft not found.");
  }
  return draft;
}

function openDraft(draft: EmployeeDraftRow) {
  if (draft.completedUserId) throw new ApiError(409, "EMPLOYEE_DRAFT_COMPLETED", "This draft has already been completed.");
  return draft;
}

export function employeeDraftConflict() {
  return new ApiError(409, "EMPLOYEE_DRAFT_CHANGED", "This draft has changed. Reopen it to see the latest version.");
}

function draftDocuments(draft?: EmployeeDraftRow): DraftDocument[] {
  return draft ? JSON.parse(draft.files) as DraftDocument[] : [];
}

function partitionDocuments(draft: EmployeeDraftRow | undefined, ids: string[]) {
  const documents = draftDocuments(draft);
  const keep = new Set(ids);
  if (ids.some((id) => !documents.some((document) => document.id === id))) {
    throw new ApiError(422, "INVALID_DRAFT_DOCUMENTS", "Select documents from this draft.");
  }
  return {
    kept: documents.filter((document) => keep.has(document.id)),
    removed: documents.filter((document) => !keep.has(document.id)),
  };
}

export async function removeEmployeeDraftFiles(context: Context<AppBindings>, documents: DraftDocument[]) {
  await Promise.all(documents.map(({ key }) => context.env.DOCUMENTS.delete(key).catch(() => undefined)));
}

export function prepareEmployeeDraftCompletion(
  context: Context<AppBindings>, draft: EmployeeDraftRow, userId: string, documentIds: string[],
) {
  const db = context.env.DB;
  const { kept, removed } = partitionDocuments(draft, documentIds);
  return {
    guard: db.prepare(`SELECT CASE WHEN EXISTS (
      SELECT 1 FROM employee_drafts WHERE id = ? AND version = ? AND completed_user_id IS NULL
    ) THEN 1 ELSE json('') END`).bind(draft.id, draft.version),
    statements: [
      ...kept.map((document) => db.prepare(`INSERT INTO user_documents
        (id, user_id, r2_key, file_name, content_type, size_bytes, checksum, uploaded_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(document.id, userId, document.key, document.fileName,
        document.contentType, document.sizeBytes, document.checksum, context.get("user").id)),
      db.prepare(`UPDATE employee_drafts SET completed_user_id = ?, form_data = NULL, documents = '[]',
        updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(userId, draft.id),
    ],
    removed,
  };
}

employeeDraftRoutes.get("/", async (context) => {
  const result = await context.env.DB.prepare(`SELECT id, json_extract(form_data, '$.fullName') name
    FROM employee_drafts WHERE completed_user_id IS NULL AND (role = 'EMPLOYEE' OR ? = 1)
    ORDER BY updated_at DESC, id`).bind(Number(canAssignRole(context.get("user").role, "ADMIN")))
    .all<{ id: string; name: string | null }>();
  context.header("Cache-Control", "no-store");
  return context.json({ items: result.results });
});

employeeDraftRoutes.get("/:draftId", async (context) => {
  const draft = openDraft(await findEmployeeDraft(context, context.req.param("draftId")));
  context.header("Cache-Control", "no-store");
  return context.json({
    id: draft.id, version: draft.version,
    form: JSON.parse(draft.formData!),
    documents: draftDocuments(draft).map(({ id, fileName }) => ({ id, fileName })),
  });
});

async function saveDraft(context: Context<AppBindings>, draft?: EmployeeDraftRow) {
  const data = await context.req.formData().catch(() => null);
  let raw: unknown;
  try { raw = JSON.parse(String(data?.get("draft") ?? "")); } catch { /* checked below */ }
  const result = saveDraftSchema.safeParse(raw);
  if (!data || !result.success) throw new ApiError(422, "INVALID_EMPLOYEE_DRAFT", "Employee draft details are invalid.");
  const { form, version, documentIds } = result.data;
  if (!canAssignRole(context.get("user").role, form.role)) {
    throw new ApiError(403, "ROLE_ASSIGNMENT_FORBIDDEN", "You cannot assign this role.");
  }
  if (draft && version !== draft.version) throw employeeDraftConflict();

  const { kept, removed } = partitionDocuments(draft, documentIds);
  const id = draft?.id ?? crypto.randomUUID();
  const uploaded: DraftDocument[] = [];
  try {
    for (const file of data.getAll("file")) {
      if (!(file instanceof File) || !["pdf", "jpg", "jpeg", "png", "webp"].includes(file.name.split(".").pop()?.toLowerCase() ?? "")) {
        throw new ApiError(422, "FILE_NOT_ALLOWED", "Documents must be PDF, JPG, JPEG or PNG files.");
      }
      const documentId = crypto.randomUUID();
      const prepared = await prepareR2Upload(context.env.IMAGES, file, `employee-drafts/${id}/${documentId}`);
      const document = {
        id: documentId, fileName: prepared.fileName, contentType: prepared.contentType,
        sizeBytes: prepared.sizeBytes, checksum: await sha256(prepared.body), key: prepared.r2Key,
      };
      await context.env.DOCUMENTS.put(document.key, prepared.body, { httpMetadata: { contentType: document.contentType } });
      uploaded.push(document);
    }

    const storedFiles = JSON.stringify([...kept, ...uploaded]);
    if (draft) {
      const saved = await context.env.DB.prepare(`UPDATE employee_drafts SET role = ?, form_data = ?, documents = ?,
        version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND version = ? AND completed_user_id IS NULL
        RETURNING id`).bind(form.role, JSON.stringify(form), storedFiles, id, version).first();
      if (!saved) throw employeeDraftConflict();
    } else {
      await context.env.DB.prepare("INSERT INTO employee_drafts (id, role, form_data, documents) VALUES (?, ?, ?, ?)")
        .bind(id, form.role, JSON.stringify(form), storedFiles).run();
    }
  } catch (error) {
    await removeEmployeeDraftFiles(context, uploaded);
    throw error;
  }

  await removeEmployeeDraftFiles(context, removed);
  return context.json({
    id, version: (draft?.version ?? 0) + 1,
    documents: [...kept, ...uploaded].map(({ id, fileName }) => ({ id, fileName })),
  }, draft ? 200 : 201);
}

employeeDraftRoutes.post("/", (context) => saveDraft(context));
employeeDraftRoutes.put("/:draftId", async (context) =>
  saveDraft(context, openDraft(await findEmployeeDraft(context, context.req.param("draftId")))));

employeeDraftRoutes.get("/:draftId/documents/:documentId/download", async (context) => {
  const draft = openDraft(await findEmployeeDraft(context, context.req.param("draftId")));
  const document = draftDocuments(draft).find(({ id }) => id === context.req.param("documentId"));
  const object = document && await context.env.DOCUMENTS.get(document.key);
  if (!document || !object) throw new ApiError(404, "DOCUMENT_NOT_FOUND", "Document file not found.");
  return new Response(object.body, { headers: {
    "Content-Type": document.contentType, "Content-Disposition": `attachment; filename="${safeStorageSegment(document.fileName)}"`,
    "Cache-Control": "no-store",
  } });
});

employeeDraftRoutes.delete("/:draftId", async (context) => {
  const draft = openDraft(await findEmployeeDraft(context, context.req.param("draftId")));
  const deleted = await context.env.DB.prepare(`DELETE FROM employee_drafts
    WHERE id = ? AND version = ? AND completed_user_id IS NULL RETURNING documents files`).bind(draft.id, draft.version)
    .first<{ files: string }>();
  if (!deleted) throw employeeDraftConflict();
  await removeEmployeeDraftFiles(context, JSON.parse(deleted.files) as DraftDocument[]);
  return context.body(null, 204);
});
