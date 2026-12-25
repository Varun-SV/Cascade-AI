import { Suspense, lazy, useEffect, useState } from 'react';
import Start, { Loading, PartLoaded } from './Start.js';
import { NAVIGATE_EVENT, currentWhere, navigateTo, type Where } from './lib/nav.js';
import { isDocsPath } from './docs/route.js';
import { OAUTH_AUTHORIZE_PATH } from './lib/oauthReturn.js';

// The docs are their own chunk: the chat app never downloads them, and a docs
// visitor never starts the chat app (no session fetch, no socket).
const DocsApp = lazy(() => import('./docs/DocsApp.js'));
const SharedChat = lazy(() => import('./components/SharedChat.js'));
const OAuthConsent = lazy(() => import('./components/OAuthConsent.js'));

/**
 * What to show for the address. The front page and the chat app are told apart in
 * Start, by who is signed in. Every page is a download of its own.
 */
export default function Root() {
  const [where, setWhere] = useState<Where>(currentWhere);
  useEffect(() => {
    const sync = () => setWhere(currentWhere());
    window.addEventListener('popstate', sync);
    window.addEventListener(NAVIGATE_EVENT, sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener(NAVIGATE_EVENT, sync);
    };
  }, []);

  const page = () => {
    if (isDocsPath(where.pathname)) return <DocsApp pathname={where.pathname} hash={where.hash} onNavigate={navigateTo} />;
    // Sign in with Cascade: an outside app's consent page. Its own surface, not the chat app.
    if (where.pathname === OAUTH_AUTHORIZE_PATH) return <OAuthConsent />;
    // A chat someone shared: read without signing in, and without starting the chat app.
    const shared = /^\/s\/([\w-]{10,64})\/?$/.exec(where.pathname);
    if (shared) return <SharedChat token={shared[1]!} />;
    return <Start />;
  };
  return <PartLoaded><Suspense fallback={<Loading />}>{page()}</Suspense></PartLoaded>;
}
