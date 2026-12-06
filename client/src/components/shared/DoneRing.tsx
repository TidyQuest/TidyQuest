/** The ring in Today's summary card (and on each kiosk card): done out of everything due today */
export function DoneRing({ done, total, ofLabel, className = '' }: { done: number; total: number; ofLabel: string; className?: string }) {
  const r = 30;
  const c = 2 * Math.PI * r;
  const part = total > 0 ? Math.min(1, done / total) : 1;
  return (
    <div className={`today-ring ${className}`.trim()} aria-hidden="true">
      <svg viewBox="0 0 72 72">
        <circle cx="36" cy="36" r={r} className="today-ring-track" />
        {part > 0 && <circle cx="36" cy="36" r={r} className="today-ring-fill" strokeDasharray={`${c * part} ${c}`} />}
      </svg>
      <span className="today-ring-n">{done}<small>{ofLabel}</small></span>
    </div>
  );
}
