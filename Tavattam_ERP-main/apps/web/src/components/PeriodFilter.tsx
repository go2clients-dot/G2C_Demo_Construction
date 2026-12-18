import { Dropdown } from "./ui";

const periods = [
  { value: "TODAY", label: "Today" },
  { value: "THIS_WEEK", label: "This Week" },
  { value: "THIS_MONTH", label: "This Month" },
  { value: "CUSTOM", label: "Custom Range" },
  { value: "ALL_TIME", label: "All Time" },
] as const;

export type PeriodFilterValue = (typeof periods)[number]["value"];

export function PeriodFilter({ id, value, onChange }: {
  id: string;
  value: PeriodFilterValue;
  onChange: (value: PeriodFilterValue) => void;
}) {
  return <Dropdown id={id} ariaLabel="Period" value={value} options={[...periods]} placeholder="This Month"
    onChange={next => onChange(next as PeriodFilterValue)} />;
}
