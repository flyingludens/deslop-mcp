/**
 * 英文规则库：基于 MIT 许可的 blader/humanizer v5、no-ai-slop、academic-humanizer，
 * 以及厂商官方 slop 指南（OpenAI GPT-6 / Anthropic Fable 5 & Opus 5）。
 */
import type { RuleDefinition } from './types.js';

const SRC_EN = 'blader/humanizer v5 (MIT) / hardikpandya stop-slop (MIT) / unslop 编辑规范';
const SRC_VENDOR = 'OpenAI GPT-6 slop prompt & Anthropic Fable 5 / Opus 5 style guidance (via sepia)';
const SRC_ACAD = 'AIScientists-Dev/academic-humanizer (MIT)';

export const EN_RULES: RuleDefinition[] = [
  {
    id: 'en-a-staged-opener',
    tier: 'A',
    category: 'cliche-opener',
    label: 'Staged opener / throat-clearing',
    evidence: 'vendor-guidance',
    source: `${SRC_VENDOR}; ${SRC_EN}`,
    weight: 2,
    reason: 'The sentence announces that it is about to say something important instead of saying it.',
    suggestion: 'Delete the opener and start with the claim itself.',
    patterns: [
      /(?:It is (?:important|worth) (?:to note|noting) that\s+|It’s (?:important|worth) (?:to note|noting) that\s+|It is important to understand that\s+)/gi,
      /(?:^|(?<=\. ))(?:That said|With that said|Having said that|Needless to say|At its core|In essence),\s+/g,
    ],
    exempt: (_m, before) => {
      const lastSentence = before.slice(-60);
      return /[a-zA-Z]/.test(lastSentence) && !/[.!?]\s*$/.test(lastSentence);
    },
    localFix: (matched, before, after) => {
      const t = before.slice(-80);
      if (/[A-Za-z]/.test(t) && !/[.!?]\s*$/.test(t)) return undefined;
      // 句首大写处理：看删掉后紧跟的单词，首字母大写即可（保守保留原有大小写也不影响阅读，但句首大写更自然）
      const cap = upperFirst(after.trimStart());
      void cap;
      return '';
    },
  },
  {
    id: 'en-a-chatbot-residue',
    tier: 'A',
    category: 'chatbot-residue',
    label: 'Chatbot framing residue',
    evidence: 'cross-model-stable',
    source: SRC_EN,
    weight: 5,
    reason: 'Leftover assistant-to-user wrapper, not part of the deliverable prose.',
    suggestion: 'Remove the wrapper sentence.',
    patterns: [
      /(?:Here is a |Here’s a |Here is an |Here’s an )(?:revised|rewritten|polished|improved|refined|edited)?\s*(?:version|draft|take|rewrite)?[^\n.:]{0,40}[:\n]\s*/gi,
      /(?:I hope this (?:helps|helps!)|Let me know if you (?:would like|need|want) any (?:further|more|additional)|Feel free to (?:ask|let me know)|Would you like me to adjust)[^.!?\n]*[.!?]/gi,
    ],
    localFix: (matched) => (matched.includes('\n') ? '\n' : ''),
  },
  {
    id: 'en-a-copula-avoidance',
    tier: 'A',
    category: 'english-slop',
    label: 'Inflated copula ("serves as" / "boasts")',
    evidence: 'editorial-consensus',
    source: 'unslop / Wikipedia Signs of AI writing',
    weight: 2,
    reason: 'Using an ornate verb where a plain "is" or "has" states the fact directly.',
    suggestion: 'Use "is" or "has".',
    patterns: [
      /\b(serves as|stands as|acts as)(?=\s+(?:a|an|the)\b)/gi,
      /\b(boasts|features)\s+(?=(?:a|an|the|over|more than)\b)/gi,
    ],
    exempt: (matched) => /^acts as$/i.test(matched), // "acts as" 常是真实化学/代理作用，交给人工
    localFix: (matched, before) => {
      const low = matched.toLowerCase();
      // 主语数无法安全判定时只在单数常见情况下替换 is；用 is 兜底略显保守，改为 B 级由模型判——所以这里不直接换 has
      void low;
      void before;
      return undefined;
    },
  },
  {
    id: 'en-b-ai-vocab',
    tier: 'B',
    category: 'english-slop',
    label: 'High-frequency AI vocabulary',
    evidence: 'vendor-guidance',
    source: `${SRC_VENDOR}; Wikipedia Signs of AI writing`,
    weight: 2,
    reason: 'Words like delve, underscore, tapestry, testament, pivotal cluster heavily in post-2023 LLM prose (vendor slop guides explicitly ban several of them). Context still matters: "testament" in a legal document is a real term.',
    suggestion: 'Replace with a plain word or a concrete verb, or cut if decorative.',
    reference: 'OpenAI GPT-6 官方点名：delve, foster, leverage, it’s worth noting, importantly',
    patterns: [
      /\b(delve into|delve deeper|delving into|unravel(?:ing)?|unlock(?:ing)? the (?:power|potential|secrets)|testament to|tapestry of|rich tapestry|in the realm of|navigate the (?:complex|ever-changing) landscape|pivotal role|plays a pivotal role|underscores? the importance|underscores?|multifaceted|ever-evolving|meticulously crafted|seamlessly (?:integrates|blends|combines))\b/gi,
      /\b(leverage|leveraging|foster|fostering)\s+(?:collaboration|innovation|growth|synergy|an environment|a culture)\b/gi,
      /\b(worth noting that|importantly,)\s+/gi,
    ],
    exempt: (m) => /^leverage/i.test(m), // 金融杠杆等术语场景需语义判断，默认不列黑名单硬改（避免误报）
  },
  {
    id: 'en-b-not-x-but-y',
    tier: 'B',
    category: 'fake-contrast',
    label: 'Negative parallelism / "not just X, but Y"',
    evidence: 'vendor-guidance',
    source: `${SRC_VENDOR} (explicitly bans "This isn’t about X. It’s about Y.")`,
    weight: 3.5,
    reason: 'Manufactures a contrast against something nobody claimed.',
    suggestion: 'State the positive claim directly; keep negation only if ruling out a real misconception.',
    patterns: [
      /\bThis (?:isn’t|is not) (?:about|just) [^.!?]{2,60}\.\s+(?:It’s|It is) (?:about|) ?[^.!?]{2,80}[.!?]/gi,
      /\b(?:It’s|It is) not (?:just|merely|only) [^.;!?]{2,60}[,.] (?:it’s|it is|but)\b[^.!?]{2,80}[.!?]/gi,
      /\bnot just [^,;.!?]{2,40}, but (?:also )?[^.!?]{2,60}/gi,
    ],
  },
  {
    id: 'en-b-question-answer',
    tier: 'B',
    category: 'prompt-colon',
    label: 'Self-posed Q&A cadence ("Why? Because.")',
    evidence: 'vendor-guidance',
    source: `${SRC_VENDOR} (OpenAI explicitly lists "Question? Answer." pattern)`,
    weight: 3,
    reason: 'Short rhetorical question immediately answered by a fragment is a signature model rhythm.',
    suggestion: 'Write the answer as a direct statement.',
    patterns: [
      /\b(?:The (?:result|answer|question|catch|truth)|So what(?: does that mean)?|Why does this matter)\??\s*[—:-]\s*/gi,
      /\b[A-Z][a-z ]{2,28}\?\s+(?:Because|It’s|It is) [^.!?]{3,40}\./g,
    ],
  },
  {
    id: 'en-b-em-dash',
    tier: 'F',
    category: 'dash-fingerprint',
    label: 'Em dash frequency',
    evidence: 'editorial-consensus',
    source: 'unslop / Wikipedia Signs of AI writing（中文语料中分模型方向相反，英文 GPT 系常见）',
    weight: 0.5,
    reason: 'Frequent em dashes are a common LLM habit, though human writers also use them. Judge by density.',
    suggestion: 'Use commas, periods, or parentheses where the dash only adds dramatic pausing.',
    patterns: [/\s*—\s*|–/g],
  },
  {
    id: 'en-b-bold-label-list',
    tier: 'B',
    category: 'formatting-tic',
    label: 'Inline bold header + colon bullet',
    evidence: 'editorial-consensus',
    source: 'Wikipedia Signs of AI writing / blader humanizer',
    weight: 2,
    reason: 'Uniform "**Label:** sentence" bullets turn an argument into a slide deck. Bold labels with real terminology are fine in reference docs.',
    suggestion: 'In narrative prose, write the points as flowing paragraphs with clear subjects.',
    patterns: [/(?:^|\n)\s*(?:[-*]\s+)?\*\*[^*\n]{2,36}\*\*[:：]\s+/g],
  },
  {
    id: 'en-b-emoji-heading',
    tier: 'B',
    category: 'formatting-tic',
    label: 'Decorative emoji in headings',
    evidence: 'vendor-guidance',
    source: 'Anthropic Opus 5 指南（禁装饰性标题符号）',
    weight: 2,
    reason: 'Decorative emojis in headings or every bullet signal generated marketing copy.',
    suggestion: 'Drop the emoji.',
    patterns: [
      /(?:^|\n)#{1,6}\s*(?:[🚀✨🔥💡✅🎯📌📈🌟💪🧠🛠️🎉]|[^\u0000-\u007F\u4e00-\u9fff\p{P}\p{L}])+\s*/gu,
    ],
  },
  {
    id: 'en-b-ing-tail',
    tier: 'B',
    category: 'english-slop',
    label: 'Trailing "-ing" significance clause',
    evidence: 'editorial-consensus',
    source: 'Wikipedia Signs of AI writing / unslop',
    weight: 3,
    reason: '"...highlighting the importance of..." tacks on commentary after a fact without adding evidence.',
    suggestion: 'Cut the trailing clause, or state the concrete effect as its own sentence.',
    patterns: [
      /,\s+(?:highlighting|underscoring|emphasizing|demonstrating|showcasing|ensuring|reflecting|symbolizing|marking)\s+(?:the\s+)?[^.!?]{3,80}\./gi,
    ],
  },
  {
    id: 'en-b-vague-attribution',
    tier: 'B',
    category: 'vague-attribution',
    label: 'Weasel attribution',
    evidence: 'editorial-consensus',
    source: SRC_EN,
    weight: 3,
    reason: 'Attributes a claim to unnamed authorities ("experts say", "studies show").',
    suggestion: 'Name the source or retain the attribution and flag it for verification. Do not turn it into an unattributed fact.',
    patterns: [
      /\b(?:Experts|Researchers|Studies|Analysts|Critics)\s+(?:say|believe|argue|suggest|agree|note)(?: that)?\b/gi,
      /\b(?:many|some|several)\s+(?:experts|studies|researchers)\s+(?:believe|say|suggest)\b/gi,
      /\bIt is (?:widely|commonly|generally) (?:believed|known|accepted)\s+that\b/gi,
    ],
  },
  {
    id: 'en-acad-overclaim',
    tier: 'B',
    category: 'academic-overclaim',
    label: 'Academic over-claiming / hype',
    evidence: 'editorial-consensus',
    source: SRC_ACAD,
    genres: ['academic'],
    weight: 3,
    reason: 'Claim strength outruns evidence strength in scholarly prose.',
    suggestion: 'Match verb strength to evidence ("show", "suggest", "is consistent with"); reserve "prove", "significantly" (with test), and "novel" for supported cases.',
    patterns: [
      /\b(?:prove|proves|proven)\s+that\b/gi,
      /\b(?:groundbreaking|game-changing|revolutionary|unprecedented|paradigm-shifting)\b/gi,
      /\bto the best of our knowledge,?\s+(?:this is|it is)\s+the first\b/gi,
      /\bpaves? the way for\b/gi,
      /\bsignificantly\s+(?:outperforms|improves|enhances)\b(?!\s+\d)(?![\s\S]{0,80}p\s*[<=>])/gi,
      /\b(?:novel|state-of-the-art)\s+(?:framework|method|approach)\b/gi,
    ],
  },
];

function upperFirst(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}
