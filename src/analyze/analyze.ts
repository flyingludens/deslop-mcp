/**
 * 功能 2 核心：AI 写作特征分析与评估（纯计算 + 报告数据组装，无 IO）。
 *
 * 关键纪律（来自 lieflat DETECT / sepia rubric / shuorenhua criteria）：
 *  1. 分数命名「AI 写作特征指数」，明确定位为编辑体检的特征密度分，不是 AI 概率，不预测外部检测器结果。
 *  2. 脚本命中（可定位的符号/句式）与语义候选（需模型或人判断）分开两层。
 *  3. 语义复核按维度分组、封闭标签、引原文、拿不准选 borderline（保留）。
 *  4. X 级（已否决流行规则）只进防误改区，不给正向扣分。
 */
import {
  CATEGORY_LABELS,
  GENRE_LABELS,
  type Category,
  type Genre,
  type RuleTier,
  type TokenMatch,
} from '../types.js';
import { getRuleById, runScan } from '../rules/matcher.js';
import { EVIDENCE_LABELS } from '../rules/types.js';
import { X_WHITELIST_TERMS } from '../rules/x-rules.js';
import { computeCorpusStats, type CorpusStats } from './metrics.js';
import { checkFidelity, type FidelityReport } from '../rewrite/guard.js';
import { buildMarkdownReport } from './report.js';

export type ScoreLevel = 'low' | 'moderate' | 'high' | 'very_high';

export interface CategoryBreakdown {
  category: Category;
  label: string;
  count: number;
  weightedScore: number;
  lines: number[];
  examples: Array<{
    line: number;
    excerpt: string;
    matched: string;
    suggestion: string;
    reason: string;
    evidenceLabel: string;
  }>;
}

export interface TierSummary {
  tier: RuleTier;
  label: string;
  hitCount: number;
  action: string;
}

export interface SemanticCheckGroup {
  groupId: string;
  title: string;
  instruction: string;
  labels: Array<'confirmed' | 'false_positive' | 'borderline'>;
  items: Array<{
    id: string;
    line: number;
    evidence: string;
    ruleId?: string;
    candidateKind: string;
  }>;
}

export interface MetricReferenceRow {
  name: string;
  value: string;
  reference: string;
  interpretation: string;
}

export interface CompareSummary {
  scoreBefore: number;
  scoreAfter: number;
  scoreDelta: number;
  hitsBefore: Record<'A' | 'B' | 'F', number>;
  hitsAfter: Record<'A' | 'B' | 'F', number>;
  fidelity: FidelityReport;
  verdict: string;
}

export interface AnalyzeResult {
  aiToneScore: number;
  scoreLabel: string;
  level: ScoreLevel;
  levelLabel: string;
  genre: Genre;
  genreLabel: string;
  charCount: number;
  disclaimer: string;
  summary: string;
  tierBreakdown: TierSummary[];
  categoryBreakdown: CategoryBreakdown[];
  metrics: CorpusStats;
  metricReferenceRows: MetricReferenceRow[];
  cDistributionNotes: string[];
  modelFingerprints: {
    emDashPer1k: number;
    emDashFlagged: boolean;
    semicolonPer1k: number;
    semicolonFlagged: boolean;
    note: string;
  };
  topPriorities: Array<{
    priority: number;
    kind: 'local-fix' | 'rewrite' | 'structure' | 'verify-source' | 'semantic-check';
    title: string;
    detail: string;
    exampleLines: number[];
  }>;
  xProtection: Array<{
    id: string;
    label: string;
    count: number;
    reason: string;
    reference?: string;
    examples: string[];
  }>;
  whitelistTermsPresent: Array<{ term: string; note: string }>;
  semanticChecklist: SemanticCheckGroup[];
  protectionChecks: string[];
  compare?: CompareSummary;
  reportMarkdown: string;
}

export interface AnalyzeOptions {
  text: string;
  genre?: Genre;
  format?: 'markdown' | 'json';
  includeSemanticChecklist?: boolean;
  compareText?: string;
  protectedTerms?: string[];
}

const TIER_LABELS: Record<RuleTier, string> = {
  A: 'A 级：机械可安全清理',
  B: 'B 级：建议改写（需句意判断）',
  C: 'C 级：篇章/节奏分布特征（只报告不逐处强改）',
  F: 'F 级：模型指纹（看密度与模型方向）',
  H: 'H 级：人审提示',
  X: 'X 级：已否决流行规则（防误改保护，不计分）',
};

export function analyzeText(options: AnalyzeOptions): AnalyzeResult {
  const text = options.text;
  const genre = options.genre ?? 'general';
  const protectedTerms = options.protectedTerms ?? [];

  const scan = runScan({
    text,
    genre,
    protectedTerms,
    includeX: true,
  });
  const matches = scan.matches;
  const stats = computeCorpusStats(text, matches);

  const charCount = text.length;
  const nonXMatches = matches.filter((m) => m.tier !== 'X');

  // 分数计算：密度 + 覆盖广度 + 高置信度加权
  const cjkOrWords = stats.totalCjk || (text.match(/[A-Za-z]+/g) ?? []).length || 1;
  const perKUnit = Math.max(cjkOrWords / 1000, 0.2); // 短文至少按 200 字平滑，避免一句话打满分

  // 规则原始权重（区分 A 和 B；F 在规则循环里单独算，不走普通密度）
  let rawRuleDensity = 0;
  const uniqueRules = new Set<string>();
  for (const m of nonXMatches) {
    if (m.tier === 'A') {
      rawRuleDensity += m.weight * 1.0;
      uniqueRules.add(m.ruleId);
    } else if (m.tier === 'B' || m.tier === 'H') {
      rawRuleDensity += m.weight * 1.15;
      uniqueRules.add(m.ruleId);
    }
  }
  const ruleDensityScore = Math.min(48, (rawRuleDensity / perKUnit) * 3.2);

  // 覆盖广度：规则种类越多样，越像模板生成（命中 1 种和命中 8 种差别很大）
  const breadthScore = Math.min(14, Math.max(0, uniqueRules.size - 1) * 2.0);

  // 结构指标 C 分（只在明显超出口径时给，单项上限小，不强凑）
  const { cScore, cNotes, metricRows } = computeCScoresAndRows(stats, genre, charCount);

  // 指纹 F 分：破折号 >2/千字 才计，分号 >3/千字 才计
  const emDashExcess = Math.max(0, stats.emDashPer1k - 2);
  const semicolonExcess = Math.max(0, stats.semicolonPer1k - 3);
  const fingerprintScore = Math.min(10, emDashExcess * 2.5) + Math.min(4, semicolonExcess * 1.2);
  if (emDashExcess > 0 || semicolonExcess > 0) {
    cNotes.push(
      `指纹密度：破折号 ${stats.emDashPer1k.toFixed(2)}/千字（参考人类 0.83，>2 才提示）、分号 ${stats.semicolonPer1k.toFixed(2)}/千字。仅说明惯用标点倾向。`,
    );
  }

  // 词表与句级特征的「人味保护项」：问句多（人类是 AI 17 倍）略微对冲总分，不扣成负数
  const questionBuffer = stats.questionCount >= 2 ? 3 : 0;

  const rawScore = ruleDensityScore + breadthScore + cScore + fingerprintScore - questionBuffer;
  // 短文置信度缩放：少于 120 字的文本，单个词命中影响大，分数向中低区间压缩并提示样本短
  const shortScale = cjkOrWords < 120 ? 0.72 : 1.0;
  const aiToneScore = Math.max(0, Math.min(100, Math.round(rawScore * shortScale)));
  const level: ScoreLevel =
    aiToneScore >= 72 ? 'very_high' : aiToneScore >= 45 ? 'high' : aiToneScore >= 20 ? 'moderate' : 'low';

  const levelLabel: Record<ScoreLevel, string> = {
    low: '低（局部自然，未见明显模板化特征）',
    moderate: '中（有若干模板痕迹，局部清理即可）',
    high: '高（套话/句式模板密集，建议按优先级改写）',
    very_high: '极高（多项模板特征叠加，建议做结构与句式重组）',
  };

  // 分类汇总
  const catMap = new Map<Category, TokenMatch[]>();
  for (const m of nonXMatches) {
    const arr = catMap.get(m.category) ?? [];
    arr.push(m);
    catMap.set(m.category, arr);
  }
  const categoryBreakdown: CategoryBreakdown[] = [...catMap.entries()]
    .map(([category, list]) => {
      const weightSum = list.reduce((acc, m) => acc + m.weight * (m.tier === 'A' ? 1 : m.tier === 'F' ? 0.2 : 1.15), 0);
      const ruleMeta = getRuleById(list[0]!.ruleId);
      return {
        category,
        label: CATEGORY_LABELS[category],
        count: list.length,
        weightedScore: Math.round(weightSum * 10) / 10,
        lines: [...new Set(list.map((m) => m.span.line))].sort((a, b) => a - b),
        examples: list.slice(0, 4).map((m) => {
          const rule = getRuleById(m.ruleId);
          return {
            line: m.span.line,
            excerpt: extractContext(text, m.span.start, m.span.end, 45),
            matched: m.matched,
            suggestion: m.suggestion,
            reason: m.reason,
            evidenceLabel: rule ? EVIDENCE_LABELS[rule.evidence] : ruleMeta ? EVIDENCE_LABELS[ruleMeta.evidence] : '',
          };
        }),
      };
    })
    .sort((a, b) => b.weightedScore - a.weightedScore);

  const countTier = (t: RuleTier) => nonXMatches.filter((m) => m.tier === t).length;
  const tierBreakdown: TierSummary[] = (['A', 'B', 'C', 'F', 'H'] as RuleTier[]).map((t) => ({
    tier: t,
    label: TIER_LABELS[t],
    hitCount: t === 'C' ? cNotes.length : countTier(t),
    action:
      t === 'A'
        ? '可用 humanize_text(engine="local") 零语义风险清理'
        : t === 'B'
          ? '需要句意判断；用 humanize_text(engine="llm"/"guided") 或按建议改写'
          : t === 'C'
            ? '整篇节奏/分段问题，不要逐句硬拆；仅在用户接受结构改写时处理'
            : t === 'F'
              ? '看密度不看单处；确认超限再调整标点'
              : '交给人或模型逐条确认，拿不准保留原文',
  }));

  const xMap = new Map<string, TokenMatch[]>();
  for (const x of scan.xHits) {
    const arr = xMap.get(x.ruleId) ?? [];
    arr.push(x);
    xMap.set(x.ruleId, arr);
  }
  const xProtection = [...xMap.entries()].map(([id, list]) => {
    const rule = getRuleById(id)!;
    return {
      id,
      label: rule.label,
      count: list.length,
      reason: rule.reason,
      reference: rule.reference,
      examples: list.slice(0, 2).map((m) => m.matched),
    };
  });

  const whitelistTermsPresent = X_WHITELIST_TERMS.filter((w) => text.includes(w.term));

  const topPriorities = buildPriorities(matches, cNotes, stats, genre, protectedTerms);

  const semanticChecklist =
    options.includeSemanticChecklist === false
      ? []
      : buildSemanticChecklist(text, nonXMatches, stats, genre);

  const protectionChecks = buildProtectionChecks(text, protectedTerms);

  let compare: CompareSummary | undefined;
  if (options.compareText !== undefined) {
    const afterAnalysisMatches = runScan({
      text: options.compareText,
      genre,
      protectedTerms,
      includeX: false,
    }).matches;
    const afterC = computeCorpusStats(options.compareText, afterAnalysisMatches);
    // 改后稿用同一套打分函数跑一遍
    const afterScore = quickRescore(options.compareText, afterAnalysisMatches, afterC, genre);
    const cCountAfter = afterAnalysisMatches.filter((m) => m.tier === 'A' || m.tier === 'B' || m.tier === 'F').length;
    void cCountAfter;
    const beforeABF = {
      A: countTier('A'),
      B: countTier('B'),
      F: countTier('F'),
    };
    const afterABF = {
      A: afterAnalysisMatches.filter((m) => m.tier === 'A').length,
      B: afterAnalysisMatches.filter((m) => m.tier === 'B').length,
      F: afterAnalysisMatches.filter((m) => m.tier === 'F').length,
    };
    const fidelity = checkFidelity(text, options.compareText, { protectedTerms });
    const scoreDelta = afterScore - aiToneScore;

    let verdict: string;
    if (!fidelity.pass) {
      verdict = `改后特征分从 ${aiToneScore} 变为 ${afterScore}，但保真守卫发现 ${fidelity.issues.filter((i) => i.severity === 'error').length} 处硬问题（如数字/代码变化），请先修复保真错误再交付。`;
    } else if (scoreDelta < -8) {
      verdict = `改后特征分从 ${aiToneScore} 降到 ${afterScore}，脚本可定位的模板痕迹减少，且硬项保真通过${fidelity.reviewRecommended ? '（仍有软提醒需确认语义）' : ''}。`;
    } else if (scoreDelta <= 5) {
      verdict = `改后特征分变化不大（${aiToneScore} → ${afterScore}）。如果改动主要在句意、信息顺序或段落重组层面，本工具的表面特征分反映不出来，建议结合语义复核清单判断阅读收益。`;
    } else {
      verdict = `改后特征分反而上升（${aiToneScore} → ${afterScore}），可能引入了新的套话、破折号或提示语冒号，请检查新增句子。`;
    }

    compare = {
      scoreBefore: aiToneScore,
      scoreAfter: afterScore,
      scoreDelta,
      hitsBefore: beforeABF,
      hitsAfter: afterABF,
      fidelity,
      verdict,
    };
  }

  const summary = buildSummary(aiToneScore, levelLabel[level], categoryBreakdown, stats, cjkOrWords, charCount);

  const partial: Omit<AnalyzeResult, 'reportMarkdown'> = {
    aiToneScore,
    scoreLabel: 'AI 写作特征指数（编辑特征密度分，非 AI 概率）',
    level,
    levelLabel: levelLabel[level],
    genre,
    genreLabel: GENRE_LABELS[genre],
    charCount,
    disclaimer:
      '本报告分析的是文本中可定位的「AI 写作特征密度」与编辑问题，不鉴定作者身份，也不预测朱雀、GPTZero、Originality 等外部检测器的判定结果。学术与跨文化研究证明此类检测器本身存在较高误判率。',
    summary,
    tierBreakdown,
    categoryBreakdown,
    metrics: stats,
    metricReferenceRows: metricRows,
    cDistributionNotes: cNotes,
    modelFingerprints: {
      emDashPer1k: round2(stats.emDashPer1k),
      emDashFlagged: stats.emDashPer1k > 2,
      semicolonPer1k: round2(stats.semicolonPer1k),
      semicolonFlagged: stats.semicolonPer1k > 3,
      note: '破折号/分号是模型指纹而非通用错误：GPT 系少用破折号、Claude/DeepSeek 爱用；单个破折号不扣分，只有密度 >2/千字 才提示。',
    },
    topPriorities,
    xProtection,
    whitelistTermsPresent,
    semanticChecklist,
    protectionChecks,
    compare,
  };

  const reportMarkdown = buildMarkdownReport(partial);
  return { ...partial, reportMarkdown };
}

function quickRescore(
  text: string,
  matches: TokenMatch[],
  stats: CorpusStats,
  genre: Genre,
): number {
  const cjkOrWords = stats.totalCjk || (text.match(/[A-Za-z]+/g) ?? []).length || 1;
  const perKUnit = Math.max(cjkOrWords / 1000, 0.2);
  let rawRuleDensity = 0;
  const uniqueRules = new Set<string>();
  for (const m of matches) {
    if (m.tier === 'A') {
      rawRuleDensity += m.weight;
      uniqueRules.add(m.ruleId);
    } else if (m.tier === 'B' || m.tier === 'H') {
      rawRuleDensity += m.weight * 1.15;
      uniqueRules.add(m.ruleId);
    }
  }
  const ruleDensityScore = Math.min(48, (rawRuleDensity / perKUnit) * 3.2);
  const breadthScore = Math.min(14, Math.max(0, uniqueRules.size - 1) * 2.0);
  const { cScore } = computeCScoresAndRows(stats, genre, text.length);
  const fingerprintScore =
    Math.min(10, Math.max(0, stats.emDashPer1k - 2) * 2.5) +
    Math.min(4, Math.max(0, stats.semicolonPer1k - 3) * 1.2);
  const qBuf = stats.questionCount >= 2 ? 3 : 0;
  return Math.max(0, Math.min(100, Math.round((ruleDensityScore + breadthScore + cScore + fingerprintScore - qBuf) * (cjkOrWords < 120 ? 0.72 : 1))));
}

function computeCScoresAndRows(
  stats: CorpusStats,
  genre: Genre,
  textLength: number,
): { cScore: number; cNotes: string[]; metricRows: MetricReferenceRow[] } {
  let cScore = 0;
  const cNotes: string[] = [];
  const isFiction = genre === 'fiction';
  const isOfficial = genre === 'official';
  const isSocial = genre === 'social';

  // 1. 句长 CV（CCL 2023：词级 SD 人类 9.248 vs AI 6.729；字级 SD 人类 15.15 vs AI 12.84。CV 口径 lieflat 待标定，故轻权）
  const cv = stats.sentenceLengthCv;
  if (stats.sentenceCount >= 8 && cv < 0.34 && stats.sentenceLengthMean > 12) {
    cScore += 4;
    cNotes.push(`句长变异系数 CV=${cv.toFixed(2)}，句长高度整齐（平均 ${stats.sentenceLengthMean.toFixed(1)} 字，标准差 ${stats.sentenceLengthStd.toFixed(1)}）。CCL 2023（GPT-3.5 问答）人类字级句长 SD 15.15 vs AI 12.84；CV 在人类语料中的绝对阈值仍在标定中，仅作弱参考。`);
  }

  // 2. 短句切分碎裂（lieflat 指出 AI 爱用短碎句 + 分段碎；CCL 2023 段均长人类 123.9 vs AI 92.7）
  if (stats.paragraphCount >= 4 && stats.sentencesPerParagraph >= 2 && stats.paragraphLengthMean < 65 && !isOfficial && !isSocial) {
    cScore += 5;
    cNotes.push(`分段较碎：${stats.paragraphCount} 个正文段、平均段长 ${stats.paragraphLengthMean.toFixed(0)} 字、平均 ${stats.sentencesPerParagraph.toFixed(1)} 句/段。CCL 2023 中 AI 段均长 92.7 字、段落数 3.68，人类段均长 123.9 字、段落数 1.44（问答体裁参考）。`);
  }

  // 3. 小标题密度：分母用正文段数
  if (stats.headingCount >= 3 && stats.headingsPerParagraph > 0.45 && stats.paragraphCount >= 4) {
    cScore += 4;
    cNotes.push(`小标题切分偏密：${stats.headingCount} 个小标题对应 ${stats.paragraphCount} 个正文段（小标题/正文段 = ${stats.headingsPerParagraph.toFixed(2)}）。AI 爱把短文拆成多节，但不等于「一、二、三」编号本身有问题。`);
  }

  // 4. 同构句组（重点：三连及以上，lieflat 配对 29.4% vs 10.7%）
  const tripleRuns = stats.isomorphicRuns.filter((r) => r.sentences.length >= 3);
  const doubleRuns = stats.isomorphicRuns.filter((r) => r.sentences.length === 2);
  if (tripleRuns.length >= 2) {
    cScore += 10;
    cNotes.push(`检测到 ${tripleRuns.length} 组三连及以上「同构句」（相邻句分句数、长度档与虚词骨架一致，如连续「通过…，实现…」）。参考：AI 29.4% vs 人类 10.7%（lieflat 配对语料）。`);
  } else if (tripleRuns.length === 1) {
    cScore += 5;
    cNotes.push(`检测到 1 组三连同构句（第 ${tripleRuns[0]!.line} 行附近）。若是在列举同一类具体参数或客观对比可保留，否则建议打散其中一句的结构。`);
  } else if (doubleRuns.length >= 3) {
    cScore += 3;
    cNotes.push(`检测到 ${doubleRuns.length} 组相邻两句同构（第 ${doubleRuns.slice(0, 3).map((r) => r.line).join('、')} 行）。单处正常，密集出现才显模具感。`);
  }

  // 5. 段首连接词链（lieflat：AI 短文中位 7 vs 人类 2；≥6 连环 93% 为 AI）
  const paraChains = stats.connectiveChains.filter((c) => c.paragraphStarts && c.length >= 3);
  const sentChains = stats.connectiveChains.filter((c) => !c.paragraphStarts && c.length >= 3);
  if (paraChains.length > 0) {
    const longest = Math.max(...paraChains.map((c) => c.length));
    cScore += longest >= 5 ? 8 : 5;
    cNotes.push(`出现连续段首连接词链（最长 ${longest} 段连续以「首先/其次/此外/然而」等开头，第 ${paraChains[0]!.line} 行起）。研究显示连环衔接词在 AI 短文中远多于人类（人类中位 2，AI 中位 7）。`);
  }
  if (sentChains.length > 0) {
    cScore += Math.min(6, sentChains.length * 2);
    cNotes.push(`句内/句间连续 ${sentChains.map((c) => `${c.length} 句连发连接词（第 ${c.line} 行）`).join('；')}。逻辑关系已经清楚时，连接词可以留白。`);
  }

  // 6. 相邻句实词重复（CCL 2023：AI 0.831 vs 人类 0.481；lieflat 语义层对此有过不同观察，作弱参考）
  if (stats.adjacentSentenceWordOverlap > 0.72 && stats.paragraphCount >= 2 && !isFiction) {
    cScore += 3;
    cNotes.push(`相邻句实词重合度均值 ${stats.adjacentSentenceWordOverlap.toFixed(2)} 偏高（CCL 2023 词频口径：人类 0.481 vs AI 0.831）。部分原因是模型用重复指代维持连贯，与「同义词轮换」是两条不同路线，供参考。`);
  }

  const metricRows: MetricReferenceRow[] = [
    {
      name: '平均句长（字数）',
      value: `${stats.sentenceLengthMean.toFixed(1)} 字`,
      reference: '中文非虚构常见 25–40 字；不单独判 AI',
      interpretation:
        stats.sentenceLengthMean > 50
          ? '长句较多，检查是否有超长前置定语（修饰语堆在主语前）'
          : stats.sentenceLengthMean < 14
            ? '短句偏多，若短句之间逻辑跳跃，像要点拼接；若自然对话则正常'
            : '处于常见区间',
    },
    {
      name: '句长标准差 / CV',
      value: `SD=${stats.sentenceLengthStd.toFixed(1)} 字，CV=${cv.toFixed(2)}`,
      reference: 'CCL 2023 字级 SD：人类 15.15 / AI 12.84（GPT-3.5 问答）',
      interpretation: cv < 0.34 && stats.sentenceCount >= 8 ? '句长起伏偏小，读起来节奏平齐' : '句长有一定起伏（注意：不要为了拉大 CV 硬造「3 字短句+40 字长句」机械交替）',
    },
    {
      name: '小标题密度（小标题/正文段）',
      value: `${stats.headingCount} / ${stats.paragraphCount} = ${stats.headingsPerParagraph.toFixed(2)}`,
      reference: '无通用阈值；AI 偏「多分节」',
      interpretation: stats.headingsPerParagraph > 0.45 && stats.headingCount >= 3 ? '分节较密，叙事或论述容易碎成卡片' : '分节密度未显异常',
    },
    {
      name: '段均字数（非标题段）',
      value: `${stats.paragraphLengthMean.toFixed(0)} 字`,
      reference: 'CCL 2023：人类 123.9 / AI 92.7（问答体，勿外推社媒）',
      interpretation: stats.paragraphLengthMean < 60 && !isSocial ? '段落偏短偏碎' : '段落长度在常见范围',
    },
    {
      name: '「和」字频次（并列连词参考）',
      value: `${stats.lianCiHePer1k.toFixed(2)} / 千字`,
      reference: 'CCL 2023：「和」AI 11.76 vs 人类 4.13（对应频次约 11.8 vs 4.1/千字量级）',
      interpretation: stats.lianCiHePer1k > 10 ? '「和」字并列连接偏多，可检查是否把动作硬接成名词并列' : '未见明显堆砌',
    },
    {
      name: '顿号频次',
      value: `${stats.dunhaoPer1k.toFixed(2)} / 千字`,
      reference: 'lieflat：顿号密集并列 AI 约为人类 1.45×',
      interpretation: stats.dunhaoPer1k > 12 ? '顿号使用频繁，检查抽象词三连以上枚举' : '顿号密度正常',
    },
    {
      name: '问句数量（防误改对照）',
      value: `${stats.questionCount} 个（${stats.questionPer1k.toFixed(1)}/千字）`,
      reference: '人类问句频率约为 AI 的 17 倍',
      interpretation: '有问句通常是人类论述特征，不做扣分项',
    },
    {
      name: '实词多样性（type-token 比）',
      value: `${stats.lexicalDiversity.toFixed(2)}`,
      reference: '长度敏感指标，只作同长度文本粗比',
      interpretation: stats.lexicalDiversity < 0.45 && stats.totalCjk > 600 ? '词汇重复较高，可读一下是否有空转复述' : '词汇重复度无明显异常',
    },
  ];

  // 正文少于 400 字时分布指标不可靠，减半 C 分并写明
  const adjustedC = textLength < 400 ? cScore * 0.5 : cScore;
  if (textLength < 400 && cScore > 0) {
    cNotes.push('全文较短（<400 字），句长/分段等分布统计波动大，C 级结构分已自动减半，不建议据此调结构。');
  }

  return { cScore: adjustedC, cNotes, metricRows };
}

function buildPriorities(
  matches: TokenMatch[],
  cNotes: string[],
  stats: CorpusStats,
  genre: Genre,
  protectedTerms: string[],
): AnalyzeResult['topPriorities'] {
  const out: AnalyzeResult['topPriorities'] = [];
  const byRule = (id: string) => matches.filter((m) => m.ruleId === id);

  const aMatches = matches.filter((m) => m.tier === 'A');
  if (aMatches.length > 0) {
    out.push({
      priority: 1,
      kind: 'local-fix',
      title: `先清 ${aMatches.length} 处零风险表层痕迹（A 级）`,
      detail: '提示语前缀、起手式、客服客套、空泛口号收尾和轻动词壳。这些删了不动事实，用 humanize_text(engine="local") 即可立即完成。',
      exampleLines: [...new Set(aMatches.slice(0, 6).map((m) => m.span.line))],
    });
  }

  // 模糊归因优先提醒（因为涉及来源与事实强度）
  const attr = byRule('zh-b-vague-attribution').concat(byRule('en-b-vague-attribution'));
  if (attr.length > 0) {
    out.push({
      priority: out.length + 1,
      kind: 'verify-source',
      title: `核实 ${attr.length} 处模糊归因（不要直接删成裸断言）`,
      detail: '「研究表明/专家认为」类表述要么补具体出处，要么保留归属与不确定性；删归属直接说结论属于改变事实强度。',
      exampleLines: [...new Set(attr.map((m) => m.span.line))],
    });
  }

  // 翻案腔与假对比
  const contrast = matches.filter((m) => m.category === 'fake-contrast');
  if (contrast.length > 0) {
    out.push({
      priority: out.length + 1,
      kind: 'semantic-check',
      title: `复核 ${contrast.length} 处「不是…而是…」对比句`,
      detail: '排除真实读者误解的对比保留；替空气立靶子再翻案的对比删掉前半句壳。',
      exampleLines: [...new Set(contrast.slice(0, 5).map((m) => m.span.line))],
    });
  }

  const bOther = matches.filter((m) => m.tier === 'B' && m.category !== 'fake-contrast' && m.category !== 'vague-attribution');
  if (bOther.length > 0) {
    out.push({
      priority: out.length + 1,
      kind: 'rewrite',
      title: `改写 ${bOther.length} 处句式/套话问题（B 级）`,
      detail: `集中在：${[...new Set(bOther.map((m) => m.category))]
        .slice(0, 5)
        .map((c) => CATEGORY_LABELS[c])
        .join('、')}。用 humanize_text(engine="llm") 或把 guided 工作单交给宿主模型改。`,
      exampleLines: [...new Set(bOther.slice(0, 8).map((m) => m.span.line))],
    });
  }

  if (cNotes.length > 0 || stats.isomorphicRuns.some((r) => r.sentences.length >= 3)) {
    out.push({
      priority: out.length + 1,
      kind: 'structure',
      title: '最后决定要不要动篇章节奏与骨架（C 级，可选）',
      detail: '分布特征不能靠逐句替换修好，也不建议为了「参差」机械拆句。需要结构级去味时设 intensity="deep" 或 scope="structural"。',
      exampleLines: stats.isomorphicRuns.slice(0, 4).map((r) => r.line),
    });
  }

  if (protectedTerms.length > 0) {
    out.push({
      priority: 0,
      kind: 'local-fix',
      title: `保护词已锁定（${protectedTerms.length} 个）`,
      detail: `以下词不会被 local 引擎改动：${protectedTerms.map((t) => `「${t}」`).join('、')}`,
      exampleLines: [],
    });
  }

  return out.sort((a, b) => a.priority - b.priority).map((p, i) => ({ ...p, priority: i + 1 }));
}

function buildSemanticChecklist(
  text: string,
  matches: TokenMatch[],
  stats: CorpusStats,
  _genre: Genre,
): SemanticCheckGroup[] {
  const groups: SemanticCheckGroup[] = [];

  // 组 1：翻案腔（每组最多 8 条，避免一次塞太多降低判断质量）
  const contrast = matches.filter((m) => m.category === 'fake-contrast');
  if (contrast.length > 0) {
    groups.push({
      groupId: 'sg-fake-contrast',
      title: '第 1 组：翻案对比句（只判这一类，别顺手判其他维度）',
      instruction:
        '逐条判断否定部分是否指向「读者真实可能持有的误解或具体事实原因」。判 confirmed = 无人主张的陪衬/修辞翻案（建议删壳直说 B）；false_positive = 确实在排除真实技术原因、条件或误解（保留）；borderline = 拿不准（默认保留原文）。每条只选一个标签。',
      labels: ['confirmed', 'false_positive', 'borderline'],
      items: contrast.slice(0, 8).map((m, i) => ({
        id: `sg1-${i + 1}`,
        line: m.span.line,
        evidence: extractContext(text, m.span.start, m.span.end, 40),
        ruleId: m.ruleId,
        candidateKind: m.matched,
      })),
    });
  }

  // 组 2：提示语冒号与顿号并列（版式与客观枚举豁免）
  const colonOrDun = matches.filter(
    (m) => m.ruleId === 'zh-b-prompt-colon' || m.ruleId === 'zh-b-dunhao-chain',
  );
  if (colonOrDun.length > 0) {
    groups.push({
      groupId: 'sg-colon-dun',
      title: '第 2 组：冒号提示壳与顿号并列',
      instruction:
        '对提示语冒号：confirm 它是「核心在于：/一句话总结：」式讲课预告；false_positive 是字段名定义、图表说明或真实标签。对顿号并列：confirm 是抽象词凑数堆砌；false_positive 是具体物件、步骤、参数的客观枚举。拿不准一律 borderline。',
      labels: ['confirmed', 'false_positive', 'borderline'],
      items: colonOrDun.slice(0, 10).map((m, i) => ({
        id: `sg2-${i + 1}`,
        line: m.span.line,
        evidence: extractContext(text, m.span.start, m.span.end, 35),
        ruleId: m.ruleId,
        candidateKind: m.ruleId === 'zh-b-prompt-colon' ? '提示语冒号' : '顿号并列',
      })),
    });
  }

  // 组 3：同义重命名候选
  if (stats.synonymRotationCandidates.length > 0) {
    groups.push({
      groupId: 'sg-synonym-rotation',
      title: '第 3 组：同义重命名候选（指称漂移）',
      instruction:
        '只判「同一个概念在同一段里是不是被刻意换了好几个称呼」。confirmed = 确实换词指同一物（建议统一回原称呼）；false_positive = 那些词本来就指不同环节或不同对象；borderline = 无法确定。',
      labels: ['confirmed', 'false_positive', 'borderline'],
      items: stats.synonymRotationCandidates.slice(0, 6).map((c, i) => ({
        id: `sg3-${i + 1}`,
        line: c.line,
        evidence: c.excerpt,
        candidateKind: c.question,
      })),
    });
  }

  // 组 4：人审专属（比喻贴切度与排比凑数，机器间共识低）
  const bun = matches.filter((m) => m.ruleId === 'zh-b-dunhao-chain' || m.ruleId === 'zh-b-inflate-phrase');
  if (bun.length > 0 && groups.length < 4) {
    // 不重复抽 dunhao，只提示人审原则
  }

  return groups;
}

function buildProtectionChecks(text: string, protectedTerms: string[]): string[] {
  const items = [
    '代码块、行内代码、URL、Markdown 链接目标、表格整行、引用块、数学公式已在扫描前屏蔽，不参与词表扣分或替换。',
    '引号内长度 ≥14 字或含句读的直接引语已屏蔽（防止改写他人原话）；短引号短语（如“赋能”）未屏蔽，仍会被规则检查。',
    '否定词（不、未、不得）与限定词（可能、仅、通常、计划、拟）列入保真守卫监控，local 规则不删这些词。',
  ];
  if (protectedTerms.length > 0) {
    items.push(`用户自定义保护词已生效：${protectedTerms.join('、')}。`);
  }
  if (text.includes('闭环反馈') || text.includes('闭环控制')) {
    items.push('检测到控制/工程术语「闭环反馈/闭环控制」，已加入内置保护词组，不按黑话扣分。');
  }
  return items;
}

function buildSummary(
  score: number,
  levelLabel: string,
  cats: CategoryBreakdown[],
  stats: CorpusStats,
  wordUnits: number,
  charCount: number,
): string {
  if (cats.length === 0 && stats.isomorphicRuns.length === 0) {
    return `全文 ${charCount} 字，未命中脚本层的明显 AI 套话或句式模板，AI 写作特征指数为 ${score}/100（${levelLabel}）。这只能说明表面特征干净；文章是否好读、观点是否扎实仍需看内容本身。`;
  }
  const top = cats
    .slice(0, 3)
    .map((c) => `${c.label}（${c.count} 处）`)
    .join('、');
  const perK = wordUnits > 0 ? ((cats.reduce((a, c) => a + c.count, 0) / wordUnits) * 1000).toFixed(1) : '0';
  return `全文约 ${wordUnits} 字/词（${charCount} 字符），特征指数 ${score}/100（${levelLabel}）。可定位命中的非 X 级特征合计 ${perK} 处/千字，主要来自：${top}。优先处理顺序：先清 A 级零风险套话，再复核翻案腔和模糊归因，最后按需处理 C 级结构节奏。`;
}

function extractContext(text: string, start: number, end: number, radius: number): string {
  const s = Math.max(0, start - radius);
  const e = Math.min(text.length, end + radius);
  let snippet = text.slice(s, e).replace(/\n+/g, '⏎');
  if (s > 0) snippet = '…' + snippet;
  if (e < text.length) snippet = snippet + '…';
  return snippet;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
