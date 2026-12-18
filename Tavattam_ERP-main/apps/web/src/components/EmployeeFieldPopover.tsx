import { useLayoutEffect, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { cn } from "../lib/utils";

export function EmployeeFieldPopover({
  anchor, popup, width, children, className, role, label,
}: {
  anchor: RefObject<HTMLElement>;
  popup: RefObject<HTMLDivElement>;
  width?: number;
  children: ReactNode;
  className?: string;
  role?: string;
  label?: string;
}) {
  const dialog = anchor.current?.closest("dialog");
  useLayoutEffect(() => {
    const field = anchor.current;
    const menu = popup.current;
    if (!dialog || !field || !menu) return;

    function position() {
      if (!field || !menu || !dialog) return;
      const rect = field.getBoundingClientRect();
      const surface = dialog.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth;
      const viewport = window.visualViewport;
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportBottom = viewportTop + (viewport?.height ?? document.documentElement.clientHeight);
      const scrollArea = field.closest("[data-employee-scroll]")?.getBoundingClientRect();
      const availableTop = Math.max(viewportTop, scrollArea?.top ?? viewportTop);
      const availableBottom = Math.min(viewportBottom, scrollArea?.bottom ?? viewportBottom);
      const gap = 6;
      const padding = 8;
      const menuWidth = Math.min(width ?? rect.width, viewportWidth - padding * 2);
      const left = Math.max(padding, Math.min(rect.left, viewportWidth - menuWidth - padding));
      const below = availableBottom - rect.bottom - gap - padding;
      const above = rect.top - availableTop - gap - padding;
      menu.style.width = `${menuWidth}px`;
      menu.style.left = `${left - surface.left - dialog.clientLeft}px`;
      menu.style.maxHeight = "";
      const desiredHeight = menu.offsetHeight;
      const openAbove = below < desiredHeight && above > below;
      const height = Math.min(desiredHeight, Math.max(0, openAbove ? above : below));
      menu.style.maxHeight = `${height}px`;
      const top = openAbove ? rect.top - height - gap : rect.bottom + gap;
      menu.style.top = `${top - surface.top - dialog.clientTop}px`;
      const anchorHidden = rect.bottom <= availableTop || rect.top >= availableBottom;
      menu.style.visibility = anchorHidden ? "hidden" : "visible";
    }

    function repositionOnScroll(event: Event) {
      if (!(event.target instanceof Node) || !menu?.contains(event.target)) position();
    }

    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", repositionOnScroll, true);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", repositionOnScroll, true);
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
    };
  }, [anchor, popup, dialog, width]);

  return dialog ? createPortal(
    <div ref={popup} role={role} aria-label={label}
      className={cn("invisible absolute z-[5000] overflow-auto overscroll-contain rounded-xl border border-stone-200 bg-white shadow-xl", className)}>
      {children}
    </div>, dialog,
  ) : null;
}
