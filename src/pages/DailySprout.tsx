import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import PageShell from '../components/PageShell';
import QuickEntryPanel from '../components/QuickEntryPanel';
import { SaveRow, useDraftField } from '../components/useDraftField';
import EstimateButton from '../components/EstimateButton';
import { isValidDayKey } from '../lib/calendar';
import { todayKey } from '../lib/journal';
import { loadSettings } from '../lib/settings';
import { useDataVersion } from '../lib/dataEvents';
import { setAssistantDay } from '../lib/assistantContext';
import { loadFoodSuggestions, matchFoodSuggestions, suggestionPreview, type FoodSuggestion } from '../lib/foodSuggestions';
import {
  EXERCISE_CHIPS,
  EXERCISE_MAX,
  FOOD_NAME_MAX,
  INTENTION_MAX,
  MED_NAME_MAX,
  MED_TIMING_MAX,
  TODO_MAX,
  addMedication,
  draftOf,
  FOOD_COUNT_MAX,
  foodTotals,
  getHealthDay,
  portionOf,
  listMedications,
  type FoodLog,
  type HealthDraft,
  type Medication,
} from '../lib/health';
import {
  addFood,
  addTodo,
  dayName,
  deleteFood,
  editFood,
  deleteTodo,
  moveOldTodoList,
  setExercise,
  setFoodCount,
  setIntention,
  setMedTaken,
  setSteps,
  setStretch,
  setTodoDone,
  setWater,
  shiftDay,
} from '../lib/sprout';

type Day = Required<HealthDraft>;

/** "320" → 320, "" → null, anything else → NaN. Decimals allowed for grams. */
function readNumber(text: string, max: number, decimals = false): number | null {
  const t = text.trim().replace(',', '.');
  if (!t) return null;
  if (!(decimals ? /^\d+(\.\d+)?$/ : /^\d+$/).test(t)) return NaN;
  const n = Number(t);
  return n <= max ? n : NaN;
}

const g = (v: number | null) => (v === null ? '—' : `${v.toLocaleString()} g`);

/** The day's calories as a ring against the target, with protein and added sugar under it. */
function CalorieRing({ foods }: { foods: FoodLog[] }) {
  const { calorieTarget, proteinTarget, addedSugarTarget } = loadSettings();
  const totals = foodTotals(foods);
  const r = 52;
  const c = 2 * Math.PI * r;
  const part = Math.min(1, totals.calories / calorieTarget);
  return (
    <div className="sprout-ring-wrap">
      <svg className="sprout-ring" viewBox="0 0 128 128" role="img" aria-label={`${totals.calories.toLocaleString()} of ${calorieTarget.toLocaleString()} calories`}>
        <circle className="sprout-ring-track" cx="64" cy="64" r={r} />
        <circle className="sprout-ring-fill" cx="64" cy="64" r={r} strokeDasharray={c} strokeDashoffset={c * (1 - part)} transform="rotate(-90 64 64)" />
        <text x="64" y="62" textAnchor="middle" className="sprout-ring-number">
          {totals.calories.toLocaleString()}
        </text>
        <text x="64" y="82" textAnchor="middle" className="sprout-ring-of">
          of {calorieTarget.toLocaleString()} kcal
        </text>
      </svg>
      <p className="sprout-ring-totals">
        <span>
          Protein <strong>{(totals.protein ?? 0).toLocaleString()} g</strong> of {proteinTarget} g
        </span>
        <span>
          Added sugar <strong>{(totals.addedSugar ?? 0).toLocaleString()} g</strong> of {addedSugarTarget} g
        </span>
      </p>
      <p className="hint sprout-targets-note">These targets are yours, you can change them anytime in Settings.</p>
    </div>
  );
}

/** "Little sprout for the day:" — one intention per day, finishing "Today I'll try…". Saves when I leave the box. */
function IntentionLine({ date, intention }: { date: string; intention: string }) {
  const field = useDraftField(`intention.${date}`, intention, (v) => setIntention(date, v.trim().slice(0, INTENTION_MAX)));
  return (
    <div className="sprout-intention">
      <label htmlFor="sprout-intention">Little sprout for the day:</label>
      <div className="save-field">
        <input
          id="sprout-intention"
          className="input"
          value={field.text}
          maxLength={INTENTION_MAX}
          placeholder="Today I'll try..."
          onChange={(e) => field.edit(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && field.changed && (e.preventDefault(), void field.save())}
        />
        <SaveRow changed={field.changed} justSaved={field.justSaved} onSave={() => void field.save()} />
      </div>
    </div>
  );
}

/**
 * The food name box with type-ahead: from two letters, up to five of her foods that match (any part of the name),
 * each with a quiet preview of its numbers. Tapping one fills the whole form; typing freely works as always.
 */
function FoodNameInput({ id, value, onChange, onPick, foods, autoFocus }: { id: string; value: string; onChange: (v: string) => void; onPick: (f: FoodSuggestion) => void; foods: FoodSuggestion[]; autoFocus?: boolean }) {
  const [open, setOpen] = useState(false);
  /** The name text the list was dismissed for: it stays closed until the name itself changes. */
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const shown = open && value !== dismissedFor;
  const matches = shown ? matchFoodSuggestions(foods, value) : [];
  const listId = `${id}-suggestions`;
  const latest = useRef(value);
  latest.current = value;

  /** Closes the list for the text in the box now. What she typed is never touched. */
  const dismiss = useCallback(() => {
    setOpen(false);
    setDismissedFor(latest.current);
  }, []);

  // While the list is showing: a tap anywhere outside it, scrolling the form, or the keyboard closing dismisses it.
  const visible = matches.length > 0;
  useEffect(() => {
    if (!visible) return;
    const startY = window.scrollY;
    const startH = window.visualViewport?.height ?? window.innerHeight;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) dismiss();
    };
    const onScroll = () => {
      if (Math.abs(window.scrollY - startY) > 24) dismiss();
    };
    const onViewport = () => {
      if ((window.visualViewport?.height ?? window.innerHeight) - startH > 120) dismiss(); // the keyboard went away
    };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.visualViewport?.addEventListener('resize', onViewport);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('scroll', onScroll);
      window.visualViewport?.removeEventListener('resize', onViewport);
    };
  }, [visible, dismiss]);

  /** "None of these": close the list and carry on with the calories. */
  const typeItMyself = () => {
    dismiss();
    const calories = input.current?.closest('form')?.querySelector<HTMLInputElement>('input[inputmode="numeric"]');
    calories?.focus();
  };
  const keepFocus = (e: { preventDefault: () => void }) => e.preventDefault(); // so a tap on the list lands

  return (
    <div className="food-suggest" ref={wrap}>
      <input
        ref={input}
        id={id}
        className="input"
        value={value}
        maxLength={FOOD_NAME_MAX}
        placeholder="e.g. Oatmeal with banana"
        autoFocus={autoFocus}
        autoComplete="off"
        name={`${id}-food`}
        autoCorrect="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={visible}
        aria-controls={listId}
        onChange={(e) => {
          onChange(e.target.value);
          setDismissedFor(null); // the name changed: suggestions may come back
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => wrap.current && !wrap.current.contains(document.activeElement) && dismiss(), 150)}
        onKeyDown={(e) => e.key === 'Escape' && dismiss()}
      />
      {visible && (
        <div className="food-suggest-list">
          <button type="button" className="food-suggest-close" aria-label="Close suggestions" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={dismiss}>
            ×
          </button>
          <ul id={listId} role="listbox" aria-label="Foods you've had">
            {matches.map((f) => (
              <li key={f.name} role="option" aria-selected={false}>
                <button
                  type="button"
                  className="food-suggest-row"
                  onPointerDown={keepFocus}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    onPick(f);
                    setOpen(false);
                  }}
                >
                  <span className="food-suggest-name">{f.name}</span>
                  <span className="food-suggest-nums">{suggestionPreview(f)}</span>
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="food-suggest-row food-suggest-none" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={typeItMyself}>
            None of these, I’ll type it myself
          </button>
        </div>
      )}
    </div>
  );
}

/** Her foods for the type-ahead (Food memory first, then past days), kept fresh as data changes. */
function useFoodSuggestions(): FoodSuggestion[] {
  const version = useDataVersion();
  const [foods, setFoods] = useState<FoodSuggestion[]>([]);
  useEffect(() => {
    let active = true;
    loadFoodSuggestions()
      .then((list) => active && setFoods(list))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [version]);
  return foods;
}

type FoodText = { kcal: string; protein: string; sugar: string; added: string };

/** The four number boxes, the same for adding a food and fixing one. */
function FoodNumbers({ value, onChange }: { value: FoodText; onChange: (next: FoodText) => void }) {
  const box = (key: keyof FoodText, label: string, unit: string, numeric = false) => (
    <label className="field">
      <span>{label}</span>
      <span className="about-number">
        <input className="input" autoComplete="off" inputMode={numeric ? 'numeric' : 'decimal'} value={value[key]} placeholder="—" onChange={(e) => onChange({ ...value, [key]: e.target.value })} />
        <span className="about-unit" aria-hidden="true">
          {unit}
        </span>
      </span>
    </label>
  );
  return (
    <div className="sprout-food-grid">
      {box('kcal', 'Calories', 'kcal', true)}
      {box('protein', 'Protein', 'g')}
      {box('sugar', 'Total sugar', 'g')}
      {box('added', 'Added sugar', 'g')}
    </div>
  );
}

const asText = (n: number | null) => (n === null ? '' : String(n));

/**
 * Fixing one food by hand: its name and numbers, prefilled. Save changes that same entry in place; Cancel changes
 * nothing. Typing new numbers into an estimate makes it exact (the "This is an estimate" box can set it either way).
 */
function EditFood({ date, food, onDone, foods }: { date: string; food: FoodLog; onDone: () => void; foods: FoodSuggestion[] }) {
  const [name, setName] = useState(food.name);
  // The numbers here are for ONE portion; the quantity is separate, and the entry's own numbers are portion x quantity.
  const one = portionOf(food);
  const [nums, setNums] = useState<FoodText>({ kcal: asText(one.calories), protein: asText(one.protein), sugar: asText(one.sugar), added: asText(one.addedSugar) });
  const [qty, setQty] = useState(String(food.count ?? 1));
  const [portion, setPortion] = useState(food.portion ?? '');
  const [estimate, setEstimate] = useState(!!food.estimate);
  const [touchedEstimate, setTouchedEstimate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    const calories = readNumber(nums.kcal, 20_000);
    const [p, s, a] = [readNumber(nums.protein, 2000, true), readNumber(nums.sugar, 2000, true), readNumber(nums.added, 2000, true)];
    if (calories === null) return setError('Calories are needed. Use a plain number, like 320.');
    if (Number.isNaN(calories) || [p, s, a].some((n) => Number.isNaN(n))) return setError('Use plain numbers, like 320 or 12.5 (or leave protein and sugar empty).');
    if (s !== null && a !== null && a > s) return setError('Added sugar can’t be more than total sugar.');
    const count = readNumber(qty, FOOD_COUNT_MAX);
    if (count === null || Number.isNaN(count) || count < 1) return setError(`How many should be a whole number from 1 to ${FOOD_COUNT_MAX}.`);
    setSaving(true);
    try {
      await editFood(date, food.id, { name: name.trim() || food.name, calories, protein: p, sugar: s, addedSugar: a, estimate, count, portion });
      onDone();
    } catch {
      setError('Couldn’t save that just now. Please try again.');
      setSaving(false);
    }
  }

  return (
    <form className="food-form food-edit" onSubmit={(e) => void save(e)} noValidate autoComplete="off" aria-label={`Edit ${food.name || 'this food'}`}>
      <div className="field">
        <div className="food-label-row">
          <label htmlFor={`food-edit-${food.id}`}>Food</label>
          <EstimateButton
            name={name}
            onEstimate={(e) => {
              setNums({ kcal: String(e.calories), protein: asText(e.protein), sugar: asText(e.sugar), added: asText(e.addedSugar) });
              setEstimate(true);
              setTouchedEstimate(false);
              setPortion(e.portion);
              setError(null);
            }}
          />
        </div>
        <FoodNameInput
          id={`food-edit-${food.id}`}
          value={name}
          onChange={setName}
          foods={foods}
          autoFocus
          onPick={(f) => {
            setName(f.name);
            setNums({ kcal: asText(f.calories), protein: asText(f.protein), sugar: asText(f.sugar), added: asText(f.addedSugar) });
            setEstimate(f.estimate); // exact saved numbers fill as exact; a food only ever estimated stays est.
            setTouchedEstimate(false);
            setError(null);
          }}
        />
      </div>
      <p className="food-qty-note">Numbers for one portion</p>
      <div>
        <FoodNumbers
          value={nums}
          onChange={(next) => {
            setNums(next);
            setError(null);
            // Numbers typed in by hand are stated, not estimated (unless they set the box themselves).
            if (!touchedEstimate) setEstimate(false);
          }}
        />
      </div>
      <label className="field food-qty-field">
        <span>How many</span>
        <input className="input" autoComplete="off" inputMode="numeric" value={qty} onChange={(e) => (setQty(e.target.value), setError(null))} />
      </label>
      <label className="food-est-toggle">
        <input
          type="checkbox"
          checked={estimate}
          onChange={(e) => {
            setEstimate(e.target.checked);
            setTouchedEstimate(true);
          }}
        />
        <span>This is an estimate</span>
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <button type="submit" className="btn-primary" disabled={saving}>
          Save
        </button>
        <button type="button" className="btn-secondary" onClick={onDone} disabled={saving}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** How many foods show before "See all": the newest ones, so what I just added is always in view. */
const FOODS_SHOWN = 3;

function FoodCard({ date, foods }: { date: string; foods: FoodLog[] }) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  // Newest first: the last one logged is on top. Editing an entry never moves it. "See all" adds the older ones below.
  const newestFirst = [...foods].reverse();
  const hidden = showAll ? 0 : Math.max(0, foods.length - FOODS_SHOWN);
  const shownFoods = newestFirst.slice(0, newestFirst.length - hidden);
  const [name, setName] = useState('');
  const [kcal, setKcal] = useState('');
  const [protein, setProtein] = useState('');
  const [sugar, setSugar] = useState('');
  const [added, setAdded] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** Filled from a food only ever logged as an estimate: saved with its est. mark unless a number is changed. */
  const [fromEstimate, setFromEstimate] = useState(false);
  const [estimatePortion, setEstimatePortion] = useState('');
  const suggestions = useFoodSuggestions();

  function reset() {
    setFromEstimate(false);
    setEstimatePortion('');
    setName('');
    setKcal('');
    setProtein('');
    setSugar('');
    setAdded('');
    setError(null);
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const calories = readNumber(kcal, 20_000);
    const nums = [readNumber(protein, 2000, true), readNumber(sugar, 2000, true), readNumber(added, 2000, true)];
    if (Number.isNaN(calories) || nums.some((n) => Number.isNaN(n))) return setError('Use plain numbers, like 320 or 12.5 (or leave a box empty).');
    if (!name.trim() && calories === null) return setError('Add a name or the calories.');
    const [p, s, a] = nums;
    if (s !== null && a !== null && a > s) return setError('Added sugar can’t be more than total sugar.');
    await addFood(date, { name, calories, protein: p, sugar: s, addedSugar: a, ...(fromEstimate ? { estimate: true, ...(estimatePortion ? { portion: estimatePortion } : {}) } : {}) });
    reset();
  }

  return (
    <section className="card sprout-card" aria-labelledby="sprout-food-heading">
      <h2 id="sprout-food-heading" className="sprout-card-title">
        Food
      </h2>
      <CalorieRing foods={foods} />
      {foods.length > 0 && (
        <ul className="sprout-foods" aria-label={hidden ? `The latest ${FOODS_SHOWN} of ${foods.length} foods` : 'Foods'}>
          {shownFoods.map((f) =>
            editing === f.id ? (
              <li key={f.id} className="sprout-food-editing">
                <EditFood date={date} food={f} foods={suggestions} onDone={() => setEditing(null)} />
              </li>
            ) : (
            <li key={f.id} className="sprout-food">
              <button type="button" className="sprout-food-open" aria-label={`Edit ${f.name || 'this food'}`} onClick={() => setEditing(f.id)} />
              <span className="sprout-food-main">
                <span className="sprout-food-name">
                  {f.name || 'Something to eat'}
                  {f.count && f.count > 1 ? ` x${f.count}` : ''}
                  {f.estimate && (
                    <span className="food-est" title={f.portion ? `Estimated for ${f.portion}` : 'Estimated'}>
                      est.
                    </span>
                  )}
                </span>
                <span className="sprout-food-nutrients">
                  Protein {g(f.protein)} · Sugar {g(f.sugar)} · Added sugar {g(f.addedSugar)}
                </span>
                <span className="food-stepper" role="group" aria-label={`How many ${f.name || 'of this food'}`}>
                  <button type="button" className="food-stepper-btn" aria-label={`One fewer ${f.name || 'portion'}`} disabled={!f.count || f.count <= 1} onClick={() => void setFoodCount(date, f.id, (f.count ?? 1) - 1)}>
                    −
                  </button>
                  <span className="food-stepper-count" aria-live="polite">
                    {f.count ?? 1}
                  </span>
                  <button type="button" className="food-stepper-btn" aria-label={`One more ${f.name || 'portion'}`} disabled={(f.count ?? 1) >= FOOD_COUNT_MAX} onClick={() => void setFoodCount(date, f.id, (f.count ?? 1) + 1)}>
                    +
                  </button>
                </span>
              </span>
              <span className="food-kcal">{f.calories === null ? '— kcal' : `${f.calories.toLocaleString()} kcal`}</span>
              <button type="button" className="positive-delete" aria-label={`Delete ${f.name || 'this food'}`} onClick={() => void deleteFood(date, f.id)}>
                ×
              </button>
            </li>
            ),
          )}
        </ul>
      )}
      {adding ? (
        <form className="food-form" onSubmit={(e) => void add(e)} noValidate autoComplete="off">
          <div className="field">
            <div className="food-label-row">
              <label htmlFor="sprout-food-title">Food</label>
              <EstimateButton
                name={name}
                onEstimate={(e) => {
                  setKcal(String(e.calories));
                  setProtein(asText(e.protein));
                  setSugar(asText(e.sugar));
                  setAdded(asText(e.addedSugar));
                  setFromEstimate(true);
                  setEstimatePortion(e.portion);
                  setError(null);
                }}
              />
            </div>
            <FoodNameInput
              id="sprout-food-title"
              value={name}
              onChange={setName}
              foods={suggestions}
              autoFocus
              onPick={(f) => {
                setName(f.name);
                setKcal(asText(f.calories));
                setProtein(asText(f.protein));
                setSugar(asText(f.sugar));
                setAdded(asText(f.addedSugar));
                setFromEstimate(f.estimate);
                setError(null);
              }}
            />
          </div>
          <div className="sprout-food-grid">
            <label className="field">
              <span>Calories</span>
              <span className="about-number">
                <input className="input" autoComplete="off" inputMode="numeric" value={kcal} placeholder="—" onChange={(e) => (setKcal(e.target.value), setError(null), setFromEstimate(false))} />
                <span className="about-unit" aria-hidden="true">kcal</span>
              </span>
            </label>
            <label className="field">
              <span>Protein</span>
              <span className="about-number">
                <input className="input" autoComplete="off" inputMode="decimal" value={protein} placeholder="—" onChange={(e) => (setProtein(e.target.value), setError(null), setFromEstimate(false))} />
                <span className="about-unit" aria-hidden="true">g</span>
              </span>
            </label>
            <label className="field">
              <span>Total sugar</span>
              <span className="about-number">
                <input className="input" autoComplete="off" inputMode="decimal" value={sugar} placeholder="—" onChange={(e) => (setSugar(e.target.value), setError(null), setFromEstimate(false))} />
                <span className="about-unit" aria-hidden="true">g</span>
              </span>
            </label>
            <label className="field">
              <span>Added sugar</span>
              <span className="about-number">
                <input className="input" autoComplete="off" inputMode="decimal" value={added} placeholder="—" onChange={(e) => (setAdded(e.target.value), setError(null), setFromEstimate(false))} />
                <span className="about-unit" aria-hidden="true">g</span>
              </span>
            </label>
          </div>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="form-actions">
            <button type="submit" className="btn-primary">
              Add food
            </button>
            <button type="button" className="btn-secondary" onClick={() => (reset(), setAdding(false))}>
              Done
            </button>
          </div>
        </form>
      ) : (
        <div className="food-links sprout-food-links">
          <button type="button" className="saving-toggle sprout-add" onClick={() => setAdding(true)}>
            + Add food
          </button>
          {foods.length > FOODS_SHOWN && (
            <button type="button" className="saving-toggle food-toggle" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Show fewer' : `See all ${foods.length} foods`}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function MovementCard({ date, day }: { date: string; day: Day }) {
  // Typed values wait for their Save button (and survive leaving the page as a draft); nothing saves by itself.
  const [error, setError] = useState<string | null>(null);
  const stepsField = useDraftField(`steps.${date}`, day.steps === null ? '' : String(day.steps), (v) => {
    const n = readNumber(v.replace(/[,\s]/g, ''), 1_000_000);
    return setSteps(date, Number.isNaN(n) ? null : n);
  });
  // The text bar under the chips always shows the day's exercise (a chip's name, or my own words), like the
  // Health Journey page.
  const exerciseField = useDraftField(`exercise.${date}`, day.exercise, (v) => setExercise(date, v.trim().slice(0, EXERCISE_MAX)));
  const exerciseInput = useRef<HTMLInputElement>(null);
  const chip = EXERCISE_CHIPS.find((c) => c.toLowerCase() === day.exercise.trim().toLowerCase());
  const isCustom = !!day.exercise.trim() && !chip;

  function saveSteps() {
    const n = readNumber(stepsField.text.replace(/[,\s]/g, ''), 1_000_000);
    if (Number.isNaN(n)) return setError('Steps should be a whole number, like 6000.');
    setError(null);
    void stepsField.save(n === null ? '' : String(n));
  }

  return (
    <section className="card sprout-card" aria-labelledby="sprout-move-heading">
      <h2 id="sprout-move-heading" className="sprout-card-title">
        Movement
      </h2>
      <div className="field">
        <label htmlFor="sprout-steps">Steps</label>
        <span className="about-number health-number">
          <input
            id="sprout-steps"
            className="input"
            inputMode="numeric"
            value={stepsField.text}
            placeholder="e.g. 6000"
            onChange={(e) => (stepsField.edit(e.target.value), setError(null))}
            onKeyDown={(e) => e.key === 'Enter' && stepsField.changed && (e.preventDefault(), saveSteps())}
          />
          <span className="about-unit" aria-hidden="true">
            steps
          </span>
        </span>
        <SaveRow changed={stepsField.changed} justSaved={stepsField.justSaved} onSave={saveSteps} />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="field">
        <span className="sprout-label" id="sprout-exercise-label">
          Exercise
        </span>
        <div className="measure-chips" role="group" aria-labelledby="sprout-exercise-label">
          {EXERCISE_CHIPS.map((c) => (
            <button
              key={c}
              type="button"
              className={`measure-pill${chip === c ? ' active' : ''}`}
              aria-pressed={chip === c}
              onClick={() => {
                const next = chip === c ? '' : c;
                void exerciseField.save(next);
              }}
            >
              {c}
            </button>
          ))}
          <button
            type="button"
            className={`measure-pill${isCustom ? ' active' : ''}`}
            aria-pressed={isCustom}
            onClick={() => {
              if (chip) void exerciseField.save('');
              exerciseInput.current?.focus();
            }}
          >
            Custom
          </button>
        </div>
        <input
          ref={exerciseInput}
          className="input"
          aria-label="Exercise, in your own words"
          value={exerciseField.text}
          maxLength={EXERCISE_MAX}
          placeholder="e.g. A long walk with Mia"
          onChange={(e) => exerciseField.edit(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && exerciseField.changed && (e.preventDefault(), void exerciseField.save())}
        />
        <SaveRow changed={exerciseField.changed} justSaved={exerciseField.justSaved} onSave={() => void exerciseField.save()} />
      </div>
      <label className="sprout-check">
        <input type="checkbox" checked={day.stretch} onChange={(e) => void setStretch(date, e.target.checked)} />
        <span className="list-check" aria-hidden="true">
          {day.stretch ? '✓' : ''}
        </span>
        <span>I stretched</span>
      </label>
    </section>
  );
}

function WaterCard({ date, water }: { date: string; water: number }) {
  const target = loadSettings().waterTarget;
  return (
    <section className="card sprout-card" aria-labelledby="sprout-water-heading">
      <h2 id="sprout-water-heading" className="sprout-card-title">
        Water <span className="optional">{water} of {target} glasses</span>
      </h2>
      <div className="water-row">
        {Array.from({ length: Math.max(target, water) }, (_, i) => i + 1).map((n) => (
          <button
            key={n}
            type="button"
            className={`glass${n <= water ? ' full' : ''}`}
            aria-label={`${n} ${n === 1 ? 'glass' : 'glasses'}`}
            aria-pressed={n <= water}
            onClick={() => void setWater(date, water === n ? n - 1 : n)}
          >
            <svg viewBox="0 0 24 28" aria-hidden="true">
              <path className="glass-water" d="M5.6 12h12.8l-1.3 12.2a2 2 0 0 1-2 1.8H8.9a2 2 0 0 1-2-1.8z" />
              <path className="glass-outline" d="M3.5 3h17l-2.3 21.2a2 2 0 0 1-2 1.8H7.8a2 2 0 0 1-2-1.8z" />
            </svg>
          </button>
        ))}
      </div>
    </section>
  );
}

function MedsCard({ date, day, meds, onAdded }: { date: string; day: Day; meds: Medication[]; onAdded: () => void }) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [timing, setTiming] = useState('');
  const former = day.meds.filter((x) => !meds.some((m) => m.id === x.id));

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    await addMedication(name, timing);
    setName('');
    setTiming('');
    setAdding(false);
    onAdded();
  }

  return (
    <section className="card sprout-card" aria-labelledby="sprout-meds-heading">
      <div className="sprout-card-head">
        <h2 id="sprout-meds-heading" className="sprout-card-title">
          Medications/Vitamins
        </h2>
        {meds.length > 0 && (
          <Link to="/journal/health/medications" className="sprout-link">
            Edit list
          </Link>
        )}
      </div>
      {meds.length === 0 && former.length === 0 && !adding && <p className="hint">Add the ones you take, with their usual time, to check them off each day.</p>}
      {(meds.length > 0 || former.length > 0) && (
        <ul className="list-items health-meds">
          {[...meds.map((m) => ({ id: m.id, name: m.name, timing: m.timing })), ...former.map((m) => ({ ...m, timing: '' }))].map((m) => {
            const taken = day.meds.some((x) => x.id === m.id);
            return (
              <li key={m.id} className={`list-item${taken ? ' taken' : ''}`}>
                <label className="list-item-main">
                  <input type="checkbox" checked={taken} onChange={() => void setMedTaken(date, m, !taken)} />
                  <span className="list-check" aria-hidden="true">
                    {taken ? '✓' : ''}
                  </span>
                  <span className="health-med-text">
                    <span className="list-item-text">{m.name}</span>
                    {m.timing && <span className="list-link-meta">{m.timing}</span>}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {adding ? (
        <form className="sprout-inline-form" onSubmit={(e) => void add(e)}>
          <input className="input" aria-label="Medication or vitamin" value={name} maxLength={MED_NAME_MAX} placeholder="e.g. Iron" autoFocus onChange={(e) => setName(e.target.value)} />
          <input className="input" aria-label="Usual time" value={timing} maxLength={MED_TIMING_MAX} placeholder="Usual time, e.g. with breakfast" onChange={(e) => setTiming(e.target.value)} />
          <div className="form-actions">
            <button type="submit" className="btn-primary" disabled={!name.trim()}>
              Add
            </button>
            <button type="button" className="btn-secondary" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="saving-toggle sprout-add" onClick={() => setAdding(true)}>
          + Add a medication/vitamin
        </button>
      )}
    </section>
  );
}

function TodosCard({ date, todos }: { date: string; todos: Day['todos'] }) {
  const [text, setText] = useState('');

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    await addTodo(date, text);
    setText('');
  }

  return (
    <section className="card sprout-card" aria-labelledby="sprout-todos-heading">
      <h2 id="sprout-todos-heading" className="sprout-card-title">
        To-dos
      </h2>
      {todos.length > 0 && (
        <ul className="list-items">
          {todos.map((t) => (
            <li key={t.id} className={`list-item${t.done ? ' taken' : ''}`}>
              <label className="list-item-main">
                <input type="checkbox" checked={t.done} onChange={() => void setTodoDone(date, t.id, !t.done)} />
                <span className="list-check" aria-hidden="true">
                  {t.done ? '✓' : ''}
                </span>
                <span className="list-item-text">{t.text}</span>
              </label>
              <button type="button" className="list-item-delete" aria-label={`Delete ${t.text}`} onClick={() => void deleteTodo(date, t.id)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="sprout-todo-form" onSubmit={(e) => void add(e)}>
        <input className="input" aria-label="New to-do" value={text} maxLength={TODO_MAX} placeholder="Add a to-do" onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="btn-primary" disabled={!text.trim()}>
          Add
        </button>
      </form>
    </section>
  );
}

/**
 * Daily Sprout: one page per day (arrows move between days). The day's food, movement, water, medications,
 * to-dos and, last, its quick entry. It's the same day record the Health Journey shows, so editing either updates both.
 */
export default function DailySprout() {
  const { date: param } = useParams();
  const navigate = useNavigate();
  const date = isValidDayKey(param ?? null) ? param! : todayKey();
  const version = useDataVersion();
  const [day, setDay] = useState<Day | null>(null);
  const [meds, setMeds] = useState<Medication[]>([]);
  const [medsVersion, setMedsVersion] = useState(0);
  const [failed, setFailed] = useState(false);

  // The assistant's "today"/"this" means the day on screen.
  useEffect(() => {
    setAssistantDay(date);
    return () => setAssistantDay(null);
  }, [date]);

  useEffect(() => {
    let active = true;
    moveOldTodoList()
      .catch(() => 0)
      .then(() => Promise.all([getHealthDay(date), listMedications()]))
      .then(([saved, list]) => {
        if (!active) return;
        setDay(draftOf(saved));
        setMeds(list);
        setFailed(false);
      })
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, [date, version, medsVersion]);

  const go = (n: number) => navigate(`/sprout/${shiftDay(date, n)}`, { replace: true });
  const label = dayName(date);

  return (
    <PageShell title="Daily Sprout" subtitle="One small page for each day." pet>
      <div className="sprout-daynav" role="group" aria-label="Day">
        <button type="button" className="month-nav" onClick={() => go(-1)} aria-label="Previous day">
          ‹
        </button>
        <div className="sprout-day" aria-live="polite">
          <strong>{label}</strong>
          {['Today', 'Tomorrow', 'Yesterday'].includes(label) && (
            <span>{new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</span>
          )}
        </div>
        <button type="button" className="month-nav" onClick={() => go(1)} aria-label="Next day">
          ›
        </button>
      </div>
      {date !== todayKey() && (
        <button type="button" className="see-more sprout-today" onClick={() => navigate('/sprout', { replace: true })}>
          Back to today
        </button>
      )}
      {day && <IntentionLine key={date} date={date} intention={day.intention} />}

      {failed && (
        <div className="card form-error" role="alert">
          Couldn't read this day on this device.
        </div>
      )}
      {day && (
        <>
          <FoodCard date={date} foods={day.foods} />
          <MovementCard key={date} date={date} day={day} />
          <WaterCard date={date} water={day.water} />
          <MedsCard date={date} day={day} meds={meds} onAdded={() => setMedsVersion((v) => v + 1)} />
          <TodosCard date={date} todos={day.todos} />
        </>
      )}

      <QuickEntryPanel date={date} />
    </PageShell>
  );
}
