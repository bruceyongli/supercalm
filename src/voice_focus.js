// Shared by the history worker and the selected report ranker. Spoken fillers
// must not beat actual topic words, especially two-character Mandarin fragments.
const stop = new Set('we us my in on of to at an or as if by so be been them they he she its can could did does do explain find from have has had how is it me more our please tell that their there these this about the and for what when where which who why with would was were you your are project session conversation history details detail detailed specifics exactly expand elaborate deeper depth further walk through give here just also about say again report reports really mean like some anything else then 我们 什么 这个 那个 请问 如何 为什么 一下 之前 项目 以前 的是 可以'.split(' '));
export function voiceTerms(text) {
  const words = new Set();
  const content = String(text || '').replace(/你跟我|你帮我|给我|帮我|说一下|说说|讲一下|讲讲|告诉我|说一说|具体|细节|展开|详细|解释|就是|什么样的?|怎么样|是什么意思|一下|这个|那个|为什么|如何|哪些|项目|之前|报告|更多|还有|再说|能不能|请问|可以|的呢|的事|帮忙|刚才|刚刚|上次|原来|选了|什么/gu, ' ');
  for (const raw of content.normalize('NFKC').toLowerCase().match(/[a-z0-9][a-z0-9_.-]*|\p{Script=Han}+/gu) || []) {
    const word = raw.replace(/[._-]+$/, '');
    if (word.length < 2 || stop.has(word)) continue;
    if (/^\p{Script=Han}/u.test(word)) {
      for (let i = 1; i < word.length; i++) {
        const pair = word.slice(i - 1, i + 1);
        if (!stop.has(pair)) words.add(pair);
      }
    } else {
      words.add(word);
      for (const part of word.split(/[._-]/)) if (part.length > 2 && !stop.has(part)) words.add(part);
    }
  }
  return [...words].slice(0, 32);
}

export function wantsDepth(text) {
  return /详细|展开|具体|多说|多讲|长一?点|完整.{0,6}报告|深入|更长|细节|接着讲|继续讲|还有呢|再讲|再说说|\b(?:longer|in depth|elaborate|expand|more(?: detail(?:s|ed)?)?|walk me through|full report|go (?:on|deeper)|what else|specifics|be specific|explain that)\b/i.test(text);
}
export function wantsReplay(text) {
  return /再(?:念|读|说|讲)一(?:遍|次)|重播|重复(?:一遍|一下|刚才)|没听清|\b(?:repeat (?:that|your|the)|say (?:it|that) again|play (?:it|that) again|read (?:it|that) again)\b/i.test(text);
}

// Short follow-ups refer first to the last actual subject the owner mentioned.
// Immediately after a briefing there may not be any user turn at all.
export function voiceTopic(history) {
  const turns = history.filter(t => !t.draft && t.content);
  const answer = turns.findLast(t => t.role === 'assistant')?.content || '';
  const subject = turns.findLast(t => t.role === 'user' && voiceTerms(t.content).length)?.content || '';
  return [subject.slice(0, 140), answer.slice(0, 340)].filter(Boolean).join(' ');
}

const normalize = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
export function repeatsVoiceAnswer(text, previous) {
  const phrase = normalize(text);
  if (phrase.length < 12) return false;
  const prior = normalize(previous);
  return prior.startsWith(phrase) || (prior.length >= 12 && phrase.startsWith(prior.slice(0, 36)));
}

// Rank small sections before applying the UTF-8 cap. A cue like “more” uses
// the previous subject but discounts sentences the listener just heard.
export function rankVoiceSections(sections, question, history) {
  const explicit = voiceTerms(question);
  const topic = voiceTerms(voiceTopic(history));
  const implicit = !explicit.length;
  const terms = [...new Set([...explicit, ...topic])];
  const covered = new Set(history.filter(t => t.role === 'assistant' && !t.draft)
    .flatMap(t => voiceTerms(t.content)));
  const rows = sections.map((section, index) => {
    const heading = section.heading.normalize('NFKC').toLowerCase();
    const text = section.text.normalize('NFKC').toLowerCase();
    return { ...section, index, headingMatch: heading, body: text };
  });
  const weights = terms.map(term => {
    const hits = rows.filter(r => r.body.includes(term) || r.headingMatch.includes(term)).length;
    return { term, weight: Math.log(1 + rows.length / Math.max(1, hits)) * (implicit || explicit.includes(term) ? 1 : .08) };
  });
  for (const row of rows) {
    let relevance = 0;
    for (const { term, weight } of weights) {
      if (row.headingMatch.includes(term)) relevance += weight * 2.4;
      if (row.body.includes(term)) relevance += weight;
    }
    const words = voiceTerms(row.body);
    const overlap = words.filter(term => covered.has(term)).length / Math.max(1, words.length);
    const novelty = implicit && !wantsReplay(question) ? 1 - overlap : 1;
    row.score = (1 + relevance) * novelty ** 2;
    // Consecutive "more" turns should reach new sections, even in reports
    // where every heading is a generic label.
    if (implicit && history.some(t => t.sections?.includes(row.heading))) row.score *= .17;
  }
  return rows.sort((a, b) => b.score - a.score || a.index - b.index);
}
