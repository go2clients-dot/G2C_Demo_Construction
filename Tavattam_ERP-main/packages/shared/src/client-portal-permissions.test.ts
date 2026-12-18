import { describe, expect, it } from "vitest";
import {
  assertValidClientPortalPermissionConfiguration,
  clientPortalCompatibilityDefaults,
  clientPortalPermissionKeySchema,
  validateClientPortalPermissionDependencies,
} from "./client-portal-permissions";

describe("client portal permission registry", () => {
  it("rejects unknown permission keys", () => {
    expect(clientPortalPermissionKeySchema.safeParse("material_approval").success).toBe(false);
  });

  it("defines a backward-compatible valid default set", () => {
    expect(validateClientPortalPermissionDependencies(clientPortalCompatibilityDefaults)).toEqual([]);
    expect(() => assertValidClientPortalPermissionConfiguration(clientPortalCompatibilityDefaults)).not.toThrow();
  });

  it("reports dependent permissions when a prerequisite is disabled", () => {
    const values = { ...clientPortalCompatibilityDefaults, documents_drawings: false };
    expect(validateClientPortalPermissionDependencies(values)).toEqual(expect.arrayContaining([
      { permission: "document_drawing_approval", missing: "documents_drawings" },
      { permission: "request_document_changes", missing: "documents_drawings" },
      { permission: "download_documents", missing: "documents_drawings" },
    ]));
  });
});
