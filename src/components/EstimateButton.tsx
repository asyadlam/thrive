import { useEffect, useRef, useState } from 'react';
import { signInNote } from '../lib/aiAuth';
import { estimateOnePortion, type FoodEstimate } from '../lib/estimateFood';

/**
 * "Estimate" beside the calories box: asks for one typical portion of the named food and hands the numbers to the form
 * (which marks them est. and keeps them editable). Off while the name is empty. A failure is a calm note and nothing
 * on the form changes.
 */
export default function EstimateButton({ name, onEstimate }: { name: string; onEstimate: (e: FoodEstimate) => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true; // (set again on every mount, so React's development double-mount can't leave it off)
    return () => void (alive.current = false);
  }, []);
  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote(null), 4500);
    return () => window.clearTimeout(t);
  }, [note]);

  async function run() {
    if (busy || !name.trim()) return;
    setBusy(true);
    setNote(null);
    const result = await estimateOnePortion(name);
    if (!alive.current) return;
    setBusy(false);
    if (result === null) return setNote('Couldn’t estimate that just now. You can type the numbers in, or try again in a moment.');
    if (result === 'signin') return setNote(signInNote('Estimate'));
    if (result === 'paused') return setNote('Thrive’s helper is resting for now. You can type the numbers in yourself.');
    if (result === 'unknown') return setNote('I couldn’t tell what that food is. You can type the numbers in yourself.');
    onEstimate(result);
  }

  return (
    <>
      <button
        type="button"
        className="estimate-pill"
        onClick={() => void run()}
        disabled={busy || !name.trim()}
        aria-busy={busy}
        aria-label={busy ? 'Estimating' : 'Estimate'}
      >
        {busy ? '…' : 'Est.'}
      </button>
      {note && (
        <div className="soft-toast" role="status">
          {note}
        </div>
      )}
    </>
  );
}
