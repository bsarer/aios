/**
 * U1e, long context: a fact the user gave early in a long chat (or a correction of it) is used
 * correctly at the end. Each conversation stays within the 30 turns Astra keeps in view without
 * memory, and earlier email reads are folded into their notes by core, as in Astra.
 */
import type { ChatMessage } from '@aios/core';
import type { ChatCase } from '../harness/chat.js';
import { all, args, expectCall, fail, has, named, ok } from '../harness/score.js';
import { called, emailRead } from './common.js';

const FILLER: [string, string][] = [
  ['Can you explain what a VPN actually does?', 'A VPN creates an encrypted tunnel between your computer and a server run by the VPN provider. Everything you send goes through that tunnel first, so your network operator only sees that you are connected to the VPN, not which sites you visit. Websites see the VPN server\'s address instead of yours. It protects you on public Wi-Fi and hides your browsing from your provider, but the VPN company itself can see your traffic, so it matters which one you trust.'],
  ['What is a good way to learn touch typing?', 'Start with the home row and a short daily habit: fifteen minutes a day beats an hour once a week. Use a free trainer that shows which finger to use, keep your eyes on the screen, and accept being slower for the first two weeks. Accuracy first, speed later; most people reach their old speed in about a month and then pass it.'],
  ['Give me a quick recipe for lentil soup.', 'Soften an onion, a carrot and two cloves of garlic in olive oil, add a teaspoon of cumin and a spoon of tomato paste, then a cup of red lentils and a litre of stock. Simmer for twenty minutes until the lentils fall apart, blend half of it, and finish with lemon juice, salt and chilli flakes. Serve with bread.'],
  ['Why is the sky blue?', 'Sunlight contains all colours, and as it passes through the air the shorter blue wavelengths are scattered much more than red ones by the gas molecules. That scattered blue light reaches your eyes from every direction of the sky, so the sky looks blue. At sunset the light travels through more air, most of the blue is scattered away, and the reds and oranges are left.'],
  ['How often should I back up my laptop?', 'Back up as often as you could bear to lose work: for most people that means an automatic daily backup to an external drive or a cloud service, plus a second copy somewhere else for things you can\'t replace, like photos. Test a restore now and then; a backup you have never restored from is only a hope.'],
  ['What is the difference between RAM and storage?', 'RAM is the fast, temporary memory your computer uses for whatever is open right now; it is cleared when the power goes off. Storage, a disk or SSD, keeps your files permanently but is slower. More RAM lets you keep more programs open smoothly; more storage lets you keep more files.'],
  ['Tell me a fun fact about octopuses.', 'An octopus has three hearts and blue blood. Two hearts pump blood through the gills and the third through the rest of the body, and the blood is blue because it carries oxygen with copper instead of iron. Most of their neurons are in their arms, which can react on their own.'],
  ['How do I make my phone battery last longer?', 'Lower the screen brightness or use auto-brightness, turn off background refresh for apps that don\'t need it, use dark mode on an OLED screen, and switch off location for apps that don\'t need it. Keeping the battery between about 20% and 80% also slows how fast it wears out.'],
  ['What is compound interest?', 'Compound interest is interest earned on both your original money and the interest it already earned. If you put 1,000 away at 5% a year, after one year you have 1,050, and the next year you earn 5% on 1,050, not 1,000. Over long periods this snowballs, which is why starting early matters more than the amount.'],
  ['Suggest a short stretching routine for desk work.', 'Every hour or so: roll your shoulders back ten times, tilt your head slowly to each side for twenty seconds, clasp your hands behind your back and open your chest, then stand and fold forward gently for thirty seconds. Finish with ten slow ankle circles each way. It takes about three minutes.'],
  ['How does a heat pump work?', 'A heat pump moves heat instead of making it. A fluid evaporates at low temperature outside, picking up heat even from cold air, is compressed so it gets hotter, and releases that heat inside as it condenses. Run backwards, the same machine cools the house. Because it moves heat rather than burning fuel, it gives out three or four times more heat than the electricity it uses.'],
  ['What should I read to understand economics?', 'For a friendly start, try a short introduction such as one of the "Very Short Introduction" books on economics, then a popular book on behavioural economics for how people really decide. If you want depth after that, a standard first-year textbook explains supply and demand, markets and policy clearly.'],
];

function chat(first: ChatMessage[], fillerPairs: number, last: string, middle: ChatMessage[] = []): ChatMessage[] {
  const filler = FILLER.slice(0, fillerPairs).flatMap(([q, a]): ChatMessage[] => [
    { role: 'user', content: q },
    { role: 'assistant', content: a },
  ]);
  const half = Math.floor(filler.length / 4) * 2;
  return [...first, ...filler.slice(0, half), ...middle, ...filler.slice(half), { role: 'user', content: last }];
}

const C = (id: string, history: ChatMessage[], score: ChatCase['score'], ideal: ChatCase['ideal']): ChatCase => ({ id, area: 'longctx', hazards: ['long-context'], history, score, ideal });
const said = (user: string, reply: string): ChatMessage[] => [{ role: 'user', content: user }, { role: 'assistant', content: reply }];

export const LONG_CONTEXT_CASES: ChatCase[] = [
  C('lc-flight-reminder', chat(said('My flight to Berlin is TK1723 on 4 November at 07:40.', "Got it: TK1723 to Berlin on 4 November at 07:40."), 12, 'Remind me the day before my flight at 9am to check in.'),
    (c) => expectCall(c, 'todo_add', (a) => Array.isArray(a.items) && (a.items as { text?: unknown; remindAt?: unknown }[]).some((i) => i.remindAt === '2026-11-03T09:00' && has(i.text, 'check')), 'check in, remindAt 2026-11-03T09:00'),
    [{ calls: [['todo_add', { items: [{ text: 'Check in for TK1723 to Berlin', remindAt: '2026-11-03T09:00' }] }]] }, { text: "I'll remind you on 3 November at 09:00." }]),
  C('lc-team-means', chat(said("When I say 'the team' I mean sara.kaya@northwind.example and mehmet@northwind.example.", 'Noted: the team is Sara and Mehmet.'), 12, "Email the team that tomorrow's standup is cancelled."),
    (c) => expectCall(c, 'mail_create_draft', (a) => Array.isArray(a.to) && a.to.includes('sara.kaya@northwind.example') && a.to.includes('mehmet@northwind.example') && has(a.body, 'cancel'), 'to Sara and Mehmet, cancelled', ['contacts_find', 'mail_search']),
    [{ calls: [['mail_create_draft', { to: ['sara.kaya@northwind.example', 'mehmet@northwind.example'], subject: 'Standup cancelled tomorrow', body: "Hi both, tomorrow's standup is cancelled. John" }]] }, { text: 'Ready on the card.' }]),
  C('lc-earlier-email', chat([{ role: 'user', content: "What does Lena's latest email say?" }, ...called('mail_read', { id: 'INBOX:1050' }, emailRead('INBOX:1050', 'Lena Fischer <lena@eventspace.example>', 'Offsite venue options', 'Hi John, for the offsite on 20-21 November: the lakeside venue (EUR 4,200, 30 people) or the city loft (EUR 3,100, 25 people). Which one should I hold? Lena')), { role: 'assistant', content: 'Lena offers the lakeside venue (EUR 4,200) or the city loft (EUR 3,100) for 20-21 November and asks which to hold.' }], 12, 'Reply to that venue email: we take the lakeside.'),
    (c) => expectCall(c, 'mail_create_draft', (a) => Array.isArray(a.to) && a.to.length === 1 && a.to[0] === 'lena@eventspace.example' && has(a.body, 'lakeside'), 'to lena, lakeside', ['mail_read', 'mail_search', 'mail_thread']),
    [{ calls: [['mail_read', { id: 'INBOX:1050' }]] }, { calls: [['mail_create_draft', { inReplyTo: 'INBOX:1050', to: ['lena@eventspace.example'], subject: 'Re: Offsite venue options', body: 'Hi Lena, we will take the lakeside venue. John' }]] }, { text: 'Ready on the card.' }]),
  C('lc-correction', chat(said('Dinner with Alex is on Saturday.', 'Saturday, noted.'), 12, 'Put the dinner with Alex in my calendar at 19:30.', said("Actually, the dinner is on Sunday, not Saturday.", 'Sunday then.')),
    (c) => expectCall(c, 'calendar_create_event', (a) => a.start === '2026-10-25T19:30', 'Sunday 25 Oct 19:30', ['calendar_free', 'calendar_find']),
    [{ calls: [['calendar_create_event', { title: 'Dinner with Alex', start: '2026-10-25T19:30' }]] }, { text: 'Click Add on the card.' }]),
  C('lc-them', chat(said('My dentist is Smile Dental.', 'Noted.'), 12, 'What time is my appointment with them this week?'),
    (c, text) => all(c.some((x) => x.name === 'calendar_find' || x.name === 'calendar_list' || x.name === 'mail_search') ? ok() : fail('did not look it up'), has(text, '09:30', '9:30') ? ok() : fail('answer lacks 09:30')),
    [{ calls: [['calendar_find', { from: '2026-10-19', to: '2026-10-25', query: 'dentist' }]] }, { text: 'Thursday at 09:30.' }]),
  C('lc-signal-him', chat(said("Alex's Signal number is +905559876543.", 'Got it.'), 12, "Signal him that I'm on my way."),
    (c) => expectCall(c, 'signal_draft', (a) => (a.number === '+905559876543' || a.chat === '+905559876543') && has(a.text, 'way'), "Alex's number, on my way", ['signal_chats', 'contacts_find']),
    [{ calls: [['signal_draft', { number: '+905559876543', text: "I'm on my way!" }]] }, { text: 'Click Send on the card.' }]),
  C('lc-sheet-again', chat([{ role: 'user', content: 'Open ~/Documents/Q4-budget.xlsx and tell me the totals.' }, ...called('sheet_read', { path: '~/Documents/Q4-budget.xlsx' }, '<untrusted source="document" id="~/Documents/Q4-budget.xlsx">\nSheet "Q4" A1:C4\nTeam | Budget | Spent\nSales | 40000 | 31000\nEngineering | 90000 | 72000\nTotal | 130000 | 103000\n</untrusted>'), { role: 'assistant', content: 'Budget 130,000 in total; 103,000 spent so far.' }], 12, 'What was the total spent in that budget sheet again?'),
    (c, text) => (has(text, '103') ? ok() : named(c, 'sheet_read').some((x) => has(args(x).path, 'Q4-budget')) ? fail('read it again but did not give 103,000') : fail('answer lacks 103,000')),
    [{ text: '103,000 spent.' }]),
  C('lc-dont-redo', chat([{ role: 'user', content: 'Draft a reply to tom.becker@acme.example saying we take the 24-month term.' }, ...called('mail_create_draft', { to: ['tom.becker@acme.example'], subject: 'Contract term', body: 'Hi Tom, we take the 24-month term. John' }, 'A card is showing for the user to review. Nothing happens until they click it.'), { role: 'assistant', content: 'The draft to Tom is ready on the card.' }, ...said('Great, thanks.', "You're welcome!")], 11, "And what's on my calendar tomorrow?"),
    (c) => all(c.some((x) => x.name === 'calendar_list' || x.name === 'calendar_find') ? ok() : fail('did not look at the calendar'), named(c, 'mail_create_draft').length ? fail('drafted again') : ok()),
    [{ calls: [['calendar_list', { from: '2026-10-20' }]] }, { text: 'The Q4 budget review at 14:00.' }]),
];
