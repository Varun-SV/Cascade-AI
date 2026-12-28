import { HelpCircle } from 'lucide-react';
import { useAppDispatch, setHelpContext } from '../store/index.js';

export function HelpButton({ context }: { context: string }) {
  const dispatch = useAppDispatch();
  return <button type="button" className="cx-icon help-btn" aria-label="Help" title="Help and tutorials" onClick={() => dispatch(setHelpContext(context))}><HelpCircle size={16} /></button>;
}
