import { formatTime, talkEntryLabel, type TalkEntry } from '../lib/journal';
import TalkSummaries from './TalkSummaries';

type Props = { entry: TalkEntry; label?: string; onEdit: () => void; onDelete: () => void };

export default function TalkView({ entry, label = 'Journal page', onEdit, onDelete }: Props) {
  return (
    <article className="card saved-entry" aria-label={label}>
      <h2 className={`talk-view-title${entry.title ? '' : ' untitled'}`}>{talkEntryLabel(entry)}</h2>
      <p className="talk-view-body">{entry.body}</p>
      <TalkSummaries entry={entry} />
      <div className="saved-footer">
        <span className="hint">Last saved at {formatTime(entry.updatedAt)}</span>
        <div className="entry-actions">
          <button type="button" className="btn-danger-outline" onClick={onDelete}>
            Delete
          </button>
          <button type="button" className="btn-secondary" onClick={onEdit}>
            Edit
          </button>
        </div>
      </div>
    </article>
  );
}
