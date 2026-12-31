// Reads a page's HTML for bundle.ts, where nothing it names can be loaded.
//
// A document out of a DOMParser is in no window, so by the standard its pictures, frames and
// stylesheets are not fetched. This does not lean on that: the parser is one of a frame that runs no
// scripts and whose rules allow no address at all, and a document it makes takes those rules over.

const READY_MS = 10_000;
/** The frame, once its rules are in force. Everyone waits for the same one: before that it has none. */
let ready: Promise<HTMLIFrameElement> | undefined;

function parserFrame(): Promise<HTMLIFrameElement> {
  const made = document.createElement('iframe');
  // Its origin is the app's, so that the app can read what it parsed. Without allow-scripts nothing in it runs.
  made.setAttribute('sandbox', 'allow-same-origin');
  made.setAttribute('aria-hidden', 'true');
  made.tabIndex = -1;
  made.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
  made.srcdoc = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';
  return new Promise((ok, no) => {
    const late = setTimeout(() => { made.remove(); no(new Error('The page could not be read: the browser did not open a frame for it.')); }, READY_MS);
    made.onload = () => { clearTimeout(late); ok(made); };
    document.body.append(made);
  });
}

export async function parsePage(html: string): Promise<Document> {
  let mine = ready ??= parserFrame();
  try {
    let frame = await mine;
    if (!frame.isConnected) {
      // Somebody took it out of the page. The first to see it makes the next one.
      if (ready === mine) ready = parserFrame();
      mine = ready ??= parserFrame();
      frame = await mine;
    }
    const { DOMParser: Parser } = frame.contentWindow as unknown as { DOMParser: typeof DOMParser };
    return new Parser().parseFromString(html, 'text/html');
  } catch (e) {
    if (ready === mine) ready = undefined; // the next page tries anew
    throw e;
  }
}
