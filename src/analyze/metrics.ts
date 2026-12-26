/**
 * 语料与统计指标计算（纯函数）。
 * 所有指标都明确分母与口径，避免「段数除以千字」和「小标题密度混算」这类口径陷阱。
 */
import type { ParagraphInfo, SentenceInfo, TokenMatch } from '../types.js';
import { extractContentWords, splitParagraphs, splitSentences, countWordsApprox } from '../text/segment.js';

export interface CorpusStats {
  totalChars: number;
  totalCjk: number;
  totalWordsApprox: number;
  sentenceCount: number;
  paragraphCount: number;
  nonHeadingParagraphCount: number;
  headingCount: number;
  headingsPerParagraph: number; // 分母是段落数，不是千字
  sentencesPerParagraph: number;
  sentenceLengthMean: number;
  sentenceLengthStd: number;
  sentenceLengthCv: number; // 标准差 / 均值
  sentenceLengthP10: number;
  sentenceLengthP90: number;
  shortSentenceRatio: number; // <= 10 字句子占比
  longSentenceRatio: number; // >= 45 字句子占比
  paragraphLengthMean: number; // 非标题段落平均字数
  paragraphLengthCv: number;
  emDashPer1k: number;
  semicolonPer1k: number;
  dunhaoPer1k: number;
  questionCount: number;
  questionPer1k: number;
  lianCiHePer1k: number; // 「和」频次近似
  adjacentSentenceWordOverlap: number; // 相邻句实词重合率均值（CCL 2023 口径近似）
  lexicalDiversity: number; // 实词 type-token ratio（长度敏感，仅作粗略参考）
  synonymRotationCandidates: SynonymRotationCandidate[];
  isomorphicRuns: IsomorphicRun[];
  connectiveChains: ConnectiveChain[];
  boldLabelBullets: number;
}

export interface SynonymRotationCandidate {
  paragraphIndex: number;
  line: number;
  /** 同一段内多次出现的不同称呼簇的粗略候选 */
  frequentTerms: Array<{ term: string; count: number }>;
  excerpt: string;
  question: string;
}

export interface IsomorphicRun {
  paragraphIndex: number;
  line: number;
  sentences: string[];
  signature: string;
  reason: string;
}

export interface ConnectiveChain {
  line: number;
  starters: string[];
  length: number;
  paragraphStarts: boolean;
}

const PARA_CONNECTIVES = [
  '首先', '其次', '再次', '然后', '接着', '最后', '最终',
  '第一', '第二', '第三', '第四', '第五',
  '一方面', '另一方面', '与此同时', '此外', '另外',
  '然而', '因此', '所以', '总之', '综上所述', '总的来说', '总而言之',
];

const SENT_CONNECTIVES = [
  '首先', '其次', '再次', '然后', '接着', '最后',
  '与此同时', '此外', '另外', '然而', '但是', '但', '因此', '所以', '于是',
  '不仅如此', '更重要的是', '值得注意的是', '这意味着',
];

export function computeCorpusStats(text: string, matches: TokenMatch[]): CorpusStats {
  const paragraphs = splitParagraphs(text);
  const sentences = splitSentences(text);
  const nonHeading = paragraphs.filter((p) => !p.isHeading && !p.isQuoteBlock);
  const headings = paragraphs.filter((p) => p.isHeading);

  const bodyLengths = nonHeading.map((p) => p.charCount).filter((n) => n > 0);
  const sentLengths = sentences.map((s) => s.charCount).filter((n) => n > 0);
  const sortedSent = [...sentLengths].sort((a, b) => a - b);

  const totalCjk = countWordsApprox(text);
  const per1k = (n: number) => (totalCjk > 0 ? (n / totalCjk) * 1000 : 0);

  const emDashCount = (text.match(/——/g) ?? []).length;
  const semicolonCount = (text.match(/；/g) ?? []).length;
  const dunhaoCount = (text.match(/、/g) ?? []).length;
  const questionCount = (text.match(/[？?]/g) ?? []).length;
  const heCount = (text.match(/和/g) ?? []).length;

  const contentTokens = extractContentWords(text);
  const uniqueRatio = contentTokens.length > 0 ? new Set(contentTokens).size / contentTokens.length : 1;

  // 相邻句实词重复率：|A∩B| / min(|A|,|B|)（重合词占短句词表比例，CCL 2023 方向近似）
  let overlapSum = 0;
  let overlapPairs = 0;
  for (let i = 1; i < sentences.length; i++) {
    const prev = sentences[i - 1]!;
    const cur = sentences[i]!;
    if (prev.paragraphIndex !== cur.paragraphIndex) continue;
    const a = new Set(extractContentWords(prev.text));
    const b = new Set(extractContentWords(cur.text));
    if (a.size === 0 || b.size === 0) continue;
    let inter = 0;
    for (const w of a) if (b.has(w)) inter++;
    overlapSum += inter / Math.min(a.size, b.size);
    overlapPairs++;
  }
  const adjacentSentenceWordOverlap = overlapPairs > 0 ? overlapSum / overlapPairs : 0;

  const boldLabelBullets = matches.filter((m) => m.ruleId === 'en-b-bold-label-list').length
    + countChineseBoldLabels(text);

  const synonymRotationCandidates = findSynonymRotationCandidates(paragraphs);
  const isomorphicRuns = findIsomorphicRuns(sentences);
  const connectiveChains = findConnectiveChains(sentences, nonHeading);

  return {
    totalChars: text.length,
    totalCjk,
    totalWordsApprox: totalCjk,
    sentenceCount: sentences.length,
    paragraphCount: nonHeading.length,
    nonHeadingParagraphCount: nonHeading.length,
    headingCount: headings.length,
    headingsPerParagraph: nonHeading.length > 0 ? headings.length / nonHeading.length : 0,
    sentencesPerParagraph: nonHeading.length > 0 ? sentences.length / nonHeading.length : 0,
    sentenceLengthMean: mean(sentLengths),
    sentenceLengthStd: std(sentLengths),
    sentenceLengthCv: mean(sentLengths) > 0 ? std(sentLengths) / mean(sentLengths) : 0,
    sentenceLengthP10: quantile(sortedSent, 0.1),
    sentenceLengthP90: quantile(sortedSent, 0.9),
    shortSentenceRatio: sentLengths.length > 0 ? sentLengths.filter((n) => n <= 10).length / sentLengths.length : 0,
    longSentenceRatio: sentLengths.length > 0 ? sentLengths.filter((n) => n >= 45).length / sentLengths.length : 0,
    paragraphLengthMean: mean(bodyLengths),
    paragraphLengthCv: mean(bodyLengths) > 0 ? std(bodyLengths) / mean(bodyLengths) : 0,
    emDashPer1k: per1k(emDashCount),
    semicolonPer1k: per1k(semicolonCount),
    dunhaoPer1k: per1k(dunhaoCount),
    questionCount,
    questionPer1k: per1k(questionCount),
    lianCiHePer1k: per1k(heCount),
    adjacentSentenceWordOverlap,
    lexicalDiversity: uniqueRatio,
    synonymRotationCandidates,
    isomorphicRuns,
    connectiveChains,
    boldLabelBullets,
  };
}

function countChineseBoldLabels(text: string): number {
  return (text.match(/(?:^|\n)\s*(?:[-*]\s+|\d+[.、]\s*)?\*\*[^*\n]{2,20}\*\*[:：]\s*/g) ?? []).length;
}

function findSynonymRotationCandidates(paragraphs: ParagraphInfo[]): SynonymRotationCandidate[] {
  const out: SynonymRotationCandidate[] = [];
  // 同一概念换称呼簇的弱候选：统计段内「主语候选名词」（长度 >= 3 的名词性片段）出现次数，
  // 同时抽取段内出现的 4 字并列抽象组合，给宿主模型做封闭标签复核，不直接扣分。
  for (const p of paragraphs) {
    if (p.isHeading || p.isQuoteBlock || p.charCount < 80) continue;
    const words = extractContentWords(p.text);
    const freq = new Map<string, number>();
    for (const w of words) {
      if (w.length < 2 || w.length > 5) continue;
      freq.set(w, (freq.get(w) ?? 0) + 1);
    }
    const frequent = [...freq.entries()]
      .filter(([, c]) => c >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([term, count]) => ({ term, count }));

    // 简单启发：段内出现了 >= 4 个不同的双/三字抽象后缀词（如「组件/模块/机制/引擎/底座」家族）
    const suffixGroups = [
      ['系统', '平台', '框架', '架构', '底座'],
      ['模块', '组件', '部件', '单元'],
      ['机制', '策略', '方法', '方式', '方案', '手段'],
      ['问题', '痛点', '挑战', '瓶颈', '难题', '困境'],
      ['目标', '目的', '意图', '初衷'],
      ['优化', '改进', '提升', '升级', '迭代'],
      ['关键', '核心', '重点', '要害'],
    ];
    let matchedFamilies = 0;
    for (const fam of suffixGroups) {
      const present = fam.filter((f) => p.text.includes(f));
      if (present.length >= 2) matchedFamilies++;
    }

    if (matchedFamilies >= 2 && out.length < 12) {
      out.push({
        paragraphIndex: p.index,
        line: p.line,
        frequentTerms: frequent,
        excerpt: p.text.slice(0, 120),
        question: `第 ${p.line} 行段落：作者是在用近义词刻意替换同一个概念（如把同一模块先后叫「组件/模块/引擎/底座」，或同一对象换不同大词），还是确实在讨论不同的概念？`,
      });
    }
  }
  return out;
}

/**
 * 同构句骨架签名：
 * 把实词替换为「词」、保留虚词骨架/标点位置/分句长度档位，比较相邻句的结构模板。
 * 不依赖外部 NLP 库，避免「长度接近就叫同构」的误报。
 */
function sentenceSignature(s: string): string {
  const cleaned = s.replace(/[\s*#`>]/g, '');
  if (cleaned.length < 10) return '';
  // 提取分句数（逗号/顿号切分）与每段长度桶 + 首尾虚词
  const clauses = cleaned.split(/[，,；;：:]/).filter(Boolean);
  if (clauses.length < 2) return '';
  const shape = clauses
    .map((c) => {
      const head = c.match(/^(?:当|如果|因为|虽然|不仅|通过|对于|随着|在|把|将|从|让)/)?.[0] ?? '';
      const tail = c.match(/(?:的|了|性|化|感|力|度|中|上|下|者)$/)?.[0] ?? '';
      const bucket = c.length <= 8 ? 's' : c.length <= 16 ? 'm' : 'l';
      return `${head}${bucket}${tail}`;
    })
    .join('|');
  return `${clauses.length}段:${shape}`;
}

function findIsomorphicRuns(sentences: SentenceInfo[]): IsomorphicRun[] {
  const runs: IsomorphicRun[] = [];
  const body = sentences.filter((s) => !/^\d+[.、]/.test(s.text));
  for (let i = 0; i < body.length - 1; i++) {
    const a = body[i]!;
    const b = body[i + 1]!;
    if (a.paragraphIndex !== b.paragraphIndex) continue;
    const sigA = sentenceSignature(a.text);
    const sigB = sentenceSignature(b.text);
    if (!sigA || sigA !== sigB) continue;

    let j = i + 2;
    const group = [a, b];
    while (j < body.length && body[j]!.paragraphIndex === a.paragraphIndex && sentenceSignature(body[j]!.text) === sigA) {
      group.push(body[j]!);
      j++;
    }
    if (group.length >= 2) {
      // 每个段内同构组最多记一次，避免 3 句重叠报两次
      const already = runs.some((r) => r.sentences.some((s) => group[0]!.text === s));
      if (!already) {
        runs.push({
          paragraphIndex: a.paragraphIndex,
          line: a.line,
          sentences: group.map((g) => g.text),
          signature: sigA,
          reason:
            group.length >= 3
              ? `${group.length} 句连续使用同一分句长度与虚词骨架（三连以上同构）`
              : '相邻两句分句长度档位与虚词骨架一致（需确认是否自然递进）',
        });
      }
    }
    i = j - 1;
  }
  return runs;
}

function findConnectiveChains(sentences: SentenceInfo[], nonHeading: ParagraphInfo[]): ConnectiveChain[] {
  const out: ConnectiveChain[] = [];
  // 1. 相邻句连续以连接词开头
  let run: SentenceInfo[] = [];
  const flushSentRun = () => {
    if (run.length >= 3) {
      out.push({
        line: run[0]!.line,
        starters: run.map((s) => s.text.match(/^[一-鿿]{2,5}/)?.[0] ?? ''),
        length: run.length,
        paragraphStarts: false,
      });
    }
    run = [];
  };

  for (const s of sentences) {
    const isConn = SENT_CONNECTIVES.some((c) => s.text.startsWith(c + '，') || s.text.startsWith(c + ','));
    if (isConn && (run.length === 0 || run[run.length - 1]!.index === s.index - 1)) {
      run.push(s);
    } else {
      flushSentRun();
      if (isConn) run.push(s);
    }
  }
  flushSentRun();

  // 2. 连续段首连接词链（文章层面：AI 短文「首先/其次/再次/最后」或「一方面/另一方面」串联，参考人类中位 2 vs AI 7）
  let pRun: ParagraphInfo[] = [];
  const flushParaRun = () => {
    if (pRun.length >= 3) {
      out.push({
        line: pRun[0]!.line,
        starters: pRun.map((p) => {
          for (const c of PARA_CONNECTIVES) if (p.text.startsWith(c)) return c;
          return '';
        }).filter(Boolean),
        length: pRun.length,
        paragraphStarts: true,
      });
    }
    pRun = [];
  };
  const nonQuoteParas = nonHeading.filter((p) => !p.isListItem);
  for (const p of nonQuoteParas) {
    const hit = PARA_CONNECTIVES.some((c) => p.text.startsWith(c));
    const adjacent = pRun.length === 0 || p.index - pRun[pRun.length - 1]!.index <= 2;
    if (hit && adjacent) pRun.push(p);
    else {
      flushParaRun();
      if (hit) pRun.push(p);
    }
  }
  flushParaRun();
  void nonHeading;
  return out;
}

export function mean(xs: number[]): number {
  if (xs.length === 0) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function std(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  const v = xs.reduce((acc, x) => acc + (x - m) ** 2, 0) / xs.length;
  return Math.sqrt(v);
}

export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! * (hi - pos) + sorted[hi]! * (pos - lo);
}
