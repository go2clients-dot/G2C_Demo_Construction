import { useEffect, useState } from "react";
import { API_URL } from "../../lib/api";

export type LeaveAttachment = { id: string; name: string; contentType: string };

export const leaveAttachmentAccept = ".jpg,.jpeg,.png,.webp,.gif,.heic,.heif,.bmp,.tif,.tiff,.avif,.pdf,.doc,.docx";

export function LeaveAttachments({ requestId, attachments }: { requestId: string; attachments: LeaveAttachment[] }) {
  return <AttachmentList items={attachments.map((item) => {
    const url = `${API_URL}/api/employee-attendance/leave/requests/${encodeURIComponent(requestId)}/attachments/${encodeURIComponent(item.id)}`;
    return { ...item, download: `${url}?download=1`, preview: url };
  })} />;
}

export function DraftLeaveAttachments({ files, onRemove }: { files: File[]; onRemove: (file: File) => void }) {
  const [urls, setUrls] = useState<Map<File, string>>(new Map());
  useEffect(() => {
    const next = new Map(files.map((file) => [
      file,
      URL.createObjectURL(/\.pdf$/i.test(file.name) ? file.slice(0, file.size, "application/pdf") : file),
    ]));
    setUrls(next);
    return () => next.forEach((url) => URL.revokeObjectURL(url));
  }, [files]);

  return <AttachmentList items={files.map((file, index) => ({
    id: String(index), name: file.name, contentType: /\.pdf$/i.test(file.name) ? "application/pdf" : file.type,
    preview: urls.get(file), download: urls.get(file), remove: () => onRemove(file),
  }))} />;
}

function AttachmentList({ items }: { items: (LeaveAttachment & { download?: string; preview?: string; remove?: () => void })[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  if (!items.length) return null;
  const selected = items.find(({ id }) => id === selectedId);
  const actionClass = "text-xs font-medium text-blue-700 hover:underline";
  return (
    <div className="mt-2 space-y-2">
      <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
        {items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-2 text-xs">
            <span className="min-w-0 flex-1 break-all text-slate-800">{item.name}</span>
            {item.preview && (item.contentType.startsWith("image/") || item.contentType === "application/pdf") && (
              <button type="button" className={actionClass} onClick={() => setSelectedId((id) => id === item.id ? null : item.id)}>
                {selectedId === item.id ? "Hide preview" : "Preview"}
              </button>
            )}
            {item.download && (!item.remove || /\.docx?$/i.test(item.name)) && (
              <a href={item.download} download={item.name} className={actionClass}>Download</a>
            )}
            {item.remove && <button type="button" className="text-xs font-medium text-red-700 hover:underline" onClick={() => {
              setSelectedId(null);
              item.remove?.();
            }}>Remove</button>}
          </li>
        ))}
      </ul>
      {selected?.preview && (selected.contentType.startsWith("image/") ? (
        <img src={selected.preview} alt={selected.name} className="mx-auto max-h-64 max-w-full rounded-lg object-contain" />
      ) : <iframe src={selected.preview} title={selected.name} className="h-64 w-full rounded-lg border border-slate-200" />)}
    </div>
  );
}
