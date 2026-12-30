// Reads a page's HTML for bundle.ts, where nothing it names can be loaded.
//
// A document out of a DOMParser is in no window, so by the standard its pictures, frames and
// stylesheets are not fetched. This does not lean on that: the parser is one of a frame that runs no
// scripts and whose rules allow no address at all, and a document it makes takes those rules over.

let frame: HTMLIFrameElement | undefined;

export async function parsePage(html: string): Promise<Document> {
  if (!frame?.isConnected) {
    const made = document.createElement('iframe');
    // Its origin is the app's, so that the app can read what it parsed. Without allow-scripts nothing in it runs.
    made.setAttribute('sandbox', 'allow-same-origin');
    made.setAttribute('aria-hidden', 'true');
    made.tabIndex = -1;
    made.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
    made.srcdoc = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';
    const loaded = new Promise<void>((ok) => { made.onload = () => ok(); });
    document.body.append(made);
    frame = made;
    await loaded;
  }
  const { DOMParser: Parser } = frame.contentWindow as unknown as { DOMParser: typeof DOMParser };
  return new Parser().parseFromString(html, 'text/html');
}
