import { useEffect, useState } from 'react';
import { onSaveStatus, type SaveStatus } from '../engine/saveFile';

/** Says where an export went, on screen wherever the page is scrolled to. */
export function SaveToast() {
  const [status, setStatus] = useState<SaveStatus | null>(null);

  useEffect(() => onSaveStatus(setStatus), []);

  useEffect(() => {
    if (!status || status.kind === 'busy') return;
    const timer = window.setTimeout(() => setStatus(null), 8000);
    return () => window.clearTimeout(timer);
  }, [status]);

  if (!status) return null;
  return (
    <div
      role="status"
      data-testid="save-toast"
      className={`fixed inset-x-4 bottom-[calc(env(safe-area-inset-bottom,0px)+1.5rem)] z-50 mx-auto max-w-sm rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-4 py-3 text-xs leading-relaxed shadow-2xl break-words ${
        status.kind === 'failed' ? 'text-[#ef8484]' : 'text-[var(--text-primary)]'
      }`}
    >
      {status.message}
    </div>
  );
}
