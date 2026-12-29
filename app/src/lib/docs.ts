import { cloudBaseUrl } from './cloudHandoff.js';

/** Opens a page in the person's own browser. */
export const openOnWeb = (url: string): void => { void window.cascade?.browser?.openExternal(url); };

/** The documentation is on the website, for every way Cascade is used. */
export const openDocs = (): void => openOnWeb(`${cloudBaseUrl()}/docs`);
