import { CheckCircle2, CircleAlert, X } from "lucide-react";

export interface ToastState {
  id: number;
  kind: "success" | "error";
  title: string;
  detail?: string;
}

export function ToastStack({
  items,
  dismiss
}: {
  items: ToastState[];
  dismiss: (id: number) => void;
}) {
  return (
    <div className="toast-stack" aria-live="polite">
      {items.map((toast) => (
        <div className={`toast toast--${toast.kind}`} key={toast.id}>
          {toast.kind === "success" ? <CheckCircle2 size={18} /> : <CircleAlert size={18} />}
          <div>
            <strong>{toast.title}</strong>
            {toast.detail ? <p>{toast.detail}</p> : null}
          </div>
          <button type="button" onClick={() => dismiss(toast.id)} aria-label="Dismiss">
            <X size={15} />
          </button>
        </div>
      ))}
    </div>
  );
}
