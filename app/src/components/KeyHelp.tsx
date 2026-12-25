import { ExternalLink } from 'lucide-react';
import { KEY_PAGES, keyBelongsTo } from '@cascade/key-pages';

/**
 * Where the key for a provider comes from, and a word when the one pasted is plainly another
 * provider's. `provider` is the engine's name for it (`gemini`, not `google`).
 */
export function KeyHelp({ provider, name, apiKey = '' }: { provider: string; name: string; apiKey?: string }) {
  const page = KEY_PAGES[provider];
  const whose = keyBelongsTo(apiKey);
  const mistaken = whose && whose.type !== provider && provider !== 'openai-compatible' ? whose : undefined;
  return (
    <>
      {mistaken && (
        <div role="alert" style={{ fontSize: 12, color: 'var(--warning, #b7791f)', marginTop: 6 }}>
          This looks like a key from {mistaken.name}, not {name}.
        </div>
      )}
      {page && (
        <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 6 }}>
          No key yet?{' '}
          <button
            type="button" onClick={() => { void window.cascade?.browser?.openExternal(page.url); }}
            style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--accent)', fontSize: 'inherit', textDecoration: 'underline', display: 'inline-flex', alignItems: 'center', gap: 3 }}
          >
            Get one from {name} <ExternalLink size={11} aria-hidden="true" />
          </button>
          {' '}{page.how}
        </div>
      )}
    </>
  );
}
