// What an answer would load from another site by itself.
//
// The address of a picture is written by a model, and it can carry anything the model has read.
// So nothing is fetched from elsewhere before the person asks for it: they see where it comes
// from first. What Cascade makes and keeps itself is shown at once.

/**
 * Where the website keeps pictures: files of the account, and those of a shared chat. Not the whole
 * site: other addresses of it lead on to another one (signing in, downloads), and a picture follows.
 */
const PICTURES = /^\/api\/(?:files|shared\/[\w-]+\/files)\/[\w-]+$/;

/** Whether a picture comes from this app itself. `page`: the address of the page it is shown on. */
export function isOwnPicture(src: string, page: string): boolean {
  try {
    const at = new URL(page);
    const url = new URL(src, at);
    if (url.protocol === 'data:' || url.protocol === 'blob:') return true;
    // The desktop app's page is a file. One on another computer (file://server/…) is elsewhere.
    if (at.protocol === 'file:') return url.protocol === 'file:' && !url.host && !url.pathname.startsWith('//');
    if (at.protocol === 'http:' || at.protocol === 'https:') return url.origin === at.origin && PICTURES.test(url.pathname);
    // The desktop app's own scheme has only the app's files.
    return url.protocol === at.protocol && url.host === at.host;
  } catch { return false; }
}

/** The site a picture comes from, to be read before it is loaded. */
export function siteOf(src: string, page: string): string {
  try { return new URL(src, page).host || 'another place'; } catch { return 'another place'; }
}

/**
 * Whether drawing this Mermaid diagram might fetch something: a picture in it, or a style with an
 * address, one of this site too: it can lead on to another. An address can be written in disguise (`\x2f`, `#47;`), so all that looks like one counts,
 * also one that is only text in a label. Then a diagram waits for a click it did not need.
 */
export function diagramMayLoad(code: string): boolean {
  const packed = code.replace(/\s+/g, '');
  return /\bimg["']?:|https?:|[\\/]{2}|file:|url\(|src\(|image-set\(|@import|<img|&#?\w+;|\\[0-9a-fux/]|#(?:x?[0-9a-f]+|sol|bsol|colon);/i.test(packed);
}
