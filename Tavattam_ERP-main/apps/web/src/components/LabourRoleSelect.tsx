import { Check, ChevronDown, Loader2, Plus, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { LabourRoleItem } from "@tavattam/shared";
import { api } from "../lib/api";
import { cn } from "../lib/utils";

interface LabourRoleSelectProps {
  value?: string | null;
  onChange: (roleId: string, role?: LabourRoleItem) => void;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
}

export function LabourRoleSelect({
  value,
  onChange,
  placeholder = "Select Role",
  required = false,
  disabled = false,
  className,
}: LabourRoleSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [roles, setRoles] = useState<LabourRoleItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [creatingSubmitting, setCreatingSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Fetch active roles
  const loadRoles = async () => {
    try {
      setLoading(true);
      const res = await api<{ items: LabourRoleItem[] }>("/labour-roles");
      setRoles(res.items || []);
    } catch {
      // Fallback
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRoles();
  }, []);

  // Selected role object
  const selectedRole = useMemo(() => {
    if (!value) return null;
    return roles.find((r) => r.id === value) || null;
  }, [value, roles]);

  // Clean searched text
  const trimmedSearch = search.trim();
  const searchLower = trimmedSearch.toLowerCase();

  // Filtered active roles:
  // When search field is empty, displays only existing active roles (or current selected if set).
  // When searching, displays matching existing active roles (or selected).
  const filteredRoles = useMemo(() => {
    return roles.filter((r) => {
      const isAllowed = r.status === "ACTIVE" || r.id === value;
      if (!isAllowed) return false;
      if (!searchLower) return true;
      return (
        r.name.toLowerCase().includes(searchLower) ||
        (r.description && r.description.toLowerCase().includes(searchLower))
      );
    });
  }, [roles, searchLower, value]);

  // Check if role name already exists in database (exact case-insensitive match, across BOTH active & inactive roles)
  const exactExistingRole = useMemo(() => {
    if (!trimmedSearch) return null;
    return roles.find(
      (r) => r.name.trim().toLowerCase() === searchLower,
    ) || null;
  }, [roles, trimmedSearch, searchLower]);

  // Dynamic add option should only be shown if:
  // 1. User typed a non-empty search string (length >= 2)
  // 2. Exact match does NOT exist (even inactive)
  const canShowDynamicAdd = Boolean(
    trimmedSearch && trimmedSearch.length >= 2 && !exactExistingRole && !creatingSubmitting
  );

  // Close dropdown on outside click or escape
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
        setErrorMsg("");
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsOpen(false);
        setErrorMsg("");
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("touchstart", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("touchstart", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  // Focus search input on open
  useEffect(() => {
    if (isOpen) {
      setTimeout(() => searchInputRef.current?.focus(), 50);
    }
  }, [isOpen]);

  const handleSelect = (role: LabourRoleItem) => {
    onChange(role.id, role);
    setIsOpen(false);
    setSearch("");
    setErrorMsg("");
  };

  // Direct create and select
  const handleDirectCreate = async (nameToCreate: string) => {
    const trimmed = nameToCreate.trim();
    if (!trimmed || trimmed.length < 2) {
      setErrorMsg("Role name must be at least 2 characters.");
      return;
    }

    // Safety check against case-insensitive duplicates
    const existing = roles.find(
      (r) => r.name.trim().toLowerCase() === trimmed.toLowerCase(),
    );
    if (existing) {
      if (existing.status === "ACTIVE") {
        handleSelect(existing);
        return;
      }
      setErrorMsg(`Role "${existing.name}" already exists but is inactive.`);
      return;
    }

    try {
      setCreatingSubmitting(true);
      setErrorMsg("");
      const res = await api<{ item?: LabourRoleItem; role?: LabourRoleItem }>("/labour-roles", {
        method: "POST",
        body: JSON.stringify({ name: trimmed }),
      });

      const newRole = res.item || res.role;
      if (newRole) {
        setRoles((prev) => [...prev, newRole]);
        onChange(newRole.id, newRole);
      }
      setIsOpen(false);
      setSearch("");
      setErrorMsg("");
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to create role");
    } finally {
      setCreatingSubmitting(false);
    }
  };

  return (
    <div ref={containerRef} className={cn("relative w-full", className)}>
      {/* Trigger Button */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          setIsOpen((prev) => !prev);
          if (isOpen) {
            setErrorMsg("");
          }
        }}
        className={cn(
          "flex h-10 w-full items-center justify-between rounded-xl border bg-white px-3 text-left text-xs sm:text-sm transition-all focus:outline-none focus:ring-2 focus:ring-[#345CF4]/20 focus:border-[#345CF4]",
          isOpen ? "border-[#345CF4] ring-2 ring-[#345CF4]/20" : "border-stone-200 hover:border-stone-300",
          disabled && "cursor-not-allowed bg-stone-50 text-stone-400 opacity-60",
        )}
      >
        <span className={cn("truncate", !selectedRole ? "text-stone-400" : "font-medium text-stone-900")}>
          {selectedRole ? selectedRole.name : placeholder}
        </span>
        <ChevronDown
          size={16}
          className={cn(
            "shrink-0 text-stone-400 transition-transform duration-150",
            isOpen && "rotate-180 text-[#345CF4]",
          )}
        />
      </button>

      {/* Hidden input to ensure native form validation works if required */}
      {required && (
        <input
          type="text"
          value={value || ""}
          required={required}
          onChange={() => {}}
          tabIndex={-1}
          aria-hidden="true"
          className="absolute inset-0 h-0 w-0 opacity-0 pointer-events-none"
        />
      )}

      {/* Dropdown Menu */}
      {isOpen && (
        <div className="absolute left-0 top-full z-50 mt-1.5 w-full min-w-[240px] rounded-2xl border border-[#E5EAF2] bg-white p-2 shadow-xl animate-in fade-in-50 zoom-in-95 duration-100">
          {/* Search input */}
          <div className="relative mb-2">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-stone-400" />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                if (errorMsg) setErrorMsg("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (canShowDynamicAdd) {
                    void handleDirectCreate(trimmedSearch);
                  } else if (filteredRoles.length > 0 && filteredRoles[0]) {
                    handleSelect(filteredRoles[0]);
                  }
                }
              }}
              placeholder="Search roles…"
              className="w-full rounded-lg border border-stone-200 bg-stone-50/80 py-1.5 pl-8 pr-7 text-xs text-stone-900 focus:border-[#345CF4] focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#345CF4]"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600"
              >
                <X size={13} />
              </button>
            )}
          </div>

          {errorMsg && (
            <div className="mb-2 rounded-lg bg-rose-50 p-2 text-[11px] font-medium text-rose-700">
              {errorMsg}
            </div>
          )}

          {/* Roles List */}
          <div className="max-h-48 overflow-y-auto space-y-0.5 pr-0.5">
            {loading ? (
              <div className="flex items-center justify-center py-4 text-xs text-stone-400">
                <Loader2 size={16} className="animate-spin mr-1.5 text-[#345CF4]" />
                <span>Loading roles…</span>
              </div>
            ) : filteredRoles.length > 0 ? (
              filteredRoles.map((role) => {
                const isSelected = role.id === value;
                return (
                  <button
                    key={role.id}
                    type="button"
                    onClick={() => handleSelect(role)}
                    className={cn(
                      "flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-colors select-none",
                      isSelected
                        ? "bg-[#345CF4]/10 text-[#345CF4] font-semibold"
                        : "text-stone-700 hover:bg-[#F5F7FB] hover:text-[#17243B]",
                    )}
                  >
                    <span className="truncate">{role.name}</span>
                    {isSelected && <Check size={14} className="shrink-0 text-[#345CF4]" />}
                  </button>
                );
              })
            ) : !canShowDynamicAdd ? (
              <div className="py-2.5 text-center text-xs text-stone-400">
                {exactExistingRole && exactExistingRole.status !== "ACTIVE"
                  ? `Role "${exactExistingRole.name}" exists but is inactive`
                  : "No matching roles found"}
              </div>
            ) : null}
          </div>

          {/* Dynamic "+ Add [role name]" option: only shown when user searches and exact match doesn't exist */}
          {canShowDynamicAdd && (
            <div className="mt-1.5 border-t border-stone-100 pt-1.5">
              <button
                type="button"
                onClick={() => void handleDirectCreate(trimmedSearch)}
                disabled={creatingSubmitting}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-[#345CF4] hover:bg-[#345CF4]/10 transition-colors disabled:opacity-50"
              >
                {creatingSubmitting ? (
                  <Loader2 size={15} className="shrink-0 animate-spin" />
                ) : (
                  <Plus size={15} className="shrink-0" />
                )}
                <span className="truncate">
                  {creatingSubmitting ? "Adding role…" : `+ Add "${trimmedSearch}"`}
                </span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
