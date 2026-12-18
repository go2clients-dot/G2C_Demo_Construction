import { ModernSelect } from "../pages/NewProjectPage";

export interface VendorTypeDropdownOption {
  value: string;
  label: string;
}

export function VendorTypeDropdown({
  id,
  value,
  options,
  placeholder,
  onChange,
  disabled = false,
}: {
  id: string;
  value: string;
  options: VendorTypeDropdownOption[];
  placeholder: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return <ModernSelect id={id} value={value} options={options} placeholder={placeholder} onChange={onChange} disabled={disabled} />;
}
