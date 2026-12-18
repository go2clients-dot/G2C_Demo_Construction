export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // The Expo WebView downloads the blob asynchronously after intercepting the click.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
