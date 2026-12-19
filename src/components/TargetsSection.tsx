import { useState } from 'react';
import { clearDraft, readDraft, writeDraft } from '../lib/drafts';
import { SaveRow } from './useDraftField';
import { TARGETS, type AppSettings, type TargetKey } from '../lib/settings';

const KEYS = Object.keys(TARGETS) as TargetKey[];

/** Settings → Daily Sprout targets: calories, protein, added sugar and water (whole numbers). */
export default function TargetsSection({ settings, update }: { settings: AppSettings; update: (next: Partial<AppSettings>) => void }) {
  // Typed numbers wait for Save (and are kept as a draft if I leave the page); nothing changes per keystroke.
  const [text, setText] = useState<Record<TargetKey, string>>(() => Object.fromEntries(KEYS.map((k) => [k, readDraft(`target.${k}`) ?? String(settings[k])])) as Record<TargetKey, string>);
  const [error, setError] = useState<TargetKey | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const changed = KEYS.some((k) => text[k].trim() !== String(settings[k]));

  function change(key: TargetKey, value: string) {
    setText((t) => ({ ...t, [key]: value }));
    setError(null);
    setJustSaved(false);
    if (value.trim() === String(settings[key])) clearDraft(`target.${key}`);
    else writeDraft(`target.${key}`, value);
  }

  function save() {
    const next: Partial<AppSettings> = {};
    for (const key of KEYS) {
      const v = text[key].trim();
      const n = Number(v);
      const { min, max } = TARGETS[key];
      if (!/^\d+$/.test(v) || n < min || n > max) return setError(key);
      next[key] = n as never;
    }
    update(next);
    for (const k of KEYS) clearDraft(`target.${k}`);
    setText(Object.fromEntries(KEYS.map((k) => [k, String(next[k])])) as Record<TargetKey, string>);
    setJustSaved(true);
    window.setTimeout(() => setJustSaved(false), 2000);
  }

  return (
    <section className="card settings-section" aria-labelledby="targets-heading">
      <h2 id="targets-heading" className="settings-heading">
        Daily Sprout targets
      </h2>
      <p className="hint">What the calorie ring, protein, added sugar and water glasses count toward each day.</p>
      <div className="targets-grid">
        {KEYS.map((key) => (
          <label key={key} className="field">
            <span>{TARGETS[key].label}</span>
            <span className="about-number">
              <input className="input" inputMode="numeric" value={text[key]} onChange={(e) => change(key, e.target.value)} />
              <span className="about-unit" aria-hidden="true">
                {TARGETS[key].unit}
              </span>
            </span>
          </label>
        ))}
      </div>
      <SaveRow changed={changed} justSaved={justSaved} onSave={save} />
      {error && (
        <p className="form-error" role="alert">
          {TARGETS[error].label} should be a whole number from {TARGETS[error].min} to {TARGETS[error].max.toLocaleString()}.
        </p>
      )}
    </section>
  );
}
