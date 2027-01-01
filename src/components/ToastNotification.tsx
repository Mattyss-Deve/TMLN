import type { ToastMessage } from '../types/timeline';
import { StatusToastPill } from './ui/SurfacePrimitives';

interface ToastNotificationProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}

export function ToastNotification({ toasts, onDismiss }: ToastNotificationProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      style={{ top: 'calc(env(safe-area-inset-top, 28px) + 56px)' }}
      className="fixed left-1/2 -translate-x-1/2 z-[60] flex flex-col gap-2 w-[min(92vw,390px)] pointer-events-none"
      role="status"
      aria-live="polite"
    >
      {toasts.map((toast) => (
        <StatusToastPill
          key={toast.id}
          kind={toast.kind}
          title={toast.title}
          description={toast.description}
          onDismiss={() => onDismiss(toast.id)}
        />
      ))}
    </div>
  );
}
