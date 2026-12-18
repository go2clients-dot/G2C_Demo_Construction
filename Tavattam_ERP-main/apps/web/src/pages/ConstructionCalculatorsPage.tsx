import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Blocks, Calculator, Columns3, Copy, Grid2X2, Layers3, PaintRoller, Plus, RotateCcw, Ruler, Shovel, TrendingUp, X } from "lucide-react";
import { Button, Card, Input } from "../components/ui";
import { calculatorInputReferences } from "../components/CalculatorInputReference";
import { constructionCalculators, displayedMeasure, fieldUnit, isMeasure, readForm, type Calculator as CalculatorDefinition, type Field, type ResultRow, type Units, type Values } from "../lib/construction-calculator-fields";
import { FOOT, INCH } from "../lib/construction-calculators";

const route = "/tools/construction-calculators";
const icons = [Blocks, Columns3, Layers3, Grid2X2, Grid2X2, PaintRoller, Shovel, TrendingUp, Blocks, Ruler];
const decimal = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 5 });
const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });

function formatResult(row: ResultRow, units: Units) {
  if (typeof row.value === "string") return row.value;
  const imperial = units === "imperial" ? { m: [FOOT, "ft"], mm: [INCH * 1000, "in"], "m²": [FOOT ** 2, "ft²"], "m³": [FOOT ** 3, "ft³"] } as const : undefined;
  if (row.unit === "INR") return currency.format(row.value);
  const conversion = imperial && row.unit && row.unit in imperial ? imperial[row.unit as keyof typeof imperial] : undefined;
  const value = row.value / (conversion?.[0] ?? 1);
  const display = value !== 0 && Math.abs(value) < 0.00001 ? value.toPrecision(3) : decimal.format(value);
  const unit = conversion?.[1] ?? row.unit;
  return unit ? `${display} ${unit}` : display;
}

function CalculatorField({ field, values, units, referenceField, set }: { field: Field; values: Values; units: Units; referenceField?: string; set: (key: string, value: Values[string]) => void }) {
  const stored = values[field.key];
  const measurement = isMeasure(field) ? displayedMeasure(field, stored, units) : undefined;
  const unit = fieldUnit(field.kind, units);
  const note = field.hint ?? (field.defaultValue !== undefined && field.kind !== "select" ? "Editable default" : undefined);
  const label = `${field.label}${unit && !(field.kind === "length" && units === "imperial") ? ` (${unit})` : ""}`;
  const labelText = <span className="text-xs font-semibold text-slate-700">{label}{field.optional && <span className="ml-1 font-normal text-slate-500">(optional)</span>}</span>;
  if (measurement && field.kind === "length" && units === "imperial") return <fieldset className="min-w-0" data-reference-field={referenceField}>
    <legend>{labelText}</legend>
    <div className="mt-1 grid grid-cols-2 gap-2">
      <Input type="number" inputMode="decimal" aria-label={`${field.label} in feet`} min="0" step="any" placeholder="ft" value={measurement.value} onChange={(event) => set(field.key, { ...measurement, value: event.currentTarget.value })} />
      <Input type="number" inputMode="decimal" aria-label={`${field.label} in inches`} min="0" max="11.99999999" step="any" placeholder="in" value={measurement.inches ?? ""} onChange={(event) => set(field.key, { ...measurement, inches: event.currentTarget.value })} />
    </div>
    {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
  </fieldset>;
  const textValue = typeof stored === "string" ? stored : String(field.defaultValue ?? "");
  return <label className="block min-w-0" data-reference-field={referenceField}>
    {labelText}
    {field.kind === "select" ? <select className="field mt-1" value={textValue} onChange={(event) => set(field.key, event.currentTarget.value)}>
      {field.options?.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select> : <Input className="mt-1" type={field.kind === "text" ? "text" : "number"} value={measurement?.value ?? textValue}
      inputMode={field.kind === "text" ? undefined : "decimal"} min={field.signed || field.kind === "text" ? undefined : "0"} step={field.kind === "text" ? undefined : "any"}
      onChange={(event) => set(field.key, measurement ? { ...measurement, value: event.currentTarget.value } : event.currentTarget.value)} />}
    {note && <span className="mt-1 block text-xs text-slate-500">{note}</span>}
  </label>;
}

function CalculatorEditor({ calculator }: { calculator: CalculatorDefinition }) {
  const navigate = useNavigate();
  const [units, setUnits] = useState<Units>("metric");
  const [values, setValues] = useState<Values>({});
  const [groups, setGroups] = useState<Record<string, Values[]>>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [copyMessage, setCopyMessage] = useState("");
  const [focusedField, setFocusedField] = useState<string>();
  const Reference = calculatorInputReferences[calculator.id];
  const form = calculator.form(values);
  let results: ReturnType<CalculatorDefinition["calculate"]> | undefined;
  let error = "";
  try {
    results = calculator.calculate(readForm(form, values, groups));
    if (results.groups.some((group) => group.rows.some(({ value }) => typeof value === "number" && !Number.isFinite(value)))) throw new Error("These inputs produce a quantity outside the supported range.");
  } catch (reason) {
    results = undefined;
    error = reason instanceof Error ? reason.message : "Check the measurement inputs.";
  }
  const hasInput = Object.keys(values).length > 0 || Object.keys(groups).length > 0;
  const set = (key: string, value: Values[string]) => {
    setCopyMessage("");
    setValues((current) => {
      const next = { ...current, [key]: value };
      if (calculator.id === "brick" && key === "unitType") for (const name of ["unitLength", "unitWidth", "unitHeight"]) delete next[name];
      if (calculator.id === "formwork" && key === "member") for (const name of ["lengthFaces", "widthFaces", "horizontal", "curved"]) delete next[name];
      return next;
    });
  };
  const copy = async () => {
    if (!results) return;
    const text = [calculator.title, ...results.groups.flatMap((group) => ["", group.title, ...group.rows.map((entry) => `${entry.label}: ${formatResult(entry, units)}`)]), "", results.formula, ...results.notes].join("\n");
    try { await navigator.clipboard.writeText(text); setCopyMessage("Results copied."); }
    catch { setCopyMessage("Could not copy automatically. Select the results to copy them."); }
  };
  const reset = () => { setValues({}); setGroups({}); setUnits("metric"); setAdvancedOpen(false); setCopyMessage(""); setFocusedField(undefined); };
  const fieldGrid = (fields: Field[], data: Values, update: (key: string, value: Values[string]) => void, group?: string) => <div className="grid gap-4 sm:grid-cols-2">
    {fields.map((entry) => <CalculatorField key={entry.key} field={entry} values={data} units={units} referenceField={Reference ? (group ? `${group}.${entry.key}` : entry.key) : undefined} set={update} />)}
  </div>;

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Button variant="ghost" onClick={() => navigate(route)}><ArrowLeft size={16} /> All calculators</Button>
      <Button variant="secondary" onClick={reset}><RotateCcw size={15} /> Reset</Button>
    </div>
    <header><h1 className="text-2xl font-bold tracking-tight text-slate-900">{calculator.title}</h1><p className="mt-1 text-sm text-slate-600">{calculator.description}</p></header>
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
      <Card className="space-y-5 p-4 sm:p-5" onFocus={Reference ? (event) => setFocusedField(event.target.closest<HTMLElement>("[data-reference-field]")?.dataset.referenceField) : undefined}
        onBlur={Reference ? () => setFocusedField(undefined) : undefined}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900">Inputs</h2>
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">Measurement units
            <select className="field w-auto" value={units} onChange={(event) => { setUnits(event.currentTarget.value as Units); setCopyMessage(""); }}><option value="metric">Metric</option><option value="imperial">Imperial</option></select>
          </label>
        </div>
        {fieldGrid(form.fields.filter((entry) => !entry.advanced), values, set)}
        {form.groups?.map((group) => {
          const entries = groups[group.key] ?? Array.from({ length: group.minimum ?? 0 }, () => ({}));
          const update = (next: Values[]) => { setCopyMessage(""); setGroups((current) => ({ ...current, [group.key]: next })); };
          return <section key={group.key} className="space-y-2 border-t border-slate-200 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">{group.label}</h3><Button variant="secondary" className="h-8" onClick={() => update([...entries, {}])}><Plus size={15} /> {group.add}</Button></div>
            {group.note && <p className="text-xs text-slate-500">{group.note}</p>}
            {entries.map((entry, index) => <div key={index} className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3">
              <div className="flex items-center justify-between"><span className="text-xs font-semibold text-slate-600">Entry {index + 1}</span>
                {entries.length > (group.minimum ?? 0) && <button type="button" className="grid size-8 place-items-center rounded text-slate-500 hover:bg-white hover:text-rose-700" aria-label={`Remove ${group.label.toLowerCase()} entry ${index + 1}`} onClick={() => update(entries.filter((_, i) => i !== index))}><X size={16} /></button>}
              </div>
              {fieldGrid(group.fields, entry, (key, value) => update(entries.map((current, i) => i === index ? { ...current, [key]: value } : current)), group.key)}
            </div>)}
          </section>;
        })}
        {form.fields.some((entry) => entry.advanced) && <details open={advancedOpen} onToggle={(event) => setAdvancedOpen(event.currentTarget.open)} className="border-t border-slate-200 pt-4">
          <summary className="cursor-pointer text-sm font-semibold text-slate-700">Advanced options and rates</summary>
          <div className="mt-4">{fieldGrid(form.fields.filter((entry) => entry.advanced), values, set)}</div>
        </details>}
      </Card>
      <div className="min-w-0 space-y-4">
      {Reference && <Reference values={values} focusedField={focusedField} hasOpenings={Boolean(groups.openings?.length)} />}
      <Card className="space-y-4 p-4 sm:p-5" aria-label="Calculation results">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-base font-semibold text-slate-900">Results</h2><Button variant="secondary" className="h-8" onClick={() => void copy()} disabled={!results}><Copy size={14} /> Copy Results</Button></div>
        {copyMessage && <p role="status" className="text-xs text-slate-600">{copyMessage}</p>}
        {results ? <>
          {results.groups.map((group) => <section key={group.title} className="space-y-1 border-t border-slate-200 pt-3">
            <h3 className="text-xs font-bold text-slate-800">{group.title}</h3>
            <dl>
              {group.rows.map((entry, index) => <div className="flex min-w-0 items-start justify-between gap-3 py-1.5 text-sm" key={`${entry.label}-${index}`}>
                <dt className="min-w-0 flex-1 text-slate-600">{entry.label}</dt><dd className="max-w-[60%] break-words text-right font-semibold tabular-nums text-slate-900">{formatResult(entry, units)}</dd>
              </div>)}
            </dl>
          </section>)}
          <div className="space-y-2 border-t border-slate-200 pt-3 text-xs leading-relaxed text-slate-600">
            <p className="rounded bg-blue-50 px-3 py-2 text-blue-900"><strong>Formula</strong><br />{results.formula}</p>
            {results.notes.map((note) => <p key={note}>{note}</p>)}
          </div>
        </> : <p role="status" className={`rounded-lg px-3 py-3 text-sm ${hasInput ? "bg-amber-50 text-amber-900" : "bg-slate-50 text-slate-600"}`}>{error || "Enter the required measurements to see the results."}</p>}
      </Card>
      </div>
    </div>
  </div>;
}

export function ConstructionCalculatorsPage() {
  const { calculatorId } = useParams();
  const navigate = useNavigate();
  const calculator = constructionCalculators.find(({ id }) => id === calculatorId);
  if (calculator) return <CalculatorEditor key={calculator.id} calculator={calculator} />;
  return <div className="space-y-5">
    <header><h1 className="text-2xl font-bold tracking-tight text-slate-900">Construction Calculators</h1><p className="mt-1 text-sm text-slate-600">Measure work and estimate materials, purchase quantities and costs.</p></header>
    {calculatorId && <p role="status" className="text-sm text-slate-600">Choose a calculator below.</p>}
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {constructionCalculators.map((entry, index) => {
        const Icon = icons[index] ?? Calculator;
        return <Card key={entry.id} className="flex h-full flex-col items-start gap-3 p-5">
          <span className="grid size-10 place-items-center rounded-lg bg-blue-50 text-blue-700"><Icon size={20} aria-hidden="true" /></span>
          <h2 className="text-base font-semibold text-slate-900">{entry.title}</h2><p className="flex-1 text-sm leading-relaxed text-slate-600">{entry.description}</p>
          <Button onClick={() => navigate(`${route}/${entry.id}`)} aria-label={`Calculate with ${entry.title}`}>Calculate</Button>
        </Card>;
      })}
    </div>
  </div>;
}
