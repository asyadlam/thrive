import { KIND_LABEL, type EntryKind } from '../lib/journal';

/**
 * The kind bubbles on the writing page: Dream and Nightmare, in the book's colors. With neither chosen the entry
 * is a plain journal entry; tapping the chosen one again takes it back to a journal entry.
 */
export function KindBubbles({ value, onChange }: { value: EntryKind; onChange: (kind: EntryKind) => void }) {
  return (
    <div className="kind-bubbles" role="group" aria-label="Mark this as a dream or a nightmare">
      {(['dream', 'nightmare'] as const).map((k) => (
        <button key={k} type="button" aria-pressed={value === k} className={`kind-bubble ${k}${value === k ? ' on' : ''}`} onClick={() => onChange(value === k ? 'journal' : k)}>
          {KIND_LABEL[k]}
        </button>
      ))}
    </div>
  );
}

/** The small "Dream" or "Nightmare" pill shown beside a date. Plain journal entries need no label. */
export function KindPill({ kind }: { kind: EntryKind }) {
  if (kind === 'journal') return null;
  return <span className={`kind-pill ${kind}`}>{KIND_LABEL[kind]}</span>;
}
