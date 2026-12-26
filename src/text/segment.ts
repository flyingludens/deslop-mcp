/**
 * 文本切分、中文分词与事实不变量提取（纯函数，无副作用）。
 */
import type { Lang, ParagraphInfo, SentenceInfo } from '../types.js';
import { maskProtected } from './shield.js';

let jiebaLoadPromise: Promise<void> | null = null;
let jiebaCutFn: ((s: string) => string[]) | null = null;

/** 预加载可选分词器；MCP 启动时调用一次 await，确保后续分词口径一致 */
export function ensureSegmenterReady(): Promise<void> {
  if (jiebaLoadPromise) return jiebaLoadPromise;
  jiebaLoadPromise = (async () => {
    try {
      const mod = await import('@node-rs/jieba');
      const dictMod = await import('@node-rs/jieba/dict.js');
      const instance = mod.Jieba.withDict(dictMod.dict);
      jiebaCutFn = (s: string) => instance.cut(s, true);
    } catch {
      jiebaCutFn = null;
    }
  })();
  return jiebaLoadPromise;
}

export function detectLanguage(text: string): Lang {
  const cjk = (text.match(/[一-鿿]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  if (cjk === 0 && latin === 0) return 'zh';
  if (cjk >= latin * 0.3) return cjk > latin * 2 ? 'zh' : 'mixed';
  return 'en';
}

export function countCjk(text: string): number {
  return (text.match(/[一-鿿]/g) ?? []).length;
}

export function countWordsApprox(text: string): number {
  const cjk = countCjk(text);
  const latinWords = (text.replace(/[一-鿿]/g, ' ').match(/[A-Za-z0-9][A-Za-z0-9'-]*/g) ?? []).length;
  return cjk + latinWords;
}

export function buildLineIndex(text: string): (offset: number) => number {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return (offset: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

export function lineOfOffset(text: string, offset: number): number {
  return buildLineIndex(text)(offset);
}

/** 提取段落，保留在原文中的真实偏移 */
export function splitParagraphs(text: string): ParagraphInfo[] {
  const out: ParagraphInfo[] = [];
  const locateLine = buildLineIndex(text);
  const re = /[^\n]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const raw = m[0];
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const lead = raw.length - raw.trimStart().length;
    const start = (m.index ?? 0) + lead;
    const end = start + trimmed.length;
    const headingMatch = trimmed.match(/^(#{1,6})\s+/);
    const bodyForLen = headingMatch ? trimmed.slice(headingMatch[0].length) : trimmed;
    out.push({
      index: out.length,
      start,
      end,
      line: locateLine(start),
      text: trimmed,
      charCount: countCjk(bodyForLen) || bodyForLen.length,
      isHeading: Boolean(headingMatch),
      headingLevel: headingMatch ? headingMatch[1]!.length : undefined,
      isListItem: /^(?:[-*+]\s+|\d+[.、)]\s*)/.test(trimmed),
      isQuoteBlock: /^>/.test(trimmed),
    });
  }
  return out;
}

const ABBREVIATIONS = new Set([
  'e.g', 'i.e', 'etc', 'vs', 'mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'fig', 'eq', 'al', 'inc', 'ltd', 'no',
]);

/**
 * 中英文混排分句。
 * 中文句读 。！？； 直接切；英文 .!? 后面跟空白且前词不是常见缩写、不是小数/版本号时才切。
 */
export function splitSentences(text: string): SentenceInfo[] {
  const paragraphs = splitParagraphs(text);
  const locateLine = buildLineIndex(text);
  const out: SentenceInfo[] = [];

  for (const p of paragraphs) {
    if (p.isQuoteBlock) continue;
    let bodyStart = p.start;
    const head = p.text.match(/^(#{1,6}\s+)/) ?? p.text.match(/^(?:[-*+]\s+|\d+[.、)]\s*)/);
    if (head) bodyStart += head[0].length;

    const s = text.slice(bodyStart, p.end);
    let segStart = 0;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]!;
      let isBoundary = false;
      if (ch === '。' || ch === '！' || ch === '？' || ch === '；' || ch === '\n') {
        isBoundary = true;
      } else if (ch === '.' || ch === '!' || ch === '?') {
        const prev = s[i - 1] ?? '';
        const next = s[i + 1] ?? '';
        if (ch === '.' && /\d/.test(prev) && /\d/.test(next)) {
          isBoundary = false;
        } else if (next && !/\s/.test(next) && !/[)"”\]」』]/.test(next)) {
          isBoundary = false;
        } else {
          // 向前取缩写 token：允许内部含点（e.g. / i.e.），去掉末尾点后与缩写表比对
          let j = i - 1;
          while (j >= 0 && /[A-Za-z.]/.test(s[j]!)) j--;
          const rawWord = s.slice(j + 1, i).toLowerCase();
          const wordNoDots = rawWord.replace(/\./g, '');
          // 单字母大写首字母缩写（如 J. R. R. Tolkien）或 e.g. / i.e. 不切
          const isInitial = rawWord.length === 1 && /[A-Z]/.test(prev);
          if (!ABBREVIATIONS.has(rawWord) && !ABBREVIATIONS.has(wordNoDots) && !isInitial) {
            isBoundary = true;
          }
        }
      }

      if (isBoundary) {
        // 句末标点后紧跟的闭引号/闭括号归当前句；连续句末标点（如「?!」「。。」）也一并归并
        while (i + 1 < s.length) {
          const nxt = s[i + 1]!;
          if (/[”"’'）)】\]》」』]/.test(nxt)) {
            i++;
            continue;
          }
          if (/[.!?！？。]/.test(nxt) && !(nxt === '.' && /\d/.test(s[i + 2] ?? ''))) {
            i++;
            continue;
          }
          break;
        }
        pushSeg(text, locateLine, bodyStart + segStart, bodyStart + i + 1, p.index, out);
        segStart = i + 1;
      }
    }
    if (segStart < s.length) {
      pushSeg(text, locateLine, bodyStart + segStart, bodyStart + s.length, p.index, out);
    }
  }
  return out;
}

function pushSeg(
  fullText: string,
  locateLine: (off: number) => number,
  rawStart: number,
  rawEnd: number,
  paragraphIndex: number,
  out: SentenceInfo[],
): void {
  let s = rawStart;
  let e = rawEnd;
  while (s < e && /\s/.test(fullText[s]!)) s++;
  while (e > s && /\s/.test(fullText[e - 1]!)) e--;
  if (s >= e) return;
  const t = fullText.slice(s, e);
  if (!/[\p{L}\p{N}]/u.test(t)) return;
  out.push({
    start: s,
    end: e,
    text: t,
    line: locateLine(s),
    index: out.length,
    paragraphIndex,
    charCount: countWordsApprox(t),
  });
}

const STOPWORDS = new Set([
  '我们', '你们', '他们', '它们', '自己', '这个', '那个', '这些', '那些', '一个', '一些', '什么', '怎么',
  '因为', '所以', '但是', '然而', '如果', '虽然', '而且', '并且', '或者', '以及', '对于', '关于', '通过',
  '进行', '可以', '能够', '需要', '已经', '还是', '就是', '不是', '没有', '这样', '那样', '非常', '比较',
  '更', '最', '很', '也', '都', '就', '才', '还', '又', '在', '是', '的', '了', '着', '过', '和', '与',
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were', 'have', 'has', 'not', 'but',
]);

/** 提取用于「相邻句实词重复 / 段内同义轮换候选」的词序列 */
export function extractContentWords(text: string): string[] {
  if (jiebaCutFn) {
    return jiebaCutFn(text).filter((w) => {
      const t = w.trim();
      if (t.length < 2) return false;
      if (STOPWORDS.has(t)) return false;
      return /[一-鿿]/.test(t);
    });
  }
  // 降级方案：提取连续中文片段中的 2-3 字片段（去掉首尾虚词），或英文词
  const out: string[] = [];
  const chunks = text.match(/[一-鿿]{2,}|[A-Za-z]{3,}/g) ?? [];
  for (const chunk of chunks) {
    if (/^[A-Za-z]+$/.test(chunk)) {
      const lw = chunk.toLowerCase();
      if (!STOPWORDS.has(lw)) out.push(lw);
      continue;
    }
    // 按常见虚词切开
    const parts = chunk.split(/[的了着过是在和与就都也很还不这那你我他它们个种之为以于其而及或]/);
    for (const p of parts) {
      if (p.length >= 2 && p.length <= 6 && !STOPWORDS.has(p)) out.push(p);
      else if (p.length > 6) {
        for (let i = 0; i < p.length - 1; i += 2) out.push(p.slice(i, i + 2));
      }
    }
  }
  return out;
}

export interface NumericFact {
  raw: string;
  normalized: string;
  kind: 'number' | 'percent' | 'date' | 'version' | 'currency' | 'cn-number';
  line: number;
}

const CN_DIGITS: Record<string, string> = {
  零: '0', 一: '1', 二: '2', 两: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9',
};

function normalizeCnNumber(cn: string): string {
  if (!cn) return '';
  // 简单映射：十/百/千 转成可读标记，用于前后比对（只要求两边口径一致）
  let result = '';
  for (const ch of cn) {
    if (CN_DIGITS[ch]) result += CN_DIGITS[ch];
    else result += ch;
  }
  return result;
}

/** 提取数字事实：阿拉伯数字（含小数、千分位、单位、%、日期、版本号、金额）与中文数字+量词 */
export function extractNumericFacts(text: string): NumericFact[] {
  // 在屏蔽代码/URL 后的文本上找，避免 URL 里的数字被当成事实数字。
  // 注意：占位符形如 ⟦DS0⟧ 本身含数字，必须先剥掉占位符再匹配，否则会凭空提出 0、1、2。
  const { masked } = maskProtected(text);
  const cleanMasked = masked.replace(/⟦\s*DS\s*\d+\s*⟧/g, ' PROTECTEDTOKEN ');
  const locateLine = buildLineIndex(cleanMasked);
  const out: NumericFact[] = [];
  const seenSpan: Array<[number, number]> = [];

  const addMatch = (start: number, raw: string, kind: NumericFact['kind'], normalized?: string) => {
    if (seenSpan.some(([s, e]) => start >= s && start < e)) return;
    seenSpan.push([start, start + raw.length]);
    out.push({
      raw,
      normalized: normalized ?? normalizeNumeric(raw),
      kind,
      line: locateLine(start),
    });
  };

  // 版本号 v1.2.3 / 1.2.3.4
  for (const m of cleanMasked.matchAll(/\bv?\d+\.\d+(?:\.\d+){1,3}(?:-[a-z0-9.]+)?\b/gi)) {
    addMatch(m.index!, m[0], 'version');
  }
  // 日期 2025-03-08 / 2025年3月8日 / 3月8日 / 12月
  for (const m of cleanMasked.matchAll(/\d{2,4}\s*[-/年]\s*\d{1,2}(?:\s*[-/月]\s*\d{1,2}日?)?|\d{1,2}\s*月\s*\d{1,2}\s*[日号]?(?:\s*(?:前后|左右|前|后|以前|之后))?/g)) {
    addMatch(m.index!, m[0], 'date');
  }
  // 带小数/千分位/范围/百分号的数字（含可选单位）
  for (const m of cleanMasked.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?(?:\s*[~～—–-]\s*\d+(?:\.\d+)?)?\s*(?:%|％|个百分点|倍|万|亿|千|百|ms|s|kg|km|GB|MB|TB|TPS|QPS|ms|元|块|美元|人民币|次|个|人|天|小时|分钟|秒|年|月|号|台|件|条|篇|页|岁)?/gi)) {
    const raw = m[0];
    const kind: NumericFact['kind'] = /[%％]|个百分点/.test(raw)
      ? 'percent'
      : /美元|人民币|元|块/.test(raw)
        ? 'currency'
        : 'number';
    addMatch(m.index!, raw, kind);
  }
  // 中文数字 + 量词/时间词（三成、两成、十倍、三天、两年、五点五、十五个）
  for (const m of cleanMasked.matchAll(/[零一二两三四五六七八九十百千万点]{1,8}(?:成|倍|个百分点|%|％|个|人|天|小时|分钟|秒|年|月|日|号|次|条|篇|章|页|元|块|万|亿)/g)) {
    const raw = m[0];
    if (/^[一-十]点[一二三四五六七八九十]$/.test(raw)) continue;
    addMatch(m.index!, raw, 'cn-number', normalizeCnNumber(raw));
  }

  // 英文数词 + 单位（four months / twenty developers）：英文规范常把 10 以下数字写成单词。
  // 故意不提取 one（和中文「一」一样常是不定冠词），也不提取无单位的裸单词避免误伤普通词。
  for (const m of cleanMasked.matchAll(/\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\s+(?:months?|weeks?|days?|years?|hours?|minutes?|seconds?|people|persons|developers?|engineers?|times|percent|notes|tags|items|GB|MB)\b/gi)) {
    addMatch(m.index!, m[0], 'cn-number', normalizeNumeric(m[0]));
  }

  out.sort((a, b) => a.line - b.line || a.raw.localeCompare(b.raw));
  return out;
}

function normalizeNumeric(raw: string): string {
  return raw
    .replace(/,/g, '')
    .replace(/\s+/g, '')
    .replace(/％/g, '%')
    .replace(/[－—–~]/g, '-')
    .toLowerCase();
}

/** 否定与情态/范围限定词：保真守卫重点看它们的净数量变化与极性翻转 */
export const MODALITY_TERMS: Array<{ term: string; group: 'negation' | 'possibility' | 'scope' | 'tense-plan' }> = [
  { term: '不', group: 'negation' },
  { term: '未', group: 'negation' },
  { term: '没有', group: 'negation' },
  { term: '无', group: 'negation' },
  { term: '并非', group: 'negation' },
  { term: '并非不', group: 'negation' },
  { term: '不能', group: 'negation' },
  { term: '不会', group: 'negation' },
  { term: '不得', group: 'negation' },
  { term: '无须', group: 'negation' },
  { term: '无需', group: 'negation' },
  { term: '可能', group: 'possibility' },
  { term: '或许', group: 'possibility' },
  { term: '也许', group: 'possibility' },
  { term: '大概', group: 'possibility' },
  { term: '有望', group: 'possibility' },
  { term: '倾向于', group: 'possibility' },
  { term: '一定程度上', group: 'possibility' },
  { term: '仅', group: 'scope' },
  { term: '只', group: 'scope' },
  { term: '至少', group: 'scope' },
  { term: '最多', group: 'scope' },
  { term: '不超过', group: 'scope' },
  { term: '超过', group: 'scope' },
  { term: '低于', group: 'scope' },
  { term: '高于', group: 'scope' },
  { term: '部分', group: 'scope' },
  { term: '通常', group: 'possibility' },
  { term: '一般', group: 'possibility' },
  { term: '计划', group: 'tense-plan' },
  { term: '拟', group: 'tense-plan' },
  { term: '预计', group: 'tense-plan' },
  { term: '将要', group: 'tense-plan' },
  { term: '将会', group: 'tense-plan' },
  { term: '尚未', group: 'tense-plan' },
  { term: '已经', group: 'tense-plan' },
  { term: '已完成', group: 'tense-plan' },
  // 英文情态与范围词（按单词边界匹配，避免 can 命中 candidate）
  { term: 'may', group: 'possibility' },
  { term: 'can', group: 'possibility' },
  { term: 'might', group: 'possibility' },
  { term: 'could', group: 'possibility' },
  { term: 'possibly', group: 'possibility' },
  { term: 'potentially', group: 'possibility' },
  { term: 'roughly', group: 'possibility' },
  { term: 'about', group: 'possibility' },
  { term: 'typically', group: 'possibility' },
  { term: 'only', group: 'scope' },
  { term: 'at least', group: 'scope' },
  { term: 'at most', group: 'scope' },
  { term: 'up to', group: 'scope' },
  { term: 'partly', group: 'scope' },
  { term: 'partially', group: 'scope' },
  { term: 'not yet', group: 'negation' },
  { term: 'cannot', group: 'negation' },
];

export function countTermOccurrences(text: string, term: string): number {
  if (/^[A-Za-z][A-Za-z ]*$/.test(term)) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${escaped}\\b`, 'gi');
    return (text.match(re) ?? []).length;
  }
  let count = 0;
  let idx = 0;
  while ((idx = text.indexOf(term, idx)) !== -1) {
    count++;
    idx += term.length;
  }
  return count;
}
