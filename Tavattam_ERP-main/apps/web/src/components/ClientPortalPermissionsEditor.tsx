import {
  clientPortalPermissionControls,
  clientPortalPermissionRegistry,
  type ClientPortalPermissionKey,
  type ClientPortalPermissionValues,
} from "@tavattam/shared";
import { Check } from "lucide-react";
import { useState } from "react";

const groups = [...new Set(clientPortalPermissionControls.map(({ group }) => group))];
type PermissionControl = typeof clientPortalPermissionControls[number];

function normalizeEnabled(values: ClientPortalPermissionValues, key: ClientPortalPermissionKey): ClientPortalPermissionValues {
  const next = { ...values, [key]: true };
  const definition = clientPortalPermissionRegistry.find((item) => item.key === key)!;
  for (const required of definition.requires) {
    if (next[required]) continue;
    const control = clientPortalPermissionControls.find(({ keys }) => keys.some((key) => key === required));
    for (const key of control?.keys ?? [required]) Object.assign(next, normalizeEnabled(next, key));
  }
  return next;
}

function normalizeDisabled(values: ClientPortalPermissionValues, key: ClientPortalPermissionKey) {
  const next = { ...values, [key]: false };
  const disabled: ClientPortalPermissionKey[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const definition of clientPortalPermissionRegistry) {
      if (next[definition.key] && definition.requires.some((required) => !next[required])) {
        next[definition.key] = false;
        disabled.push(definition.key);
        changed = true;
      }
    }
  }
  return { next, disabled };
}

export function ClientPortalPermissionsEditor({ values, onChange, disabled = false }: {
  values: ClientPortalPermissionValues;
  onChange: (values: ClientPortalPermissionValues) => void;
  disabled?: boolean;
}) {
  const [dependencyNotice, setDependencyNotice] = useState("");
  const enabledCount = clientPortalPermissionControls.filter(({ keys }) => keys.every((key) => values[key])).length;

  const setControls = (controls: readonly PermissionControl[], enabled: boolean) => {
    if (disabled) return;
    let next = { ...values };
    const affected = new Set<ClientPortalPermissionKey>();
    for (const control of controls) {
      for (const key of control.keys) {
        if (enabled) {
          next = normalizeEnabled(next, key);
        } else {
          const result = normalizeDisabled(next, key);
          next = result.next;
          result.disabled.forEach((dependent) => affected.add(dependent));
        }
      }
    }
    onChange(next);
    const dependentLabels = clientPortalPermissionControls
      .filter((control) => !controls.includes(control) && control.keys.some((key) => affected.has(key)))
      .map(({ label }) => label);
    setDependencyNotice(dependentLabels.length
      ? `Also disabled because they depend on this permission: ${dependentLabels.join(", ")}.`
      : "");
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 sm:p-5" aria-label="Client Portal Permissions">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Client Portal Permissions</h3>
          <p className="mt-0.5 text-xs text-slate-500">{enabledCount} of {clientPortalPermissionControls.length} permissions enabled</p>
        </div>
        <div className="flex gap-2 text-xs font-semibold">
          <button type="button" disabled={disabled} onClick={() => setControls(clientPortalPermissionControls, true)} className="text-[#345CF4] hover:underline disabled:opacity-50">Select all</button>
          <span className="text-slate-300">|</span>
          <button type="button" disabled={disabled} onClick={() => setControls(clientPortalPermissionControls, false)} className="text-slate-600 hover:underline disabled:opacity-50">Clear all</button>
        </div>
      </div>
      {dependencyNotice && <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">{dependencyNotice}</div>}
      <div className="mt-4 space-y-4">
        {groups.map((group) => {
          const definitions = clientPortalPermissionControls.filter((item) => item.group === group);
          return (
            <fieldset key={group}>
              <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-600">{group}</legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {definitions.map((definition) => (
                  <label key={definition.key} className="flex min-h-10 cursor-pointer items-center gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 hover:border-blue-200">
                    <span className="relative grid size-4 shrink-0 place-items-center">
                      <input
                        type="checkbox"
                        checked={definition.keys.every((key) => values[key])}
                        ref={(input) => {
                          if (input) input.indeterminate = definition.keys.some((key) => values[key]) && !input.checked;
                        }}
                        disabled={disabled}
                        onChange={(event) => setControls([definition], event.target.checked)}
                        className="peer size-4 cursor-pointer appearance-none rounded-full border border-slate-400 bg-white checked:border-[#345CF4] checked:bg-[#345CF4] focus-visible:ring-2 focus-visible:ring-[#345CF4] focus-visible:ring-offset-2 indeterminate:border-[#345CF4] indeterminate:bg-[#345CF4] disabled:cursor-not-allowed disabled:opacity-50 forced-colors:appearance-auto"
                      />
                      <span aria-hidden="true" className="pointer-events-none absolute hidden h-0.5 w-2 rounded bg-white peer-indeterminate:block forced-colors:hidden" />
                      <Check size={12} aria-hidden="true" className="pointer-events-none absolute text-white opacity-0 peer-checked:opacity-100 forced-colors:hidden" />
                    </span>
                    <span>{definition.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          );
        })}
      </div>
    </section>
  );
}
