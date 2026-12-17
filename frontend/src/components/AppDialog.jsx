import { useEffect, useRef } from 'react';

export default function AppDialog({ title, description, confirmLabel = 'Confirm', cancelLabel = 'Cancel', loading = false, danger = false, onConfirm, onCancel }) {
  const confirmRef = useRef(null);
  const dialogRef = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    confirmRef.current?.focus();
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !loading) onCancel();
      if (event.key === 'Tab') {
        event.preventDefault();
        const buttons = dialogRef.current?.querySelectorAll('button:not(:disabled)') || [];
        if (buttons.length) {
          const activeIndex = Array.from(buttons).indexOf(document.activeElement);
          const nextIndex = event.shiftKey ? (activeIndex <= 0 ? buttons.length - 1 : activeIndex - 1) : (activeIndex < 0 || activeIndex >= buttons.length - 1 ? 0 : activeIndex + 1);
          buttons[nextIndex].focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('keydown', onKeyDown); previous?.focus?.(); };
  }, [loading, onCancel]);

  return <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget && !loading) onCancel(); }}>
    <section ref={dialogRef} role="alertdialog" aria-modal="true" aria-labelledby="vingo-dialog-title" className="w-full max-w-md rounded-2xl bg-white p-6 text-gray-900 shadow-2xl dark:bg-zinc-900 dark:text-gray-100">
      <h2 id="vingo-dialog-title" className="text-xl font-bold">{title}</h2>
      <p className="mt-3 text-sm leading-6 text-gray-600 dark:text-gray-300">{description}</p>
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" disabled={loading} onClick={onCancel} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700 disabled:opacity-50 dark:border-zinc-700 dark:text-gray-200">{cancelLabel}</button>
        <button ref={confirmRef} type="button" disabled={loading} onClick={onConfirm} className={`rounded-lg px-4 py-2 text-sm font-bold text-white disabled:cursor-wait disabled:opacity-50 ${danger ? 'bg-red-600 hover:bg-red-700' : 'bg-[#ff4d2d] hover:bg-[#e64429]'}`}>{loading ? 'Please wait…' : confirmLabel}</button>
      </div>
    </section>
  </div>;
}
