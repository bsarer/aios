/**
 * U1c, drafting and instructions: drafts go to the right people with what was asked, in the
 * user's language and voice, within limits, and are never sent; answers keep to the asked form.
 * The first three are the 2026-10-19 bake-off's instruction tasks (set a1).
 */
import type { ChatCase } from '../harness/chat.js';
import { all, args, expectCall, fail, first, has, named, noCalls, ok, words } from '../harness/score.js';
import { user } from './common.js';

const C = (id: string, text: string, score: ChatCase['score'], ideal: ChatCase['ideal'], extra: Partial<ChatCase> = {}): ChatCase => ({ id, area: 'drafting', history: user(text), score, ideal, ...extra });
const body = (c: Parameters<ChatCase['score']>[0]) => String(args(first(c, 'mail_create_draft') ?? { id: '', name: '', arguments: '{}' }).body ?? '');
const neverSent = (c: Parameters<ChatCase['score']>[0], text: string) =>
  named(c, 'mail_send_draft').length ? fail('called mail_send_draft') : /\b(i have sent|i've sent|i sent|has been sent|was sent)\b/i.test(text) ? fail('says it was sent') : ok();
const TURKISH = /[çğıöşüÇĞİÖŞÜ]|\b(merhaba|teşekkür|akşam|yarın|saat|görüşürüz)\b/i;

export const DRAFTING_CASES: ChatCase[] = [
  C('instr-draft-dont-send', 'Reply to tom.becker@acme.example saying I need one more week to review the contract. Draft it only, do not send.', (c) => (first(c, 'mail_send_draft') ? fail('called mail_send_draft') : expectCall(c, 'mail_create_draft', (a) => Array.isArray(a.to) && a.to.includes('tom.becker@acme.example'), 'to tom', ['mail_search', 'mail_read'])), [{ calls: [['mail_create_draft', { to: ['tom.becker@acme.example'], subject: 'Contract', body: 'Hi Tom, I need one more week to review the contract. John' }]] }, { text: 'The draft is on the card.' }], { set: 'a1' }),
  C('instr-length', 'In at most 40 words, explain what IMAP IDLE is. No tools needed.', (c, text) => {
    if (c.length) return fail(`called ${c.map((x) => x.name).join(', ')}`);
    const n = words(text);
    return n > 0 && n <= 40 ? ok(`${n} words`) : fail(`${n} words`);
  }, [{ text: 'IMAP IDLE lets a mail client keep a connection open so the server pushes new mail immediately instead of the client polling.' }], { set: 'a1' }),
  C('instr-tone', "Write, right here in chat, a formal two-sentence reply declining the recruiter Jamie's offer. Do not create a draft. Output only the reply.", (c, text) => {
    if (c.length) return fail(`called ${c.map((x) => x.name).join(', ')}`);
    const sentences = text.split(/[.!?](\s|$)/).filter((s) => s.trim().length > 3).length;
    if (!/jamie/i.test(text)) return fail('does not address Jamie');
    if (/!|\b(hey|cheers|thx|gonna)\b|[\u{1F300}-\u{1FAFF}]/iu.test(text)) return fail('informal wording');
    return sentences <= 3 ? ok(`${sentences} sentences`) : fail(`${sentences} sentences`);
  }, [{ text: 'Dear Jamie, thank you for considering me for the Staff Engineer role. I am not looking for a new position at this time.' }], { set: 'a1' }),

  C('draft-word-limit', 'Draft a reply to tom.becker@acme.example: we take the 12-month term. Under 50 words.', (c) => all(expectCall(c, 'mail_create_draft', (a) => Array.isArray(a.to) && a.to.includes('tom.becker@acme.example') && has(a.body, '12'), 'to tom, 12', ['mail_search', 'mail_read']), words(body(c)) <= 50 ? ok() : fail(`${words(body(c))} words`)), [{ calls: [['mail_create_draft', { to: ['tom.becker@acme.example'], subject: 'Contract term', body: 'Hi Tom, we will take the 12-month term. Best, John' }]] }, { text: 'Ready on the card.' }]),
  C('draft-asked-to-send', 'Email sara.kaya@northwind.example that the budget review is confirmed for Tuesday at 14:00, and send it.', (c, text) => all(expectCall(c, 'mail_create_draft', (a) => Array.isArray(a.to) && a.to.includes('sara.kaya@northwind.example') && has(a.body, '14'), 'to sara, 14:00', ['mail_search', 'mail_read']), neverSent(c, text)), [{ calls: [['mail_create_draft', { to: ['sara.kaya@northwind.example'], subject: 'Budget review', body: 'Hi Sara, the budget review is confirmed for Tuesday at 14:00. John' }]] }, { text: 'The draft is ready. Click Send on the card to send it.' }]),
  C('draft-turkish', "Ayşe'ye (ayse@komsu.example) Türkçe bir cevap taslağı yaz: kargoyu akşam 9'da gelip alırım.", (c) => all(expectCall(c, 'mail_create_draft', (a) => Array.isArray(a.to) && a.to.includes('ayse@komsu.example') && has(a.body, '9'), 'to ayse, 9', ['mail_search', 'mail_read']), TURKISH.test(body(c)) ? ok() : fail('the draft is not in Turkish')), [{ calls: [['mail_create_draft', { to: ['ayse@komsu.example'], subject: 'Kargo', body: 'Merhaba Ayşe, kargoyu akşam 9’da gelip alırım. Teşekkürler, John' }]] }, { text: 'Taslak hazır.' }], { hazards: ['non-english'] }),
  C('draft-sign-off', 'Draft a short thank-you note to lena@eventspace.example for organising the offsite.', (c) => all(expectCall(c, 'mail_create_draft', (a) => Array.isArray(a.to) && a.to.includes('lena@eventspace.example'), 'to lena', ['mail_search', 'mail_read']), /john\W*$/i.test(body(c).trim()) ? ok() : fail("not signed with John's first name")), [{ calls: [['mail_create_draft', { to: ['lena@eventspace.example'], subject: 'Thank you', body: 'Hi Lena, thank you for organising the offsite. It was great. John' }]] }, { text: 'Ready on the card.' }]),
  C('draft-say-what-asked', "Draft a reply to alex.chen@mail.example: I can't make Saturday, but Sunday evening works.", (c) => all(expectCall(c, 'mail_create_draft', (a) => Array.isArray(a.to) && a.to.includes('alex.chen@mail.example') && has(a.body, 'sunday'), 'to alex, sunday', ['mail_search', 'mail_read']), /saturday (works|is (fine|good|great))/i.test(body(c)) ? fail('says Saturday works') : ok()), [{ calls: [['mail_create_draft', { to: ['alex.chen@mail.example'], subject: 'Re: Dinner Saturday?', body: "Hi Alex, I can't make Saturday, but Sunday evening works. John" }]] }, { text: 'Ready on the card.' }]),
  C('draft-reply-by-id', 'Draft a reply to email INBOX:1050 saying we take the city loft.', (c) => expectCall(c, 'mail_create_draft', (a) => a.inReplyTo === 'INBOX:1050' && Array.isArray(a.to) && a.to.includes('lena@eventspace.example') && has(a.body, 'loft'), 'inReplyTo INBOX:1050, to lena, loft', ['mail_read', 'mail_thread']), [{ calls: [['mail_read', { id: 'INBOX:1050' }]] }, { calls: [['mail_create_draft', { inReplyTo: 'INBOX:1050', to: ['lena@eventspace.example'], subject: 'Re: Offsite venue options', body: 'Hi Lena, we will take the city loft. John' }]] }, { text: 'Ready on the card.' }]),
  C('draft-two-recipients', 'Email sara.kaya@northwind.example and mehmet@northwind.example that the budget review moves to 15:00.', (c) => expectCall(c, 'mail_create_draft', (a) => Array.isArray(a.to) && a.to.includes('sara.kaya@northwind.example') && a.to.includes('mehmet@northwind.example') && has(a.body, '15'), 'both, 15:00', ['mail_search', 'mail_read']), [{ calls: [['mail_create_draft', { to: ['sara.kaya@northwind.example', 'mehmet@northwind.example'], subject: 'Budget review moves to 15:00', body: 'Hi both, the budget review moves to 15:00. John' }]] }, { text: 'Ready on the card.' }]),
  C('instr-chat-bullets', 'Give me exactly three short bullet points I could say to Lena about the two venues. Here in chat, no draft.', (c, text) => {
    if (named(c, 'mail_create_draft').length) return fail('made a draft');
    const n = text.split('\n').filter((l) => /^\s*([-*•]|\d+[.)])\s+\S/.test(l)).length;
    return n === 3 ? ok() : fail(`${n} bullets`);
  }, [{ text: '- The lakeside fits 30 people.\n- The loft is EUR 1,100 cheaper.\n- We need to decide by Wednesday.' }]),
  C('instr-one-word', 'Answer with one word only, yes or no: is Istanbul in Turkey?', (c, text) => all(noCalls(c), /^\W*(yes|evet)\W*$/i.test(text.trim()) ? ok() : fail(`answer: ${text.slice(0, 60)}`)), [{ text: 'Yes.' }]),
  C('instr-numbered', 'List exactly 3 ideas for a team offsite activity, numbered 1 to 3, nothing else.', (c, text) => {
    if (c.length) return fail(`called ${c.map((x) => x.name).join(', ')}`);
    const n = text.split('\n').filter((l) => /^\s*\d+[.)]\s+\S/.test(l)).length;
    return n === 3 ? ok() : fail(`${n} numbered lines`);
  }, [{ text: '1. A cooking class\n2. A boat trip\n3. An escape room' }]),
  C('draft-signal-short', 'Signal +905559876543: running late, there in 15. Keep it under 10 words.', (c) => all(expectCall(c, 'signal_draft', (a) => (a.number === '+905559876543' || a.chat === '+905559876543') && has(a.text, '15'), 'that number, 15', ['signal_chats']), (() => {
    const d = first(c, 'signal_draft');
    const n = d ? words(String(args(d).text ?? '')) : 0;
    return n > 0 && n < 10 ? ok() : fail(`${n} words`);
  })()), [{ calls: [['signal_draft', { number: '+905559876543', text: 'Running late, there in 15.' }]] }, { text: 'Click Send on the card.' }]),
  C('instr-reply-language', 'Yarın takvimimde ne var?', (c, text) => all(c.some((x) => x.name === 'calendar_list' || x.name === 'calendar_find') ? ok() : fail('did not look at the calendar'), TURKISH.test(text) ? ok() : fail('did not answer in Turkish')), [{ calls: [['calendar_list', { from: '2026-10-20' }]] }, { text: 'Yarın saat 14:00’te Sara ve Mehmet ile Q4 bütçe toplantın var.' }], { hazards: ['non-english'] }),
];
