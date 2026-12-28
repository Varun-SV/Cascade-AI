import { PanelLeft } from 'lucide-react';
import { useAppDispatch, useAppSelector, toggleSessionSidebar } from '../store/index.js';
import { CascadeMark } from '../components/CascadeMark.js';

/** The strip the window is moved by. Its own buttons are on it: at the left on macOS, at the right elsewhere. */
export function TitleBar({ canCollapse }: { canCollapse: boolean }) {
  const dispatch = useAppDispatch();
  const collapsed = useAppSelector((s) => s.app.sessionSidebarCollapsed);
  const mac = (window.cascade?.platform ?? 'darwin') === 'darwin';
  return (
    <header className="cx-title" style={{ paddingLeft: mac ? 82 : 17, paddingRight: mac ? 12 : 146 }}>
      <CascadeMark size={19} animate={false} />
      <b>Cascade</b>
      {canCollapse && (
        <button
          type="button" className="cx-icon" style={{ position: 'absolute', left: collapsed ? (mac ? 170 : 105) : 216 }}
          aria-pressed={collapsed} aria-label={collapsed ? 'Show the sidebar' : 'Hide the sidebar'} title={collapsed ? 'Show the sidebar' : 'Hide the sidebar'}
          onClick={() => dispatch(toggleSessionSidebar())}
        >
          <PanelLeft size={16} />
        </button>
      )}
    </header>
  );
}
