// DOCUMENTS contains operational uploads and installation assets. Only the
// approved mobile release artifacts survive Reset Data.
export function isOperationalDocument(key: string) {
  return !/^releases\/mobile\/(?:metadata\.json|staging-v\d+\.json|(?:g2c-construction|tavattam-tracking)-(?:latest|v\d+)\.apk)$/.test(key);
}
