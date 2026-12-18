import { Check, ChevronDown, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/utils";

export interface ProjectOptionItem {
  id: string;
  name: string;
  projectCode?: string;
}

interface ProjectMultiSelectDropdownProps {
  availableProjects: ProjectOptionItem[];
  selectedProjectIds: string[];
  onChange: (projectIds: string[]) => void;
  placeholder?: string;
  label?: string;
  required?: boolean;
}

export function ProjectMultiSelectDropdown({
  availableProjects,
  selectedProjectIds,
  onChange,
  placeholder = "Select Project(s)",
  label = "Assigned Project(s)",
  required = false,
}: ProjectMultiSelectDropdownProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [openUpwards, setOpenUpwards] = useState(false);
  const [search, setSearch] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  // Deduplicate projects by ID
  const uniqueProjects = useMemo(() => {
    const map = new Map<string, ProjectOptionItem>();
    for (const p of availableProjects) {
      if (p.id && !map.has(p.id)) {
        map.set(p.id, p);
      }
    }
    return Array.from(map.values());
  }, [availableProjects]);

  const filteredProjects = useMemo(() => {
    if (!search.trim()) return uniqueProjects;
    const q = search.toLowerCase();
    return uniqueProjects.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.projectCode && p.projectCode.toLowerCase().includes(q)),
    );
  }, [uniqueProjects, search]);

  // Click outside to close dropdown
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent | TouchEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsOpen(false);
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

  const toggleProject = (projectId: string) => {
    if (selectedProjectIds.includes(projectId)) {
      onChange(selectedProjectIds.filter((id) => id !== projectId));
    } else {
      onChange([...selectedProjectIds, projectId]);
    }
  };

  const removeProject = (e: React.MouseEvent, projectId: string) => {
    e.stopPropagation();
    onChange(selectedProjectIds.filter((id) => id !== projectId));
  };

  const clearAll = (e: React.MouseEvent) => {
    e.stopPropagation();
    onChange([]);
  };

  const toggleOpen = () => {
    if (isOpen) {
      setIsOpen(false);
      return;
    }
    const trigger = containerRef.current?.getBoundingClientRect();
    const dialog = containerRef.current?.closest("dialog")?.getBoundingClientRect();
    if (trigger) {
      const availableBelow = (dialog?.bottom ?? window.innerHeight) - trigger.bottom;
      const availableAbove = trigger.top - (dialog?.top ?? 0);
      const estimatedHeight = Math.min(300, 76 + Math.max(1, filteredProjects.length) * 36);
      setOpenUpwards(availableBelow < estimatedHeight && availableAbove > availableBelow);
    }
    setIsOpen(true);
    setSearch("");
  };

  const selectAll = (e: React.MouseEvent) => {
    e.stopPropagation();
    onChange(uniqueProjects.map((p) => p.id));
  };

  return (
    <div ref={containerRef} className="relative w-full">
      {label && (
        <label className="block text-xs font-semibold text-stone-700 mb-1">
          {label} {required && <span className="text-red-500">*</span>}
        </label>
      )}

      {/* Trigger Button */}
      <button
        type="button"
        onClick={toggleOpen}
        className={cn(
          "w-full min-h-[42px] rounded-lg border border-[#DCE3ED] bg-white px-3 py-2 text-left text-xs font-medium text-[#17243B] shadow-sm transition hover:border-[#345CF4]/50 focus:outline-none focus:ring-2 focus:ring-[#345CF4]/25 flex items-center justify-between gap-2",
          isOpen && "border-[#345CF4] ring-1 ring-[#345CF4]/25",
        )}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
      >
        <div className="flex flex-wrap gap-1.5 items-center flex-1 min-w-0">
          {selectedProjectIds.length === 0 ? (
            <span className="text-stone-400 font-normal">{placeholder}</span>
          ) : (
            selectedProjectIds.map((id) => {
              const proj = uniqueProjects.find((p) => p.id === id);
              if (!proj) return null;
              return (
                <span
                  key={id}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#345CF4]/20 bg-[#345CF4]/10 px-2 py-0.5 text-xs font-medium text-[#345CF4]"
                >
                  <span className="truncate max-w-[150px]">{proj.name}</span>
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={(e) => removeProject(e, id)}
                    className="cursor-pointer p-0.5 text-[#345CF4]/60 hover:text-[#345CF4]"
                    title={`Remove ${proj.name}`}
                  >
                    <X size={11} />
                  </span>
                </span>
              );
            })
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {selectedProjectIds.length > 0 && (
            <span
              role="button"
              tabIndex={0}
              onClick={clearAll}
              className="grid h-5 w-5 place-items-center rounded-full text-[#69768B] transition hover:bg-[#345CF4]/10 hover:text-[#345CF4]"
              title="Clear all selected projects"
            >
              <X size={12} />
            </span>
          )}
          <ChevronDown
            size={16}
            className={cn(
              "text-[#69768B] transition-transform duration-150",
              isOpen && "rotate-180 text-[#345CF4]",
            )}
          />
        </div>
      </button>

      {/* Dropdown Menu directly inside modal container */}
      {isOpen && (
        <div
          className={cn(
            "absolute left-0 z-50 w-full min-w-[260px] rounded-xl border border-[#E5EAF2] bg-white py-1.5 shadow-2xl animate-modal-pop",
            openUpwards ? "bottom-full mb-1.5" : "top-full mt-1.5",
          )}
          role="listbox"
          aria-multiselectable="true"
        >
          {/* Search box inside dropdown */}
          <div className="border-b border-[#E5EAF2] p-2">
            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-2.5 text-[#69768B]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search projects…"
                className="h-8 w-full rounded-lg border border-[#DCE3ED] bg-[#F8FAFC] pl-8 pr-3 text-xs text-[#17243B] focus:border-[#345CF4] focus:bg-white focus:outline-none focus:ring-0"
                autoFocus
                onClick={(e) => e.stopPropagation()}
              />
            </div>
          </div>

          {/* Quick Actions (Select all / Clear) */}
          {uniqueProjects.length > 1 && (
            <div className="flex items-center justify-between border-b border-[#E5EAF2] bg-[#F8FAFC]/70 px-3 py-1.5 text-[11px] text-[#69768B]">
              <span>
                {selectedProjectIds.length} of {uniqueProjects.length} selected
              </span>
              <div className="flex items-center gap-2">
                {selectedProjectIds.length < uniqueProjects.length && (
                  <button
                    type="button"
                    onClick={selectAll}
                    className="font-semibold text-[#345CF4] hover:underline"
                  >
                    Select all
                  </button>
                )}
                {selectedProjectIds.length > 0 && (
                  <button
                    type="button"
                    onClick={clearAll}
                    className="text-[#69768B] hover:text-[#345CF4] hover:underline"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Project Items List */}
          <div className="max-h-48 overflow-y-auto p-1 space-y-0.5 overscroll-contain">
            {filteredProjects.map((p) => {
              const isSelected = selectedProjectIds.includes(p.id);
              return (
                <label
                  key={p.id}
                  onClick={(e) => {
                    e.stopPropagation();
                  }}
                  className={cn(
                    "flex cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs transition-colors",
                    isSelected
                      ? "bg-[#345CF4] font-medium text-white"
                      : "text-[#17243B] hover:bg-[#F5F7FB]",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggleProject(p.id)}
                    className="h-4 w-4 cursor-pointer rounded border-[#DCE3ED] text-[#345CF4] accent-[#345CF4] focus:ring-[#345CF4]"
                  />
                  <span className="flex-1 truncate">{p.name}</span>
                </label>
              );
            })}

            {filteredProjects.length === 0 && (
              <p className="p-4 text-center text-xs text-stone-400 italic">
                No matching projects found
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
