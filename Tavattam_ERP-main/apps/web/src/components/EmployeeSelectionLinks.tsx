export function EmployeeSelectionLinks({ onChange, disabled }: {
  onChange: (selected: boolean) => void;
  disabled?: boolean;
}) {
  const linkClass = "rounded text-xs font-semibold text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:text-slate-400 disabled:no-underline";
  return (
    <div className="flex justify-end gap-3">
      <button type="button" className={linkClass} disabled={disabled} onClick={() => onChange(true)}>Select All</button>
      <button type="button" className={linkClass} disabled={disabled} onClick={() => onChange(false)}>Deselect All</button>
    </div>
  );
}
