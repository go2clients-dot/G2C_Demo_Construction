import React, { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertCircle, RotateCcw } from "lucide-react";

interface Props {
  children: ReactNode;
  fallbackTitle?: string;
  onReset?: () => void;
  resetKey?: string;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public override state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public override componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("[ErrorBoundary caught exception]:", error, errorInfo);
  }

  public override componentDidUpdate(previous: Props) {
    if (this.state.hasError && previous.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null });
    }
  }

  public handleReset = () => {
    this.setState({ hasError: false, error: null });
    if (this.props.onReset) {
      this.props.onReset();
    } else {
      window.location.reload();
    }
  };

  public override render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-[280px] p-6 flex flex-col items-center justify-center text-center bg-white rounded-2xl border border-stone-200 shadow-xs m-4">
          <div className="h-12 w-12 rounded-full bg-red-100 flex items-center justify-center text-red-600 mb-3">
            <AlertCircle size={24} />
          </div>
          <h2 className="text-base font-bold text-stone-900 mb-1">
            {this.props.fallbackTitle || "Something went wrong loading this section"}
          </h2>
          <p className="text-xs text-stone-600 max-w-md mb-4">
            {this.state.error?.message || "An unexpected error occurred while rendering the page."}
          </p>
          <button
            type="button"
            onClick={this.handleReset}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition"
          >
            <RotateCcw size={14} /> Reload Workspace
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
