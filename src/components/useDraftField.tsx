import { useEffect, useRef, useState } from 'react';
import { clearDraft, readDraft, writeDraft } from '../lib/drafts';

/**
 * A text field with an explicit Save. `saved` is what is stored; `text` is what is typed. The typed value is kept as a
 * draft while it differs from `saved` (and restored after leaving the page), and is only stored when `save` runs.
 */
export function useDraftField(draftKey: string, saved: string, store: (value: string) => Promise<unknown> | unknown) {
  const [text, setText] = useState(() => readDraft(draftKey) ?? saved);
  const [justSaved, setJustSaved] = useState(false);
  const key = useRef(draftKey);
  // Another day or field: start again from its draft (or its saved value).
  useEffect(() => {
    if (key.current === draftKey) return;
    key.current = draftKey;
    setText(readDraft(draftKey) ?? saved);
    setJustSaved(false);
  }, [draftKey, saved]);
  // The saved value changed underneath (another screen, Ask Thrive) and nothing is being typed: follow it.
  useEffect(() => {
    if (readDraft(draftKey) === null) setText(saved);
  }, [saved, draftKey]);
  useEffect(() => {
    if (!justSaved) return;
    const t = window.setTimeout(() => setJustSaved(false), 2000);
    return () => window.clearTimeout(t);
  }, [justSaved]);

  const changed = text.trim() !== saved.trim();
  const edit = (value: string) => {
    setText(value);
    setJustSaved(false);
    if (value.trim() === saved.trim()) clearDraft(draftKey);
    else writeDraft(draftKey, value);
  };
  const save = async (valueToStore?: string) => {
    const value = valueToStore ?? text;
    await store(value);
    setText(value);
    clearDraft(draftKey);
    setJustSaved(true);
  };
  return { text, edit, changed, justSaved, save, setText };
}

/** The small Save button that shows when a value has changed, then a brief "Saved". */
export function SaveRow({ changed, justSaved, onSave, disabled = false }: { changed: boolean; justSaved: boolean; onSave: () => void; disabled?: boolean }) {
  if (!changed && !justSaved) return null;
  return (
    <span className="save-row" role="status">
      {changed ? (
        <button type="button" className="btn btn-small save-row-btn" onClick={onSave} disabled={disabled}>
          Save
        </button>
      ) : (
        <span className="save-row-done">✓ Saved</span>
      )}
    </span>
  );
}
