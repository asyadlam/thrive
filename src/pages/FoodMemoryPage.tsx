import { useCallback, useEffect, useState, type FormEvent } from 'react';
import PageShell from '../components/PageShell';
import ConfirmDialog from '../components/ConfirmDialog';
import { SAVE_FAILED } from '../lib/messages';
import { useDataVersion } from '../lib/dataEvents';
import { useAppShell } from '../lib/appShell';
import {
  FOOD_NAME_MAX,
  FOOD_PORTION_MAX,
  deleteSavedFood,
  listSavedFoods,
  saveFood,
  savedFoodLine,
  type SavedFood,
} from '../lib/foodMemory';

type Status = 'loading' | 'ready' | 'error';
/** What's open: nothing, the "add a food" form, or one food being edited (by id). */
type Editing = null | 'new' | string;
type Fields = { name: string; portion: string; calories: string; protein: string; sugar: string; addedSugar: string };

const EMPTY: Fields = { name: '', portion: '', calories: '', protein: '', sugar: '', addedSugar: '' };
const asText = (n: number | null) => (n === null ? '' : String(n));
/** A field as a number: blank stays blank (null), never a guess. Undefined when it isn't a number at all. */
function asNumber(text: string): number | null | undefined {
  const t = text.trim().replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** Food memory: foods I have often, with my exact numbers, for Ask Thrive to use. Add, edit, delete. */
export default function FoodMemoryPage() {
  const [status, setStatus] = useState<Status>('loading');
  const [foods, setFoods] = useState<SavedFood[]>([]);
  const [editing, setEditing] = useState<Editing>(null);
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [confirm, setConfirm] = useState<SavedFood | null>(null);
  const [busy, setBusy] = useState(false);
  const version = useDataVersion();
  // The page's content scrolls inside a fixed shell: the header and tab bar never move with it, keyboard or not.
  useAppShell(true, 'page');

  const refresh = useCallback(async () => {
    try {
      setFoods(await listSavedFoods());
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, version]);

  function open(next: Editing, food?: SavedFood) {
    setEditing(next);
    setFields(
      food
        ? { name: food.name, portion: food.portion, calories: asText(food.calories), protein: asText(food.protein), sugar: asText(food.sugar), addedSugar: asText(food.addedSugar) }
        : EMPTY,
    );
    setError(null);
    setMessage('');
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!fields.name.trim()) {
      setError('Give the food a name to save it.');
      return;
    }
    const numbers = { calories: asNumber(fields.calories), protein: asNumber(fields.protein), sugar: asNumber(fields.sugar), addedSugar: asNumber(fields.addedSugar) };
    if (Object.values(numbers).some((v) => v === undefined)) {
      setError('Numbers only, please (or leave a field blank).');
      return;
    }
    if (numbers.sugar != null && numbers.addedSugar != null && numbers.addedSugar > numbers.sugar) {
      setError('Added sugar can’t be more than total sugar.');
      return;
    }
    setBusy(true);
    try {
      const food = foods.find((f) => f.id === editing);
      await saveFood(
        { name: fields.name, portion: fields.portion, calories: numbers.calories ?? null, protein: numbers.protein ?? null, sugar: numbers.sugar ?? null, addedSugar: numbers.addedSugar ?? null },
        food?.id,
      );
      setMessage(food ? 'Food saved.' : 'Food added.');
      setEditing(null);
      await refresh();
    } catch {
      setError(SAVE_FAILED);
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!confirm) return;
    setBusy(true);
    try {
      await deleteSavedFood(confirm.id);
      setMessage('Food deleted.');
      setEditing(null);
      await refresh();
    } catch {
      setMessage("Couldn't delete right now. Please try again.");
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  const field = (key: keyof Fields, label: string, opts: { wide?: boolean; placeholder?: string; numeric?: boolean; max?: number } = {}) => (
    <label className={opts.wide ? 'food-form-wide' : undefined}>
      {label}
      <input
        className="input"
        id={`fm-${key}`}
        name={`fm-${key}`}
        // No AutoFill / contact suggestions above the keyboard; numbers get the decimal keypad.
        autoComplete="off"
        autoCorrect={opts.numeric ? 'off' : undefined}
        spellCheck={opts.numeric ? false : undefined}
        enterKeyHint={opts.numeric ? 'next' : undefined}
        value={fields[key]}
        inputMode={opts.numeric ? 'decimal' : 'text'}
        maxLength={opts.max ?? 8}
        placeholder={opts.placeholder}
        autoFocus={key === 'name'}
        onChange={(e) => {
          setFields({ ...fields, [key]: e.target.value });
          if (error) setError(null);
        }}
      />
    </label>
  );

  const form = (
    <form className="card positive-form food-memory-form" onSubmit={save} noValidate autoComplete="off">
      <div className="food-form-grid">
        {field('name', 'Food', { wide: true, placeholder: 'e.g. Barebells bar', max: FOOD_NAME_MAX })}
        {field('portion', 'Portion', { wide: true, placeholder: 'e.g. 1 bar, 1 bowl, 150g', max: FOOD_PORTION_MAX })}
        {field('calories', 'Calories', { numeric: true })}
        {field('protein', 'Protein (g)', { numeric: true })}
        {field('sugar', 'Total sugar (g)', { numeric: true })}
        {field('addedSugar', 'Added sugar (g)', { numeric: true })}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save food'}
        </button>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => setEditing(null)}>
          Cancel
        </button>
      </div>
    </form>
  );

  return (
    <PageShell title="Food memory" subtitle="Your exact numbers for foods you have often. Ask Thrive uses them as they are." back={{ to: '/settings', label: 'Settings' }}>
      <section aria-labelledby="food-memory-heading">
        <div className="goals-header">
          <h2 id="food-memory-heading" className="sr-only">
            Saved foods
          </h2>
          {editing !== 'new' && (
            <button type="button" className="btn-secondary btn-small" onClick={() => open('new')}>
              + Add a food
            </button>
          )}
        </div>

        <p className="save-status" role="status">
          {message}
        </p>

        {editing === 'new' && form}

        {status === 'loading' && <p className="hint">Loading…</p>}
        {status === 'error' && (
          <p className="form-error" role="alert">
            Couldn't read your food memory on this device.
          </p>
        )}
        {status === 'ready' && foods.length === 0 && editing !== 'new' && <div className="card placeholder">No saved foods yet.</div>}

        {status === 'ready' && foods.length > 0 && (
          <ul className={`food-memory-list${editing === 'new' ? ' below-form' : ''}`}>
            {foods.map((food) =>
              editing === food.id ? (
                <li key={food.id} className="food-memory-editing">{form}</li>
              ) : (
                <li key={food.id} className="food-memory-item">
                  <button type="button" className="food-memory-text" onClick={() => open(food.id, food)} aria-label={`Edit ${food.name}`}>
                    <span className="food-memory-name">{food.name}</span>
                    {/* portion · calories · protein · total sugar (added sugar): wraps only between the parts */}
                    <span className="food-memory-line">
                      {savedFoodLine(food)
                        .split(' · ')
                        .map((part, i) => (
                          <span key={i}>
                            {i > 0 && ' '}
                            <span className="food-memory-nowrap">
                              {i > 0 && '· '}
                              {part}
                            </span>
                          </span>
                        ))}
                    </span>
                  </button>
                  <button type="button" className="food-memory-delete" aria-label={`Delete ${food.name}`} onClick={() => setConfirm(food)}>
                    Delete
                  </button>
                </li>
              ),
            )}
          </ul>
        )}
      </section>

      {confirm && (
        <ConfirmDialog
          title="Delete this food?"
          message={`${confirm.name} will be removed from your food memory. Entries you already logged stay as they are.`}
          confirmLabel="Delete"
          busy={busy}
          onConfirm={confirmDelete}
          onCancel={() => setConfirm(null)}
        />
      )}
    </PageShell>
  );
}
