import { Suspense, type PropsWithChildren } from "react";
import { useLocation } from "react-router-dom";
import { ErrorBoundary } from "./ErrorBoundary";

export function RouteModuleBoundary({ children }: PropsWithChildren) {
  const { pathname } = useLocation();
  return (
    <ErrorBoundary fallbackTitle="This page could not load" resetKey={pathname}>
      <Suspense fallback={<div role="status" className="grid min-h-40 place-items-center text-sm text-stone-500">Loading page…</div>}>
        {children}
      </Suspense>
    </ErrorBoundary>
  );
}
