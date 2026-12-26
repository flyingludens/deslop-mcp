/**
 * 功能 1 完整引擎：把 local 清理、LLM 深度改写（OpenAI 兼容 API 或 MCP sampling）、宿主工作单（guided）组合起来。
 *
 * 分层调用顺序（engine="auto"）：
 *  1. 若调用环境提供 sampling（客户端声明 capabilities.sampling）：走 MCP sampling 让宿主模型改写，零额外 API Key；
 *  2. 若配置了 DESLOP_LLM_BASE_URL + DESLOP_LLM_MODEL（本地网关可无 key）或工具入参显式传 api：走直连 API 改写；
 *  3. 都没有：返回 local 安全清理稿 + 一份可以直接给宿主模型执行的「深度改写工作单」（rewriteBrief），
 *     并提示把宿主模型改完的稿传给 verify_rewrite 验收。这样即便客户端不支持 sampling 也没有死路。
 *
 * 防模型编造与改坏事实的核心机制：
 *  - 先按结构块切分，每块带上下文摘要与不变量清单；
 *  - 要求模型在正文里保留 ⟦DS0⟧ 占位符（代码/URL/长引语已被替换），改后精确回填；
 *  - 每块独立跑 checkFidelity：若出现硬错误（丢数字、改代码、改 URL），带错误详情自动重试 1 次；
 *    重试仍失败则回退到本地 local 清理版（保证绝不交付事实被破坏的段落），并在 fallbackBlocks 里如实报告。
 */
import type { Genre } from '../types.js';
import { GENRE_LABELS } from '../types.js';
import {
  GENRE_CONTRACTS,
  INTENSITY_DESCRIPTIONS,
  X_EXEMPTION_LINES_ZH,
  ZH_POSITIVE_RULES,
  EN_POSITIVE_RULES,
  FIDELITY_RULES_ZH,
} from '../prompt/style-contract.js';
import { buildPromptFields } from '../prompt/fields.js';
import type { Intensity } from '../prompt/style-contract.js';
import { maskProtected, findMissingTokens, type ShieldResult } from '../text/shield.js';
import { runScan } from '../rules/matcher.js';
import { analyzeText } from '../analyze/analyze.js';
import { checkFidelity, type FidelityReport } from './guard.js';
import { localRewrite } from './local-rewrite.js';
import { callOpenAiCompatible, resolveApiConfigFromEnv, unwrapModelOutput, type ApiLlmConfig } from './llm-client.js';
import { detectLanguage, extractNumericFacts } from '../text/segment.js';

export type EngineMode = 'auto' | 'local' | 'llm' | 'guided';
export type EditScope = 'in-place' | 'bounded' | 'structural';

export type CompleteFn = (req: { system: string; user: string; maxTokens?: number }) => Promise<string>;

export interface HumanizeOptions {
  text: string;
  genre?: Genre;
  intensity?: Intensity;
  scope?: EditScope;
  engine?: EngineMode;
  styleSample?: string;
  protectedTerms?: string[];
  forbiddenTerms?: string[];
  targetLanguage?: string;
  api?: Partial<ApiLlmConfig>;
  /** 由 MCP 层注入：当客户端支持 sampling 时传入 */
  samplingComplete?: CompleteFn;
  /** 由 MCP 层注入 sampling 前需要提示用户会调用宿主模型（由工具描述说明） */
}

export interface RewriteBrief {
  summary: string;
  scope: EditScope;
  intensity: Intensity;
  genre: Genre;
  instructions: string;
  /** 直接给宿主模型看的一段完整提示词（把 draftToEdit 换成稿即可） */
  readyToUsePrompt: string;
  workflowSteps: string[];
}

export interface HumanizeResult {
  rewrittenText: string;
  engineRequested: EngineMode;
  engineUsed: 'local' | 'api-llm' | 'mcp-sampling' | 'local+brief';
  changed: boolean;
  changedRatio: number;
  edits: Array<{ ruleId: string; before: string; after: string; line: number; reason: string }>;
  structureNotes: string[];
  fallbackBlocks: Array<{ index: number; reason: string }>;
  fidelity: FidelityReport;
  beforeScore: number;
  afterScore: number;
  scoreDelta: number;
  brief: RewriteBrief;
  nextStepForAgent: string;
  reportMarkdown: string;
  notice: string;
}

interface TextChunk {
  index: number;
  text: string;
  start: number;
  end: number;
}

/**
 * 按 Markdown 段落组切分成长度适中的块（默认每块 ~1200–1600 字，不切断代码围栏）。
 * 所有 start/end 严格记录原文下标，并满足 text.slice(start, end) === chunk.text。
 */
export function splitIntoChunks(text: string, maxChars = 1600): TextChunk[] {
  // 先按原文真实偏移切出「原子块」：非围栏段按空行分隔，围栏代码块整块作为不可分割的原子块
  interface Atom {
    start: number;
    end: number;
  }
  const atoms: Atom[] = [];
  let lineStart = 0;
  let atomStart: number | null = null;
  let atomEnd = 0;
  let inFence = false;
  let fenceChar = '';

  const flushAtom = () => {
    if (atomStart !== null && text.slice(atomStart, atomEnd).trim().length > 0) {
      atoms.push({ start: atomStart, end: atomEnd });
    }
    atomStart = null;
  };

  while (lineStart <= text.length) {
    const nl = text.indexOf('\n', lineStart);
    const lineEnd = nl === -1 ? text.length : nl;
    const rawLine = text.slice(lineStart, lineEnd).replace(/\r$/, '');
    const fenceMatch = rawLine.match(/^\s*(`{3,}|~{3,})/);

    if (!inFence) {
      if (fenceMatch) {
        // 开始围栏：先把之前累积的普通段落块收掉，围栏独立成原子块
        flushAtom();
        inFence = true;
        fenceChar = fenceMatch[1]![0]!;
        atomStart = lineStart;
        atomEnd = lineEnd;
      } else if (rawLine.trim() === '') {
        flushAtom();
      } else {
        if (atomStart === null) atomStart = lineStart;
        atomEnd = lineEnd;
      }
    } else {
      // 在围栏内：始终扩展当前原子块到当前行尾（含围栏内部空行）
      atomEnd = lineEnd;
      if (fenceMatch && fenceMatch[1]![0] === fenceChar && (fenceMatch[1]?.length ?? 0) >= 3) {
        inFence = false;
        flushAtom();
      }
    }

    if (nl === -1) break;
    lineStart = nl + 1;
  }
  // 循环结束统一收尾：未闭合围栏把剩余全部文本收进围栏块；普通段落也必须把最后一段 push 进 atoms
  flushAtom();

  const chunks: TextChunk[] = [];
  let curStart: number | null = null;
  let curEnd = 0;

  const pushRange = (s: number, e: number) => {
    // 去掉首尾纯空白但同步移动下标，保证 slice(start,end) 与 text 严格对齐
    let a = s;
    let b = e;
    while (a < b && /\s/.test(text[a]!)) a++;
    while (b > a && /\s/.test(text[b - 1]!)) b--;
    if (b > a) {
      chunks.push({ index: chunks.length, text: text.slice(a, b), start: a, end: b });
    }
  };

  const isFenceAtom = (s: number, e: number): boolean => /^\s*(`{3,}|~{3,})/.test(text.slice(s, e));

  // 超长非代码块按句末标点切到目标长度附近，避免单次把上万字塞给模型
  const splitLongAtom = (s: number, e: number): Array<[number, number]> => {
    const slice = text.slice(s, e);
    const parts: Array<[number, number]> = [];
    const re = /[^。！？!?；;\n]+[。！？!?；;]*[”"’'）)]*\s*|\n+/g;
    let accStart: number | null = null;
    let accEnd = s;
    for (const m of slice.matchAll(re)) {
      const segStart = s + (m.index ?? 0);
      const segEnd = segStart + m[0].length;
      if (accStart === null) {
        accStart = segStart;
      } else if (segEnd - accStart > maxChars && accEnd > accStart) {
        parts.push([accStart, accEnd]);
        accStart = segStart;
      }
      accEnd = segEnd;
      if (accEnd - accStart >= maxChars) {
        parts.push([accStart, accEnd]);
        accStart = null;
      }
    }
    if (accStart !== null && e > accStart) {
      if (accEnd > accStart && text.slice(accEnd, e).trim().length > 0) {
        parts.push([accStart, e]);
      } else {
        parts.push([accStart, accEnd]);
        if (e > accEnd && text.slice(accEnd, e).trim().length > 0) parts.push([accEnd, e]);
      }
    }
    return parts.length > 0 ? parts : [[s, e]];
  };

  for (const atom of atoms) {
    const atomLen = atom.end - atom.start;
    if (atomLen >= maxChars) {
      if (curStart !== null) {
        pushRange(curStart, curEnd);
        curStart = null;
      }
      if (isFenceAtom(atom.start, atom.end)) {
        // 代码块不拆，整块跳过或整体发送
        pushRange(atom.start, atom.end);
      } else {
        for (const [s, e] of splitLongAtom(atom.start, atom.end)) {
          pushRange(s, e);
        }
      }
      continue;
    }
    if (curStart === null) {
      curStart = atom.start;
      curEnd = atom.end;
    } else if (atom.start - curEnd + (curEnd - curStart) > maxChars) {
      pushRange(curStart, curEnd);
      curStart = atom.start;
      curEnd = atom.end;
    } else {
      curEnd = atom.end;
    }
  }
  if (curStart !== null) pushRange(curStart, curEnd);
  return chunks;
}

/** 用原文偏移精确拼接改后块：块间未改的空行保持原样 */
export function stitchChunks(original: string, chunks: TextChunk[], rewrittenByIndex: Map<number, string>): string {
  let out = '';
  let lastEnd = 0;
  const sorted = [...chunks].sort((a, b) => a.start - b.start);
  for (const c of sorted) {
    out += original.slice(lastEnd, c.start);
    out += rewrittenByIndex.get(c.index) ?? c.text;
    lastEnd = c.end;
  }
  out += original.slice(lastEnd);
  return out;
}

export function buildRewriteBrief(options: {
  text: string;
  genre: Genre;
  intensity: Intensity;
  scope: EditScope;
  protectedTerms?: string[];
  forbiddenTerms?: string[];
  styleSample?: string;
}): RewriteBrief {
  const lang = detectLanguage(options.text);
  const pf = buildPromptFields({
    genre: options.genre,
    lang: lang === 'en' ? 'en' : 'zh',
    intensity: options.intensity,
    size: options.intensity === 'deep' ? 'full' : 'standard',
    stage: 'rewrite',
    mode: 'fields-only',
    protectedTerms: options.protectedTerms,
    forbiddenTerms: options.forbiddenTerms,
    voiceSample: options.styleSample,
  });

  const scopeRules: Record<EditScope, string> = {
    'in-place': '只改有问题的词句本身：不删整句（纯客套独立句除外）、不合并相邻句、不拆句、不调句序、不动标题与段落结构。',
    bounded: '允许在句内改写、删无信息铺垫半句；只有纯空话的独立句子可以删，其他句子不删整句、不跨句合并、不重排段落。',
    structural: '允许合并/拆分碎段落、调整句内语序与相邻句衔接、删掉空转小节标题；但标题层级信息、事实条目与所有独立论据必须保留。',
  };

  const instructions = [
    `任务：对给定${GENRE_LABELS[options.genre]}去 AI 味，目标是读起来像一个具体的人认真写的，而不是模型在表演「全面、客观、有条理」。`,
    `编辑范围：${scopeRules[options.scope]}`,
    `强度要求：${INTENSITY_DESCRIPTIONS[options.intensity]}`,
    '',
    pf.fieldsOnly,
    '',
    '【本条任务额外提醒】',
    '- 优先看上下文，不要见正则命中就改：比如「不是 A 而是 B」排除真实技术原因时保留，「赋能」在「这个框架给应用赋能了热重载能力」里有具体动作时，把动作写清楚而不是删词。',
    '- 改完每句心里默读一遍：像真人发给同事或发布出去的话吗？如果像官样文章或绕口令，再收一收。',
  ].join('\n');

  const readyToUsePrompt = `${instructions}\n\n---\n\n【待编辑原稿开始】\n${options.text}\n【待编辑原稿结束】\n\n请直接输出改写后的完整正文，不要任何开场白、解释或结尾说明。`;

  return {
    summary: `针对${GENRE_LABELS[options.genre]}（${options.scope} / ${options.intensity}）的去 AI 味改写工作单`,
    scope: options.scope,
    intensity: options.intensity,
    genre: options.genre,
    instructions,
    readyToUsePrompt,
    workflowSteps: [
      '1. 按上面的指令逐段改写（优先改问题最集中的段落，本来就自然的段落照原样保留）。',
      '2. 改完先自查：所有数字、单位、日期、版本号、否定词、限定词是否还在原对象上；有没有编出原文没有的“我昨天试过”式经历。',
      '3. 调用本 MCP 的 verify_rewrite 工具，把 originalText（原稿）和 rewrittenText（你改好的稿）传进去做保真守卫与前后对比。',
      '4. 若 verify_rewrite 返回 fidelity.pass=false，按它指出的丢失数字/代码逐项修复后再交付；若 reviewRecommended=true，看一眼软提醒确认语义无漂移。',
    ],
  };
}

const FEW_SHOT_ZH = `
【示例一：评论/观点文，标准强度】
改前：随着人工智能技术的不断发展，写作领域正在经历一场前所未有的变革。值得注意的是，AI 不仅能够提升效率，更能激发创作者的无限潜能。从某种意义上说，这不仅仅是工具的进步，而是生产力范式的跃迁。
改后：AI 把写作里查资料、列提纲的时间压下来了，这是实打实的变化。但要说它能激发多少创造潜能，现在下结论还早。

【示例二：技术说明，bounded 范围】
改前：为了全面提升系统的稳定性，我们对缓存模块进行了优化。优化后的缓存机制在处理高并发请求时表现出了卓越的性能，平均响应时间降低了 42%，但是需要注意的是，本次优化仅适用于读多写少的场景。
改后：为了提升稳定性，我们优化了缓存模块，高并发下平均响应时间降了 42%。不过这次优化只适用于读多写少的场景。
（说明：保留了「42%」「为了提升稳定性」「仅适用于读多写少」；把「进行了优化/卓越的性能」还原成具体动作和数字；没编任何新指标。）

【示例三：去掉假对比，保留真排除】
改前 A（修辞翻案，改）：这不仅是一次简单的版本更新，更是团队协作方式的深刻重塑。
改后 A：这次更新改了团队的协作方式。

改前 B（排除真实怀疑，保留否定对象、改表达）：本次服务超时不是因为下游支付接口故障，而是因为网关连接池打满了。
改后 B：服务超时不是下游支付接口的问题，是网关连接池满了。（排除关系原样保留，只去掉书面绕口）

【示例四：学术文本，绝不口语化也不编细节】
改前：本文首次提出了一种具有突破性意义的图神经网络框架，实验证明该框架在多个基准数据集上显著提升了性能，为图表示学习领域开辟了全新的研究范式。
改后：本文提出一种图神经网络框架。实验显示，该框架在多个基准数据集上提升了性能。
（说明：删掉「首次/突破性意义/开辟新范式」的宣传壳；没有具体数值和统计检验，就不把「显著提升」换成更具体的数字或因果。）
`;

export function buildLlmSystemPrompt(
  genre: Genre,
  intensity: Intensity,
  scope: EditScope,
  styleSample?: string,
): string {
  const langRules = ZH_POSITIVE_RULES.map((r) => `- ${r}`).join('\n');
  const enRules = EN_POSITIVE_RULES.map((r) => `- ${r}`).join('\n');
  const fRules = FIDELITY_RULES_ZH.map((r) => `- ${r}`).join('\n');
  const gRules = GENRE_CONTRACTS[genre].rules.map((r) => `- ${r}`).join('\n');
  const xRules = X_EXEMPTION_LINES_ZH.map((r) => `- ${r}`).join('\n');

  const scopeText =
    scope === 'in-place'
      ? '只做句内最小编辑，不调句序、不并句、不拆句、不动标题与段落结构。'
      : scope === 'bounded'
        ? '允许句内改写和删掉纯客套独立句；非客套句不删整句、不并句、不重排段落。'
        : '允许按信息职责合并碎段、拆冗长段、调整段内句序，打破「总分总/背景分析展望」模板；所有事实条目、论证要点、限制条件必须一个不丢。';

  const sampleBlock = styleSample
    ? `\n【作者语感样本】\n参考样本的句长节奏、直接程度与用词习惯，严禁把样本中的事实、数字、人物、经历搬入正文。\n---\n${styleSample.slice(0, 2000)}\n---\n`
    : '';

  return `你是一位资深中文文字编辑，专长是把模板化的「AI 腔」文章改回清楚、具体、像真人写的稿子。你只做编辑，不做审稿表演。

【优先级（冲突时从高到低）】
1. 信息保真与确定程度
2. 编辑范围与体裁语域
3. 作者原有声音（有样本看样本，无样本保留原语域）
4. 清理具体 AI 表达问题

【铁律：信息守恒】
${fRules}

【语言适配】
原稿若是中文，用自然中文改写，不要翻成英文也不要混入英文口头禅。若原稿是英文，改用下面的英文规则并按英文自然语序改写：
${enRules}

【编辑范围与强度】
范围：${scopeText}
强度：${INTENSITY_DESCRIPTIONS[intensity]}

【去 AI 味核心抓手（按具体句子作用判断，不是机械词表黑名单）】
${langRules}

【体裁要求：${GENRE_LABELS[genre]}】
${gRules}

【明确禁止误改（X 级豁免）】
${xRules}

【占位符与格式规则】
- 文中出现的 ⟦DS0⟧、⟦DS1⟧ 这类记号是系统对代码、URL、表格或引语的占位保护。**必须原样保留、一个不多一个不少**，放在对应语义的位置，不要翻译、不要拆写、不要删掉，也不要自己新造。
- Markdown 标题符号（#）、列表符号、段落顺序默认保留（structural 范围允许合并碎段落，但不要新增 ## 标题）。
- 删掉纯空转客套句后，把上下句接顺；不要因为删了前缀让句子缺主语或首字母小写突兀（英文句首记得大写）。
${sampleBlock}
${FEW_SHOT_ZH}
【输出要求】
只输出改写后的正文全文。不要输出「以下是改写结果」，不要输出修改说明、字数统计、自评分或任何 markdown 代码围栏包裹（原文自带的代码围栏除外）。`;
}

async function rewriteSingleChunk(
  chunk: TextChunk,
  systemPrompt: string,
  complete: CompleteFn,
  options: { protectedTerms?: string[]; wholeContextHead?: string },
): Promise<{ text: string; fellBack: boolean; reason?: string; placeholderWarning?: boolean }> {
  const shield: ShieldResult = maskProtected(chunk.text);
  const facts = extractNumericFacts(chunk.text);
  const factList = facts.map((f) => f.raw).slice(0, 40);

  const buildUser = (extraInstruction = ''): string => {
    const lines = [
      options.wholeContextHead ? `【全篇开头背景（仅供理解上下文，不要抄进本段）】\n${options.wholeContextHead.slice(0, 300)}\n` : '',
      `【本段数字与事实不变量（必须保留并对应原对象）】\n${factList.length ? factList.join('、') : '（无显式数字）'}\n`,
      extraInstruction,
      `【本段原文开始】\n${shield.masked}\n【本段原文结束】`,
      '\n直接输出本段改写结果：',
    ].filter(Boolean);
    return lines.join('\n');
  };

  let candidate: string | null = null;
  let lastErr = '';

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await complete({
        system: systemPrompt,
        user: buildUser(
          attempt === 1
            ? `【上次改写未通过保真校验，请修正以下问题后重新输出完整本段】\n${lastErr}\n`
            : '',
        ),
        maxTokens: Math.min(12000, Math.max(2400, Math.ceil(chunk.text.length * 3))),
      });
      const unwrapped = unwrapModelOutput(raw);
      const missingTokens = findMissingTokens(unwrapped, shield.tokens);

      if (missingTokens.length > 0 && attempt === 0) {
        lastErr = `你漏掉了 ${missingTokens.length} 个占位符记号（如 ${missingTokens.map((i) => `⟦DS${i}⟧`).join('、')}）。所有 ⟦DS编号⟧ 必须原样保留在语义对应的位置。`;
        continue;
      }

      // 先把还在的占位符回填；若有缺失占位符但代码本身还在原样文本里，先回填再交给 guard 硬判
      const restored = shield.restore(unwrapped);
      const guard: FidelityReport = checkFidelity(chunk.text, restored, {
        protectedTerms: options.protectedTerms,
      });

      // 严重截断检测：比「字数比例」更敏感——若丢了大量连续文字但数字都少
      if (!guard.pass || missingTokens.length > 0) {
        lastErr = guard.issues
          .filter((i) => i.severity === 'error')
          .map((i) => i.detail)
          .join('；');
        if (missingTokens.length > 0) {
          lastErr += `；缺失占位符 ${missingTokens.length} 个。`;
        }
        if (attempt === 0) continue;
        return {
          text: chunk.text,
          fellBack: true,
          reason: `两次改写均未通过保真守卫，已保留本段原文。最后问题：${lastErr}`,
        };
      }

      // 软项复查：若篇幅缩水过半（即使数字碰巧都在），也视为可疑，重试或回退
      const shrink = restored.length / Math.max(1, chunk.text.length);
      if (shrink < 0.45 && chunk.text.length > 80) {
        lastErr = `本段字数只剩原来的 ${(shrink * 100).toFixed(0)}%，删减过度。请保留所有独立信息后再压缩套话。`;
        if (attempt === 0) continue;
        return {
          text: chunk.text,
          fellBack: true,
          reason: `改写删减过度且重试未改善，已保留原文（${lastErr}）`,
        };
      }

      candidate = restored;
      return { text: candidate, fellBack: false };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      if (attempt === 1) {
        return {
          text: chunk.text,
          fellBack: true,
          reason: `模型调用出错，已保留原文：${lastErr}`,
        };
      }
    }
  }

  return { text: chunk.text, fellBack: true, reason: lastErr };
}

export async function humanizeText(options: HumanizeOptions): Promise<HumanizeResult> {
  const text = options.text;
  const genre = options.genre ?? 'general';
  const intensity = options.intensity ?? 'standard';
  const engine = options.engine ?? 'auto';
  const scope: EditScope =
    options.scope ?? (intensity === 'deep' ? 'structural' : intensity === 'light' ? 'in-place' : 'bounded');
  const protectedTerms = options.protectedTerms ?? [];

  const beforeAnalysis = analyzeText({
    text,
    genre,
    protectedTerms,
    includeSemanticChecklist: false,
  });

  const brief = buildRewriteBrief({
    text,
    genre,
    intensity,
    scope,
    protectedTerms,
    forbiddenTerms: options.forbiddenTerms,
    styleSample: options.styleSample,
  });

  if (text.trim().length === 0) {
    const g = checkFidelity(text, text, { protectedTerms });
    return {
      rewrittenText: text,
      engineRequested: engine,
      engineUsed: 'local',
      changed: false,
      changedRatio: 0,
      edits: [],
      structureNotes: [],
      fallbackBlocks: [],
      fidelity: g,
      beforeScore: 0,
      afterScore: 0,
      scoreDelta: 0,
      brief,
      nextStepForAgent: '输入为空，请提供需要去 AI 味的正文。',
      reportMarkdown: '# 去 AI 味结果\n\n输入文本为空。\n',
      notice: '输入文本为空。',
    };
  }

  const localResult = localRewrite(text, {
    genre,
    intensity,
    protectedTerms,
  });

  // engine = local：直接交付本地清理结果
  if (engine === 'local') {
    const after = analyzeText({
      text: localResult.text,
      genre,
      protectedTerms,
      includeSemanticChecklist: false,
    });
    const report = renderHumanizeReport(
      text,
      localResult.text,
      beforeAnalysis.aiToneScore,
      after.aiToneScore,
      localResult.edits,
      [],
      'local（本地零风险清理）',
      localResult.fidelity,
    );
    return {
      rewrittenText: localResult.text,
      engineRequested: engine,
      engineUsed: 'local',
      changed: localResult.changed,
      changedRatio: computeChangedRatio(text, localResult.text),
      edits: localResult.edits,
      structureNotes: [],
      fallbackBlocks: [],
      fidelity: localResult.fidelity,
      beforeScore: beforeAnalysis.aiToneScore,
      afterScore: after.aiToneScore,
      scoreDelta: after.aiToneScore - beforeAnalysis.aiToneScore,
      brief,
      nextStepForAgent: localResult.changed
        ? 'local 只做了表层安全清理。若 B 级句式或结构仍有 AI 味，可把返回的 brief.readyToUsePrompt 交给宿主模型深度改写，再用 verify_rewrite 验收。'
        : '本文没有命中本地可零风险清理的 A 级项，已逐字原样保留。如需改句式骨架，请用 brief.readyToUsePrompt 做深度改写并调 verify_rewrite 验收。',
      reportMarkdown: report,
      notice: localResult.notice,
    };
  }

  // engine = guided：直接返回工作单（rewrittenText 给 local 清理后的初稿，明确告知只是初稿）
  if (engine === 'guided') {
    return {
      rewrittenText: localResult.text,
      engineRequested: engine,
      engineUsed: localResult.changed ? 'local+brief' : 'local+brief',
      changed: localResult.changed,
      changedRatio: computeChangedRatio(text, localResult.text),
      edits: localResult.edits,
      structureNotes: ['当前为 guided 模式：返回的 rewrittenText 只是 local 表层清理初稿，深度改写请按 brief 执行。'],
      fallbackBlocks: [],
      fidelity: localResult.fidelity,
      beforeScore: beforeAnalysis.aiToneScore,
      afterScore: analyzeText({ text: localResult.text, genre, protectedTerms, includeSemanticChecklist: false }).aiToneScore,
      scoreDelta:
        analyzeText({ text: localResult.text, genre, protectedTerms, includeSemanticChecklist: false }).aiToneScore -
        beforeAnalysis.aiToneScore,
      brief,
      nextStepForAgent:
        '请读取 brief.instructions（或直接把 brief.readyToUsePrompt 作为改写提示词），由你（宿主模型）对原稿 text 做深度改写，然后用改写后的全文调用 verify_rewrite 工具验收保真。',
      reportMarkdown: renderHumanizeReport(
        text,
        localResult.text,
        beforeAnalysis.aiToneScore,
        analyzeText({ text: localResult.text, genre, protectedTerms, includeSemanticChecklist: false }).aiToneScore,
        localResult.edits,
        ['当前返回为 guided 模式：rewrittenText 仅含本地表层清理，真正去骨架请按下方 brief 改写原稿。'],
        'guided（工作单 + local 初稿）',
        localResult.fidelity,
      ),
      notice: localResult.notice,
    };
  }

  // engine = llm 或 auto：选择模型通道（sampling 优先 → 显式/环境 API → 回退 local+brief）
  let complete: CompleteFn | null = null;
  let channelLabel: 'mcp-sampling' | 'api-llm' | null = null;

  if (options.samplingComplete) {
    complete = options.samplingComplete;
    channelLabel = 'mcp-sampling';
  } else {
    const apiCfg = resolveApiConfigFromEnv(options.api);
    if (apiCfg) {
      complete = async ({ system, user, maxTokens }) =>
        callOpenAiCompatible(apiCfg, { system, user, maxTokens, temperature: 0.25 });
      channelLabel = 'api-llm';
    }
  }

  if (!complete || !channelLabel) {
    const msg =
      engine === 'llm'
        ? 'engine="llm" 指定了模型深度改写，但当前既没有配置 DESLOP_LLM_BASE_URL / DESLOP_LLM_MODEL，当前客户端也未声明 MCP sampling 能力。已返回 local 清理稿与可直接执行的 brief 工作单。'
        : '未检测到可用的 LLM 通道（客户端不支持 sampling 且未配置 DESLOP_LLM_*），已采用 local 表层清理稿 + 宿主模型改写工作单（brief）。';

    return {
      rewrittenText: localResult.text,
      engineRequested: engine,
      engineUsed: 'local+brief',
      changed: localResult.changed,
      changedRatio: computeChangedRatio(text, localResult.text),
      edits: localResult.edits,
      structureNotes: [msg],
      fallbackBlocks: [],
      fidelity: localResult.fidelity,
      beforeScore: beforeAnalysis.aiToneScore,
      afterScore: analyzeText({ text: localResult.text, genre, protectedTerms, includeSemanticChecklist: false }).aiToneScore,
      scoreDelta: analyzeText({ text: localResult.text, genre, protectedTerms, includeSemanticChecklist: false }).aiToneScore - beforeAnalysis.aiToneScore,
      brief,
      nextStepForAgent: `不要直接把 local 稿当成深度去味成品。请由你（宿主模型）按照 brief.instructions 改写原稿 text，得到深度改写稿后调用 verify_rewrite 工具核验保真并输出对比报告。`,
      reportMarkdown: renderHumanizeReport(
        text,
        localResult.text,
        beforeAnalysis.aiToneScore,
        analyzeText({ text: localResult.text, genre, protectedTerms, includeSemanticChecklist: false }).aiToneScore,
        localResult.edits,
        [msg],
        'local + brief（无可用 LLM 通道的回退）',
        localResult.fidelity,
      ),
      notice: msg,
    };
  }

  // 执行 LLM 分块改写
  const systemPrompt =
    buildLlmSystemPrompt(genre, intensity, scope, options.styleSample) +
    (options.targetLanguage
      ? `\n\n【目标语言】用户要求最终输出语言为 ${options.targetLanguage}：请把本段改写并用该语言自然表达；数字、代码、URL、⟦DS编号⟧ 占位符仍原样保留。`
      : '');
  const chunks = splitIntoChunks(text, 1600);
  const rewrittenMap = new Map<number, string>();
  const fallbackBlocks: Array<{ index: number; reason: string }> = [];
  const structureNotes: string[] = [];

  // 短文本单次改写即可，无需并发复杂度；多块时限制并发为 2（避免打爆网关触发限流）
  const concurrency = 2;
  let cursorIdx = 0;
  const worker = async () => {
    while (cursorIdx < chunks.length) {
      const myIdx = cursorIdx++;
      const c = chunks[myIdx]!;
      // 保护区整块就是代码/表格、或没有任何文字特征时跳过调用模型
      if (c.text.length < 15 || (c.text.trim().startsWith('```') && c.text.trim().endsWith('```'))) {
        rewrittenMap.set(c.index, c.text);
        continue;
      }
      const res = await rewriteSingleChunk(c, systemPrompt, complete!, {
        protectedTerms,
        wholeContextHead: text.slice(0, 500),
      });
      rewrittenMap.set(c.index, res.text);
      if (res.fellBack && res.reason) {
        fallbackBlocks.push({ index: c.index, reason: res.reason });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, () => worker()));

  const merged = stitchChunks(text, chunks, rewrittenMap);

  // 终稿全局保真守卫：若整篇硬项失败（跨块数字重排误差或拼接问题），回退到 local 清理稿，宁可保守不交付坏稿
  const globalFidelity = checkFidelity(text, merged, { protectedTerms });
  let finalText = merged;
  let usedLabel: 'mcp-sampling' | 'api-llm' | 'local+brief' = channelLabel;

  if (!globalFidelity.pass) {
    structureNotes.push(
      `整篇合并后的保真守卫发现硬错误（${globalFidelity.issues
        .filter((i) => i.severity === 'error')
        .map((i) => i.detail)
        .slice(0, 2)
        .join('；')}），为避免交付改错数字或代码的稿子，已回退为 local 清理稿。`,
    );
    finalText = localResult.text;
    usedLabel = 'local+brief';
  } else {
    // 对 LLM 产物再叠加一遍本地 A 级清理？不做——避免把模型精心改顺的句子又机械删掉词。只在最后兜底去除残留客套由模型已做。
    const finalLocal = checkFidelity(text, finalText, { protectedTerms });
    if (!finalLocal.pass) {
      finalText = localResult.text;
      usedLabel = 'local+brief';
    }
  }

  const finalFidelity = checkFidelity(text, finalText, { protectedTerms });
  const afterAnalysis = analyzeText({
    text: finalText,
    genre,
    protectedTerms,
    includeSemanticChecklist: false,
  });

  const finalEdits = finalText === localResult.text ? localResult.edits : [];

  const report = renderHumanizeReport(
    text,
    finalText,
    beforeAnalysis.aiToneScore,
    afterAnalysis.aiToneScore,
    finalEdits,
    [...structureNotes, ...fallbackBlocks.map((f) => `块 #${f.index} 回退原因：${f.reason}`)],
    usedLabel === 'mcp-sampling' ? 'MCP sampling（宿主模型深度改写）' : usedLabel === 'api-llm' ? '直连 OpenAI 兼容 API 深度改写' : 'local 回退稿',
    finalFidelity,
  );

  return {
    rewrittenText: finalText,
    engineRequested: engine,
    engineUsed: usedLabel === 'mcp-sampling' ? 'mcp-sampling' : usedLabel === 'api-llm' ? 'api-llm' : 'local+brief',
    changed: finalText !== text,
    changedRatio: computeChangedRatio(text, finalText),
    edits: finalEdits,
    structureNotes,
    fallbackBlocks,
    fidelity: finalFidelity,
    beforeScore: beforeAnalysis.aiToneScore,
    afterScore: afterAnalysis.aiToneScore,
    scoreDelta: afterAnalysis.aiToneScore - beforeAnalysis.aiToneScore,
    brief,
    nextStepForAgent: fallbackBlocks.length > 0
      ? `部分块因保真守卫拦截被保留原文（${fallbackBlocks.map((f) => `#${f.index}`).join('、')}）。如需处理这些段落，可拿 brief 针对这些段落单独改写后调 verify_rewrite 验收。`
      : '深度改写已完成并通过硬项保真检查。若 fidelity.reviewRecommended 为 true，请扫一眼 issues 里的 warning（如数字表述形式变化、否定词减少）确认语义无误。',
    reportMarkdown: report,
    notice:
      '去 AI 味提升的是文本自然度与编辑质量；AI 检测器判定不稳定且存在非母语偏差，本工具不承诺通过任何外部检测器。',
  };
}

function computeChangedRatio(before: string, after: string): number {
  if (!before) return 0;
  // 用 3-gram 差异比例粗算字符改动幅度（直观、稳定）
  const ngrams = (s: string) => {
    const set = new Set<string>();
    const c = s.replace(/\s+/g, '');
    for (let i = 0; i < c.length - 2; i++) set.add(c.slice(i, i + 3));
    return set;
  };
  const a = ngrams(before);
  const b = ngrams(after);
  if (a.size === 0 && b.size === 0) return before === after ? 0 : 1;
  let union = a.size;
  for (const x of b) if (!a.has(x)) union++;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return Math.round(((union - inter) / Math.max(1, union)) * 1000) / 1000;
}

function renderHumanizeReport(
  original: string,
  rewritten: string,
  scoreBefore: number,
  scoreAfter: number,
  edits: Array<{ ruleId: string; before: string; after: string; line: number; reason: string }>,
  notes: string[],
  engineLabel: string,
  fidelity: FidelityReport,
): string {
  const L: string[] = [];
  L.push('# 去 AI 味处理报告');
  L.push('');
  L.push(`- **执行引擎**：${engineLabel}`);
  L.push(`- **篇幅变化**：${original.length} → ${rewritten.length} 字符（留存 ${(fidelity.metrics.lengthRetention * 100).toFixed(1)}%）`);
  L.push(`- **AI 写作特征指数（特征密度分，非 AI 概率）**：${scoreBefore} → ${scoreAfter}（变化 ${scoreAfter - scoreBefore > 0 ? '+' : ''}${scoreAfter - scoreBefore}）`);
  L.push(`- **连续 5 字片段与原文重合率**：${(fidelity.metrics.verbatimNgramRatio * 100).toFixed(1)}%`);
  L.push(`- **保真守卫硬项**：${fidelity.pass ? '✅ 通过' : '❌ 未通过'}`);
  L.push('');

  if (notes.length > 0) {
    L.push('## 执行说明');
    L.push('');
    for (const n of notes) L.push(`- ${n}`);
    L.push('');
  }

  if (edits.length > 0) {
    L.push('## 本地清理明细（局部精确替换）');
    L.push('');
    L.push('| 行号 | 规则 | 改前 | 改后 |');
    L.push('| --- | --- | --- | --- |');
    for (const e of edits.slice(0, 60)) {
      L.push(`| ${e.line} | \`${e.ruleId}\` | ${e.before.replace(/\n/g, '\\n').replace(/\|/g, '\\|')} | ${(e.after || '（删除）').replace(/\n/g, '\\n').replace(/\|/g, '\\|')} |`);
    }
    L.push('');
  }

  L.push('## 保真守卫检查项');
  L.push('');
  if (fidelity.issues.length === 0) {
    L.push('- 未发现数字丢失/新增、代码或 URL 改动、标题层级变化或篇幅异常。');
  } else {
    for (const i of fidelity.issues) {
      L.push(`- [${i.severity === 'error' ? '需修复' : '请确认'}] ${i.detail}`);
    }
  }
  L.push('');
  L.push('## 改后全文');
  L.push('');
  L.push(rewritten);
  L.push('');
  return L.join('\n');
}
