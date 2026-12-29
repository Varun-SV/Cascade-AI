import { ArrowRight, Download, MonitorSmartphone, Share, Smartphone } from 'lucide-react';
import EnvironmentsSettings from '../components/EnvironmentsSettings.js';
import type { CloudConfig } from '../lib/api.js';
import { install, useInstall } from '../lib/install.js';
import Notifications from './Notifications.js';
import { PageHeading, PageTitle } from './parts.js';

/** This phone, and the person's computers that a run can work on. */
export default function DevicesPage({ config, onOpenContinue }: { config: CloudConfig; onOpenContinue: () => void }) {
  const how = useInstall();
  return (
    <>
      <PageTitle>Devices</PageTitle>
      <section aria-label="This phone" className="overflow-hidden rounded-2xl bg-card ring-1 ring-inset ring-elev/10">
        <div className="flex items-start gap-3 px-3.5 py-3">
          <Smartphone size={19} className="mt-0.5 shrink-0 text-ink-400" />
          <span className="min-w-0 flex-1 text-[15px] text-ink-50">
            {how === 'installed' ? 'Cascade is on your home screen' : 'Put Cascade on your home screen'}
            {how !== 'installed' && (
              <span className="mt-0.5 block text-[13px] leading-snug text-ink-400">
                {how === 'offered' ? 'It opens like an app, without the address bar.'
                  : how === 'share' ? <>In Safari, press <Share size={14} aria-hidden="true" className="inline align-[-2px]" /> <b className="font-medium text-ink-200">Share</b>, then <b className="font-medium text-ink-200">Add to Home Screen</b>. It opens like an app, and can then send you notifications.</>
                    : <>In your browser’s menu, choose <b className="font-medium text-ink-200">Install</b> or <b className="font-medium text-ink-200">Add to home screen</b>. It opens like an app, without the address bar.</>}
              </span>
            )}
          </span>
          {how === 'offered' && <button type="button" onClick={() => void install()} className="cz-btn cz-btn-sm h-9 shrink-0"><Download size={15} /> Install</button>}
        </div>
        <div className="border-t border-elev/10"><Notifications /></div>
      </section>

      <button type="button" onClick={onOpenContinue} className="mt-3 flex min-h-[60px] w-full items-center gap-3 rounded-2xl bg-card px-3.5 py-2.5 text-left ring-1 ring-inset ring-elev/10 active:bg-elev/[0.04]">
        <MonitorSmartphone size={19} className="shrink-0 text-ink-400" />
        <span className="min-w-0 flex-1 text-[15px] text-ink-50">Continue on another device<span className="block text-[13px] text-ink-400">Take a chat along with a short code</span></span>
        <ArrowRight size={16} className="shrink-0 text-ink-500" />
      </button>

      <PageHeading>Computers for your runs</PageHeading>
      <EnvironmentsSettings browserRelay={config.browserRelay === true} workspaceRelay={config.workspaceRelay === true} />
    </>
  );
}
