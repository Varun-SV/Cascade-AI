// Where the desktop app remembers it has told the person that commands run
// without a sandbox on this computer (core/tools/jail/unsandboxed.ts): its own
// settings file, so the notice appears once per machine, not once per run.
// The core asks `seen()` when the first such command ends and `mark()` after
// showing it; a settings file that cannot be read counts as not seen, one that
// cannot be written as seen for this session.

export interface DesktopNoticeStore {
  seen(): boolean;
  mark(): void;
}

export const COMMANDS_NOTICE_KEY = 'commandsNoticeSeen';

export function desktopNoticeStore(
  load: () => Record<string, unknown>,
  save: (patch: Record<string, unknown>) => void,
): DesktopNoticeStore {
  let thisSession = false;
  return {
    seen: () => thisSession || load()[COMMANDS_NOTICE_KEY] === true,
    mark: () => {
      thisSession = true;
      save({ [COMMANDS_NOTICE_KEY]: true });
    },
  };
}
