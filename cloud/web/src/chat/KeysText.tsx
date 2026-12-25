/** Where keys are set, in the words the server uses for it (`inThisApp` in the server's runs.ts). */
const PLACE = 'Settings > API keys';

/** A message that may send the person to their keys: there, it opens them. */
export default function KeysText({ text, onOpen }: { text: string; onOpen?: () => void }) {
  const at = onOpen ? text.indexOf(PLACE) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <button type="button" onClick={onOpen} className="font-medium underline underline-offset-2">{PLACE}</button>
      {text.slice(at + PLACE.length)}
    </>
  );
}
