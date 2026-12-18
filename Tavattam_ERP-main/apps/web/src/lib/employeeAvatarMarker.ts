export function employeeMarkerInitials(name: string) {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  return [words[0], words.length > 1 ? words.at(-1) : undefined]
    .filter(Boolean).map((word) => Array.from(word!)[0]).join("").toLocaleUpperCase() || "?";
}

export function loadEmployeeMarkerPhoto(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const photo = new Image();
    photo.crossOrigin = "use-credentials";
    photo.onload = () => resolve(photo);
    photo.onerror = () => resolve(null);
    photo.src = url;
  });
}

export function createAvatarMarkerIcon(
  maps: typeof google.maps, name: string, color: string, selected: boolean, photo?: HTMLImageElement,
) {
  const size = selected ? 46 : 38;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size * 2;
  const context = canvas.getContext("2d");
  if (!context) return { path: maps.SymbolPath.CIRCLE, scale: 13, fillColor: color, fillOpacity: 1 };
  context.scale(2, 2);
  const center = size / 2;
  context.beginPath();
  context.arc(center, center, center - 2, 0, Math.PI * 2);
  context.fillStyle = color;
  context.fill();
  context.strokeStyle = "#fff";
  context.lineWidth = 2;
  context.stroke();
  if (photo) {
    const crop = Math.min(photo.naturalWidth, photo.naturalHeight);
    context.beginPath();
    context.arc(center, center, center - 5, 0, Math.PI * 2);
    context.clip();
    context.drawImage(photo, (photo.naturalWidth - crop) / 2, (photo.naturalHeight - crop) / 2,
      crop, crop, 5, 5, size - 10, size - 10);
  } else {
    context.fillStyle = "#fff";
    context.font = "600 13px system-ui";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(employeeMarkerInitials(name), center, center, size - 10);
  }
  return { url: canvas.toDataURL(), scaledSize: new maps.Size(size, size), anchor: new maps.Point(center, size + 2),
    labelOrigin: new maps.Point(center, size + 10) };
}
