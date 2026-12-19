import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { ToastMessage } from '../types/studio';

interface StudioToastProps {
  toasts: ToastMessage[];
  onDismiss: (id: number) => void;
}

export function StudioToast({ toasts, onDismiss }: StudioToastProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      className="pointer-events-none fixed right-3 top-14 z-50 flex max-w-xs flex-col gap-2 sm:right-4"
      aria-live="polite"
    >
      {toasts.map((toast) => {
        const icon =
          toast.kind === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          ) : toast.kind === 'error' ? (
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          ) : (
            <Info className="h-4 w-4 shrink-0 text-sky-400" />
          );
        const border =
          toast.kind === 'success'
            ? 'border-emerald-500/40'
            : toast.kind === 'error'
              ? 'border-rose-500/50'
              : 'border-sky-500/40';

        return (
          <div
            key={toast.id}
            className={`pointer-events-auto flex items-start gap-2 rounded-md border ${border} bg-[#1c2029] px-3 py-2 text-xs text-[#e8eaee] shadow-lg`}
          >
            {icon}
            <span className="flex-1 leading-snug">{toast.message}</span>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
              className="shrink-0 text-[#8c95a6] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
