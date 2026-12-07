/*
  Before/after check for the Talk companion: the SAME conversations, run through the previous api/talk.ts (from git)
  and the current one, with the real model. Writes talk-compare.md for you to read side by side.

    CHAT_API_KEY=sk-... npx tsx scripts/talk-compare.mts            (uses your CHAT_MODEL, default gpt-5-mini)
    CHAT_API_KEY=sk-... npx tsx scripts/talk-compare.mts HEAD~1     (compare against another commit)
    CHAT_API_KEY=sk-... npx tsx scripts/talk-compare.mts old-talk.ts   (or a path to an older copy)
    npx tsx scripts/talk-compare.mts --dry                          (no key, no network: checks the script itself)

  The key stays in your terminal; nothing is saved except the conversation text in talk-compare.md (delete it after).
*/
import { execSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const env = (globalThis as unknown as { process: { env: Record<string, string | undefined>; argv: string[] } }).process;
const dry = env.argv.includes('--dry');
const ref = env.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'HEAD';
if (!dry && !env.env.CHAT_API_KEY) throw new Error('Set CHAT_API_KEY in your terminal first (or use --dry).');
if (dry) {
  env.env.CHAT_API_KEY = 'dry';
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: 'Dry run reply.' }, finish_reason: 'stop' }] }))) as typeof fetch;
}

const dir = mkdtempSync(join(tmpdir(), 'talk-compare-'));
// `ref` is a git commit, or a path to an older copy of talk.ts.
writeFileSync(join(dir, 'before.ts'), existsSync(ref) ? readFileSync(ref) : execSync(`git show ${ref}:api/talk.ts`, { maxBuffer: 10_000_000 }));
const before = await import(pathToFileURL(join(dir, 'before.ts')).href);
const after = await import(pathToFileURL(join(process.cwd(), 'api/talk.ts')).href);

type Convo = { name: string; entry: string; user: string[] };
const convos: Convo[] = [
  { name: 'Feeling behind', entry: 'Saw that three people from my year got promoted. I closed my laptop and sat there for an hour.', user: ["I feel like everyone around me knows what they're doing with their life and I'm just wasting mine."] },
  { name: 'Friends went out', entry: 'Found out on Instagram that they all went to dinner. Nobody mentioned it.', user: ['My friends went out without me. I feel like nobody actually likes me.', 'It has happened twice this month, but before that they always invited me.'] },
  { name: 'Bad day', entry: 'Long day. Everything irritated me.', user: ["I'm just so tired today. Everything annoyed me and I don't want to do anything."] },
  { name: 'Guilt about visiting', entry: 'Mum called about the weekend.', user: ["My mum wants me to visit this weekend, but I really don't want to. I feel like such a bad daughter.", "I do love her. It's just that every visit turns into a list of what I'm doing wrong."] },
  { name: 'Relationship, with a correction and an advice request', entry: 'Tried again to tell him I want him to be curious about my life. He said okay.', user: [
    "I don't want to have to tell him what questions to ask me because then it doesn't mean anything.",
    "I've told him everything already. It feels useless to keep saying it.",
    "No, I'm not going to give him examples, because then he'll just reuse them.",
    'What else can I say to make him understand?',
    "But if I stop explaining, nothing changes.",
  ] },
  { name: 'Misread problem, then corrected', entry: 'My manager gave me feedback in front of everyone today.', user: ["My manager gave me feedback in front of everyone today and I can't stop replaying it.", "It wasn't harsh at all. It's that he never says anything to me one on one first."] },
  { name: 'Asks what to do', entry: 'Went round and round about the flatmate again.', user: ["Okay, I understand why I'm feeling this way now. But what should I actually do?"] },
];

const words = (t: string) => t.trim().split(/\s+/).length;
const check = (t: string) =>
  [/\?\s*$/.test(t.trim()) ? 'ends with question' : '', /^\s*([-•*]|\d+[.)])\s/m.test(t) ? 'list' : '', /(want me to|should we|would you like me to)/i.test(t) ? 'offer' : '', /(sounds like|i can hear|your feelings are valid|you deserve)/i.test(t) ? 'stock phrase' : '', /—/.test(t) ? 'em dash' : '']
    .filter(Boolean)
    .join(', ') || '-';

async function play(mod: { POST: (r: Request) => Promise<Response> }, c: Convo) {
  const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  const send = async (mode: 'open' | 'reply') => {
    const res = await mod.POST(new Request('https://talk.local/api/talk', {
      method: 'POST',
      headers: { origin: 'https://talk.local', host: 'talk.local', 'content-type': 'application/json' },
      body: JSON.stringify({ mode, entry: { title: '', body: c.entry }, messages }),
    }));
    const data = (await res.json()) as { reply?: string; error?: string };
    return data.reply ?? `[error: ${data.error}]`;
  };
  const turns: Array<{ who: string; text: string }> = [];
  const first = await send('open');
  messages.push({ role: 'assistant', content: first });
  turns.push({ who: 'Thrive (opening)', text: first });
  for (const u of c.user) {
    messages.push({ role: 'user', content: u });
    turns.push({ who: 'Me', text: u });
    const r = await send('reply');
    messages.push({ role: 'assistant', content: r });
    turns.push({ who: 'Thrive', text: r });
  }
  return turns;
}

let out = `# Talk companion, before and after\n\nBefore = api/talk.ts at ${ref}. After = your working copy. Same entries, same things said by "Me". Replies differ because each side answers its own earlier replies.\n`;
for (const c of convos) {
  out += `\n## ${c.name}\n\nEntry: ${c.entry}\n`;
  const [b, a] = [await play(before, c), await play(after, c)];
  for (const [label, turns] of [['BEFORE', b], ['AFTER', a]] as const) {
    out += `\n### ${label}\n\n`;
    for (const t of turns) out += t.who.startsWith('Thrive') ? `**${t.who}** (${words(t.text)} words; ${check(t.text)}): ${t.text}\n\n` : `**Me:** ${t.text}\n\n`;
  }
}
writeFileSync('talk-compare.md', out);
console.log(`Wrote talk-compare.md (${convos.length} conversations, before = ${ref}).`);
