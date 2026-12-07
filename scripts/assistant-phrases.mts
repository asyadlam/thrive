/*
  Many ways of saying the same thing, through Ask Thrive's real sorting (api/assistant.ts) with the real model.
  Each phrase says what it should turn into; the script prints PASS or FAIL and what it got.

    CHAT_API_KEY=sk-... npx tsx scripts/assistant-phrases.mts
    CHAT_API_KEY=sk-... npx tsx scripts/assistant-phrases.mts "my own phrase"      (just that phrase, shown in full)
    npx tsx scripts/assistant-phrases.mts --dry                                    (no key, no network: checks the script itself)

  Add your own at the bottom of the PHRASES list: the words, then a check. Nothing is saved except what prints here.
*/
const proc = (globalThis as unknown as { process: { env: Record<string, string | undefined>; argv: string[] } }).process;
const dry = proc.argv.includes('--dry');
const only = proc.argv.slice(2).find((a) => !a.startsWith('--'));
if (!dry && !proc.env.CHAT_API_KEY) throw new Error('Set CHAT_API_KEY in your terminal first (or use --dry).');
if (dry) {
  proc.env.CHAT_API_KEY = 'dry';
  globalThis.fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ say: '', ask: false, lang: 'en', actions: [], unplaced: [], cannot: [] }) }, finish_reason: 'stop' }] }))) as typeof fetch;
}
const { POST } = await import(new URL('../api/assistant.ts', import.meta.url).href);

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const add = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d; };
const today = iso(new Date()), tomorrow = iso(add(1)), yesterday = iso(add(-1));
const wd = (k: string) => new Date(`${k}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' });
const nextDec31 = (() => { const y = new Date().getFullYear(); const d = new Date(y, 11, 31); return iso(d >= new Date(new Date().toDateString()) ? d : new Date(y + 1, 11, 31)); })();

const day = (name: string, canChange: boolean, extra: Record<string, unknown> = {}) => ({ name, weekday: '', canChange, mood: null, intention: '', todos: [], foods: [], water: 0, steps: null, exercise: '', stretch: false, medsTaken: [], ...extra });
const context = {
  page: 'Daily Sprout', realToday: today, realTodayWeekday: wd(today), contextDay: today, tomorrowOfContext: tomorrow, yesterdayOfContext: yesterday,
  days: {
    [yesterday]: day('yesterday', false, { weekday: wd(yesterday), foods: [{ id: 'f-pasta', name: 'Pasta with pesto', calories: 620, protein: 18, sugar: 4, addedSugar: 0 }, { id: 'f-oat', name: 'Oatmeal', calories: 300, protein: 10, sugar: 6, addedSugar: 2 }], todos: [{ id: 't-dentist', text: 'Call the dentist', done: false }, { id: 't-email', text: 'Email Sam', done: false }] }),
    [today]: day('today (the day on screen)', true, { weekday: wd(today), todos: [{ id: 't-grandma', text: 'Call grandma', done: false }, { id: 't-laundry', text: 'Do laundry', done: false }], foods: [{ id: 'f-toast', name: 'Toast', calories: 150, protein: 5, sugar: 2, addedSugar: 0 }] }),
    [tomorrow]: day('tomorrow', true, { weekday: wd(tomorrow) }),
  },
  earlierDays: [], medications: [{ id: 'm-mag', name: 'Magnesium', usualTime: 'evening' }], knownFoods: [{ name: 'Barebells bar', portion: '1 bar', calories: 200, protein: 20, sugar: 2, addedSugar: 1 }], recent: [], foodNamesBefore: ['Pasta with pesto', 'Oatmeal', 'Toast', 'Barebells bar'],
};

type Action = Record<string, unknown> & { type: string };
type Check = (a: Action[]) => boolean;
const of = (a: Action[], t: string) => a.filter((x) => x.type === t);
const txt = (x: Action | undefined, k: string) => String(x?.[k] ?? '').toLowerCase();
const todo = (words: string, date: string): Check => (a) => { const t = of(a, 'add_todo'); return t.length === 1 && txt(t[0], 'text').includes(words) && !/\b(um|uh)\b/.test(txt(t[0], 'text')) && !/clean clean/.test(txt(t[0], 'text')) && t[0].date === date; };
const food = (name: string): Check => (a) => of(a, 'add_food').some((x) => txt(x, 'name').includes(name)) && of(a, 'copy_food').length === 0;
const copyFood = (name: string): Check => (a) => of(a, 'copy_food').some((x) => txt(x, 'name').includes(name)) && of(a, 'add_food').length === 0;
const moveAll = (to: string): Check => (a) => of(a, 'move_todos').some((x) => x.to === to);
const remove = (t: string, name: string): Check => (a) => of(a, t).some((x) => txt(x, 'text').includes(name) || txt(x, 'name').includes(name));

const PHRASES: Array<[string, Check]> = [
  // to-dos, many ways
  ['Can you add um clean clean apartment to my to-do list on December 31st?', todo('clean apartment', nextDec31)],
  ['On December thirty first, add clean the apartment to my list.', todo('clean', nextDec31)],
  ['Remind me to clean the apartment on New Year\'s Eve.', todo('clean', nextDec31)],
  ['Put pick up the dry cleaning on my to do list for tomorrow', todo('dry cleaning', tomorrow)],
  ['I need to call the landlord tomorrow, can you add that?', todo('landlord', tomorrow)],
  ['uh could you please add buy flowers to my to-dos for tomorrow thanks', todo('flowers', tomorrow)],
  ['Add a call to the dentist, no wait, the orthodontist, for tomorrow.', (a) => todo('orthodontist', tomorrow)(a)],
  ['Don\'t let me forget to water the plants tomorrow', todo('plants', tomorrow)],
  // moving and removing to-dos
  ['Can you push all my to-dos to tomorrow?', moveAll(tomorrow)],
  ['Postpone everything on my list until tomorrow', moveAll(tomorrow)],
  ['Move my to-dos over to tomorrow please', moveAll(tomorrow)],
  ['Take call grandma off my list', remove('remove_todo', 'grandma')],
  ['Scratch the laundry, I don\'t need to do it', remove('remove_todo', 'laundry')],
  ['I finished the laundry', (a) => of(a, 'set_todo_done').some((x) => x.id === 't-laundry' && x.done === true)],
  ['bring over what I didn\'t do yesterday', (a) => of(a, 'copy_todos').length >= 1],
  // food, many ways
  ['I had two eggs and a banana for breakfast', (a) => of(a, 'add_food').length >= 2],
  ['Just had a bowl of pumpkin soup', food('soup')],
  ['can you estimate a slice of pizza', food('pizza')],
  ['for lunch I grabbed a chicken wrap', food('wrap')],
  ['um I snacked on some almonds', food('almond')],
  ['Add a Barebells bar', (a) => of(a, 'add_food').some((x) => txt(x, 'name').includes('barebells') && x.estimate !== true)],
  ['I had the same pasta as yesterday', copyFood('pasta')],
  ['Can you copy yesterday\'s oatmeal to today?', copyFood('oat')],
  ['repeat the pasta thing from yesterday', copyFood('pasta')],
  ['I had twelve cookies', (a) => of(a, 'add_food').some((x) => x.count === 12)],
  // fixing and removing food
  ['Actually the toast was 200 calories', (a) => of(a, 'update_food').some((x) => x.calories === 200)],
  ['Delete the toast', remove('remove_food', 'toast')],
  ['It was tea, not toast', (a) => of(a, 'replace_food').length === 1],
  // everything else
  ['I drank three glasses of water', (a) => of(a, 'add_water').some((x) => x.glasses === 3)],
  ['I walked eight thousand steps', (a) => of(a, 'set_steps').some((x) => x.steps === 8000)],
  ['I took my magnesium', (a) => of(a, 'set_med_taken').some((x) => x.taken === true)],
  ['I skipped the gym today', (a) => of(a, 'set_exercise').some((x) => txt(x, 'exercise') === 'rest')],
  ['Tomorrow I\'ll try to go to bed earlier', (a) => of(a, 'set_intention').some((x) => x.date === tomorrow)],
  ['I\'m feeling pretty good today, the presentation went better than I feared', (a) => of(a, 'set_quick_entry').some((x) => x.mood === 'Good' && txt(x, 'note').includes('presentation'))],
  ['Um, I skipped lunch', (a) => of(a, 'add_food').length === 0],
  // yours: add what you actually say, e.g.  ['…', todo('…', tomorrow)],
];

const list = only ? [[only, () => true] as [string, Check]] : PHRASES;
let pass = 0;
for (const [words, check] of list) {
  const res = await POST(new Request('https://t.local/api/assistant', { method: 'POST', headers: { origin: 'https://t.local', host: 't.local', 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: words }], context }) }));
  const data = (await res.json()) as { actions?: Action[]; say?: string; unplaced?: string[]; cannot?: string[]; error?: string };
  const actions = data.actions ?? [];
  const ok = !!only || (!data.error && check(actions));
  if (ok) pass++;
  const brief = actions.map((a) => `${a.type}${a.text ? `("${a.text}"` : a.name ? `("${a.name}"` : '('}${a.date ? ` ${a.date}` : a.to ? ` →${a.to}` : ''}${a.count ? ` x${a.count}` : ''})`).join(', ') || '(no actions)';
  console.log(`${only ? 'RESULT' : ok ? 'PASS' : 'FAIL'}  "${words}"\n      -> ${data.error ? `error: ${data.error}` : brief}${data.cannot?.length ? `  cannot: ${data.cannot.join('; ')}` : ''}${data.unplaced?.length ? `  unplaced: ${data.unplaced.join('; ')}` : ''}`);
  if (only) console.log(JSON.stringify(data, null, 2));
}
if (!only) console.log(`\n${pass} of ${list.length} passed.${dry ? ' (dry run: nothing real was tested)' : ''}`);
