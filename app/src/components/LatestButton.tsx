import { ArrowDown } from 'lucide-react';

/** Back to the end of a text that is being written, once the reader has scrolled up from it. */
export function LatestButton({ shown, onClick }: { shown: boolean; onClick: () => void }) {
  return (
    <div style={{ position: 'relative', height: 0, zIndex: 5 }}>
      <button
        type="button"
        onClick={onClick}
        aria-label="Go to the latest text"
        title="Go to the latest text"
        tabIndex={shown ? 0 : -1}
        aria-hidden={!shown}
        style={{
          position: 'absolute', bottom: 10, left: '50%', width: 32, height: 32, marginLeft: -16, borderRadius: '50%',
          display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
          background: 'var(--bg-raised)', border: '1px solid var(--border-strong)', color: 'var(--text)', boxShadow: 'var(--shadow-2)',
          opacity: shown ? 1 : 0, transform: shown ? 'none' : 'translateY(6px)', pointerEvents: shown ? 'auto' : 'none', transition: 'opacity 0.2s, transform 0.2s',
        }}
      >
        <ArrowDown size={15} />
      </button>
    </div>
  );
}
