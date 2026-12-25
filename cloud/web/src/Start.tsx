import { Component, Suspense, lazy, useCallback, useEffect, useState, type ReactNode } from 'react';
import { fetchConfig, fetchMe, type CloudConfig } from './lib/api.js';
import { reduceMotionEnabled } from './lib/prefs.js';
import { signedInLast, keepSignedIn } from './lib/signedIn.js';
import { initTheme } from './lib/theme.js';
import type { CloudUser } from './lib/types.js';

// The front page and the chat app are downloads of their own. The app is many times the size, and
// whoever is not signed in had to wait for all of it before the first word of the front page.
const loadApp = () => import('./App.js');
const loadLanding = () => import('./components/LandingPage.js');
const App = lazy(loadApp);
const LandingPage = lazy(loadLanding);

/** The same as in index.html, which shows it before any of this has arrived. */
export function Loading() {
  return (
    <div className="flex h-dvh items-center justify-center text-ink-400" role="status">
      <span className="shimmer-text text-sm font-medium">Loading Cascade…</span>
    </div>
  );
}

/** A part of the site that did not arrive, on a flaky network or after an update, is no blank page. */
export class PartLoaded extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-3 px-6 text-center text-sm text-ink-400" role="alert">
        Cascade could not be loaded. Your connection may have dropped.
        <button type="button" className="cz-btn" onClick={() => window.location.reload()}>Try again</button>
      </div>
    );
  }
}

/** The front page for whoever is not signed in, the chat app for whoever is. */
export default function Start() {
  const [config, setConfig] = useState<CloudConfig | null>(null);
  const [user, setUser] = useState<CloudUser | null | undefined>(undefined);

  // Fetched while the server is asked who this is, by what it said the last time.
  useState(() => { (signedInLast() ? loadApp() : loadLanding()).catch(() => { /* asked for again below, which says so */ }); });
  // The stored theme + density, following the OS while in "system" mode.
  useEffect(() => initTheme(), []);
  useEffect(() => {
    fetchConfig()
      .then(setConfig)
      .catch(() => setConfig({ githubEnabled: false, googleEnabled: false, googleClientId: null, devLoginEnabled: false }));
  }, []);

  const know = useCallback((who: CloudUser | null) => { keepSignedIn(!!who); setUser(who); }, []);
  const refreshMe = useCallback(() => { fetchMe().then((r) => know(r.user)).catch(() => setUser(null)); }, [know]);
  useEffect(() => { refreshMe(); }, [refreshMe]);

  if (user === undefined || config === null) return <Loading />;
  return user
    ? <App user={user} config={config} onSignedOut={() => know(null)} />
    : <LandingPage config={config} onDevLogin={refreshMe} reduceMotion={reduceMotionEnabled()} />;
}
