/**
 * 保真守卫（Fidelity Guard）：对比原文与改后稿，找出可被机器确定的改义、漏事实或格式破坏。
 *
 * 设计边界（诚实声明）：
 *  - 机器能硬判的是：数字/版本/日期/百分比丢失或被改动、代码与 URL 变化、标题结构丢失、
 *    关键否定/情态/范围限定词大幅消失、篇幅被砍得过狠。
 *  - 机器不能单靠字符串判死「语义是否完全等价」（例如把「张三认为 X」改成「X」字符串数字都没变）。
 *    因此守卫输出 fidelityPass（硬项全过）与 reviewRequired（软项需模型或人看一眼），两层分开。
 */
import { countTermOccurrences, extractNumericFacts, MODALITY_TERMS } from '../text/segment.js';
import { collectProtectedRanges } from '../text/shield.js';

export interface FidelityIssue {
  severity: 'error' | 'warning';
  kind:
    | 'number-missing'
    | 'number-added'
    | 'number-modified'
    | 'code-changed'
    | 'url-changed'
    | 'heading-changed'
    | 'negation-changed'
    | 'modality-changed'
    | 'length-shrink'
    | 'length-grow'
    | 'protected-term-changed'
    | 'empty-output';
  detail: string;
  evidence?: string;
}

export interface FidelityReport {
  /** 硬错误为 0 即为 true（允许 warning 存在，因为合理改写也可能精简句子或改变词序） */
  pass: boolean;
  /** 是否需要宿主模型/人工看一眼软报警 */
  reviewRecommended: boolean;
  issues: FidelityIssue[];
  metrics: {
    lengthRetention: number;
    originalChars: number;
    rewrittenChars: number;
    originalNumbers: number;
    missingNumbers: Array<{ raw: string; count: number }>;
    addedNumbers: Array<{ raw: string; count: number }>;
    headingCountBefore: number;
    headingCountAfter: number;
    verbatimNgramRatio: number; // 改后稿的 5-gram（或中文 5 字连续片段）与原文重合比例，判断「逐字照抄程度」
    protectedTermsPreserved: boolean;
  };
}

function headingInfo(text: string): Array<{ level: number; text: string }> {
  const out: Array<{ level: number; text: string }> = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^(#{1,6})\s+(.*)$/);
    if (m) out.push({ level: m[1]!.length, text: m[2]!.trim() });
  }
  return out;
}

function codeBlocks(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/```[\s\S]*?```/g)) out.push(m[0].slice(3, -3).trim());
  for (const m of text.matchAll(/`([^`\n]+)`/g)) out.push(m[1]!.trim());
  // 也提取未加反引号的常见命令行（中文技术文常裸写 cargo run ... / npm install ...）：
  // 比对时不含反引号，因此给原命令加/去反引号不会误判，改动命令参数则会被抓出。
  const withoutFences = text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]+`/g, ' ');
  const bareCmdRe = /(?<![\w./-])(?:(?:cargo|npm|pnpm|npx|yarn|git|docker|kubectl|pip3?)\s+(?:install|add|run|build|test|exec|create|remove|uninstall|update|upgrade|publish|init|new|check|fmt|clippy|clean|doc|search|ci|start|stop|restart|pull|push|commit|status|log|diff|checkout|switch|branch|merge|clone|fetch|config|compose|ps|images|inspect|rm|run|exec|get|apply|delete|describe|logs|exec|scale|rollout)\b[\w./:@=-]*|go\s+(?:run|test|build|vet|mod|fmt|get|install|generate)\b[\w./:@=-]*|python3?\s+(?:-m\s+)?[\w./-]+\.py\b[\w./:@=-]*)(?:\s+(?:--?[\w][\w.-]*|--|[./][\w./-]*|[\w./:@=-]+))*/g;
  for (const m of withoutFences.matchAll(bareCmdRe)) {
    out.push(m[0].trim());
  }
  return out;
}

function urls(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>()（）「」“”"'，。；、]+/gi)) out.push(m[0]);
  return out;
}

function countMultisetDiff(before: string[], after: string[]): { missing: Map<string, number>; added: Map<string, number> } {
  const bMap = new Map<string, number>();
  const aMap = new Map<string, number>();
  for (const x of before) bMap.set(x, (bMap.get(x) ?? 0) + 1);
  for (const x of after) aMap.set(x, (aMap.get(x) ?? 0) + 1);
  const missing = new Map<string, number>();
  const added = new Map<string, number>();
  for (const [k, v] of bMap) {
    const av = aMap.get(k) ?? 0;
    if (av < v) missing.set(k, v - av);
  }
  for (const [k, v] of aMap) {
    const bv = bMap.get(k) ?? 0;
    if (v > bv) added.set(k, v - bv);
  }
  return { missing, added };
}

export function checkFidelity(
  original: string,
  rewritten: string,
  options: { protectedTerms?: string[] } = {},
): FidelityReport {
  const issues: FidelityIssue[] = [];
  const trimmedRewritten = rewritten.trim();

  if (original.trim().length > 20 && trimmedRewritten.length === 0) {
    return {
      pass: false,
      reviewRecommended: true,
      issues: [{ severity: 'error', kind: 'empty-output', detail: '原文非空，但改后稿为空。' }],
      metrics: {
        lengthRetention: 0,
        originalChars: original.length,
        rewrittenChars: 0,
        originalNumbers: 0,
        missingNumbers: [],
        addedNumbers: [],
        headingCountBefore: 0,
        headingCountAfter: 0,
        verbatimNgramRatio: 0,
        protectedTermsPreserved: false,
      },
    };
  }

  // 1. 数字与数值事实（区分「完全匹配」与「部分数字串包含」，避免把 1.5 和 1.50 机械误伤，
  //    但把「20日前后」→「20号以前」这类表达漂移交给 LLM 语义复核提示）
  const origNums = extractNumericFacts(original);
  const newNums = extractNumericFacts(rewritten);
  const origNorm = origNums.map((n) => n.normalized);
  const newNorm = newNums.map((n) => n.normalized);
  const { missing, added } = countMultisetDiff(origNorm, newNorm);

  const missingArr = [...missing.entries()].map(([raw, count]) => {
    // 找回原文展示形式
    const sample = origNums.find((n) => n.normalized === raw)?.raw ?? raw;
    return { raw: sample, count };
  });
  const addedArr = [...added.entries()].map(([raw, count]) => {
    const sample = newNums.find((n) => n.normalized === raw)?.raw ?? raw;
    return { raw: sample, count };
  });

  for (const m of missingArr) {
    // 中文数字与阿拉伯数字互换（如「3个」→「三个」）会一边缺阿拉伯一边多中文数字；
    // 这里先报 warning，除非该数字在两种口径下都找不到，才算硬丢失。
    const valueNum = numericValue(m.raw);
    const altFormsPresent =
      valueNum !== null &&
      newNums.some((n) => numericValue(n.raw) === valueNum);
    // 与新增侧的口语冠词豁免对齐：「解决一个问题」「抓两块工作」删掉「一个/两块」不代表丢了统计指标
    const isIndefiniteArticle = /^(?:一|两)(?:次|个|种|些|点|方面|部分|眼|句|遍|番|块)$/.test(m.raw.replace(/\s+/g, ''));
    const isSoft = altFormsPresent || isIndefiniteArticle;
    issues.push({
      severity: isSoft ? 'warning' : 'error',
      kind: 'number-missing',
      detail: altFormsPresent
        ? `原文数值「${m.raw}」在改后稿中改用了不同写法（数值仍能找到），请确认量纲与时间范围未变。`
        : isIndefiniteArticle
          ? `原文中的「${m.raw}」在改后稿中未保留（若为口语不定指可忽略，若为实际数量请核对）。`
          : `原文中的数字/数值「${m.raw}」${m.count > 1 ? `（出现 ${m.count} 次）` : ''}在改后稿中找不到对应值。`,
      evidence: m.raw,
    });
  }

  for (const a of addedArr) {
    const valueNum = numericValue(a.raw);
    const existedInOrig =
      valueNum !== null && origNums.some((n) => numericValue(n.raw) === valueNum);
    // 口语冠词豁免：「做一次调整 / 举一个例子 / 花两块买瓶水」里的「一、两」常是不定指而非统计事实。
    // 仅当「中文一/两 + 普通非比例量词」且原文已有等价数值以外的情形，降级为 warning 交人复核；
    // 百分比、成数、倍数、阿拉伯数字与 ≥3 的中文数量（如「新增 3 家客户」）仍硬拦截。
    const isIndefiniteArticle = /^(?:一|两)(?:次|个|种|些|点|方面|部分|眼|句|遍|番|块)$/.test(a.raw.replace(/\s+/g, ''));
    const isSoft = existedInOrig || isIndefiniteArticle;
    issues.push({
      severity: isSoft ? 'warning' : 'error',
      kind: 'number-added',
      detail: existedInOrig
        ? `数值「${a.raw}」在改后稿中出现次数多于原文（可能是同值不同格式拆写）。`
        : isSoft
          ? `改后稿新增了口语数量「${a.raw}」（可能是「做一次调整」这类非统计表达，也可能是补写细节），建议人工确认。`
          : `改后稿出现了原文没有的数值「${a.raw}」。若这是模型补写的细节或估算，属于编造事实。`,
      evidence: a.raw,
    });
  }

  // 2. 代码与 URL 逐字核对（比「占位符未丢」更强：即使模型重排了占位符，只要代码内容丢了都能抓出来）
  const origCode = codeBlocks(original);
  const newCode = codeBlocks(rewritten);
  const codeDiff = countMultisetDiff(origCode, newCode);
  // 原稿本来就有某段文本（只是没加反引号），改后稿给它补了行内代码格式，不算改代码
  const trulyAddedCode = [...codeDiff.added.entries()].filter(([content]) => !original.includes(content));
  if (codeDiff.missing.size > 0 || trulyAddedCode.length > 0) {
    const firstMissing = [...codeDiff.missing.keys()][0];
    issues.push({
      severity: 'error',
      kind: 'code-changed',
      detail: `代码块或行内代码未逐字保留。${firstMissing ? `丢失片段：${firstMissing.slice(0, 80)}` : ''}`,
      evidence: firstMissing,
    });
  }

  const origUrls = urls(original);
  const newUrls = urls(rewritten);
  const urlDiff = countMultisetDiff(origUrls, newUrls);
  if (urlDiff.missing.size > 0 || urlDiff.added.size > 0) {
    issues.push({
      severity: 'error',
      kind: 'url-changed',
      detail: `URL 链接发生变化：缺失 ${[...urlDiff.missing.keys()].slice(0, 2).join(', ')}，新增 ${[...urlDiff.added.keys()].slice(0, 2).join(', ')}`,
    });
  }

  // 3. 标题层级与数量
  const hBefore = headingInfo(original);
  const hAfter = headingInfo(rewritten);
  if (hBefore.length > 0) {
    const levelMismatch = hBefore.length !== hAfter.length;
    issues.push(
      ...buildHeadingIssues(hBefore.length, hAfter.length, levelMismatch),
    );
  }

  // 4. 否定、情态、范围限定词
  let negBefore = 0;
  let negAfter = 0;
  let modalBefore = 0;
  let modalAfter = 0;
  const negLost: string[] = [];
  const modalLost: string[] = [];
  for (const { term, group } of MODALITY_TERMS) {
    // 避免子串重复计数（「没有」已含在「没」里，但不影响；「不」计数与「并非」分开看净变化）
    if (term.length < 2 && group !== 'negation') continue;
    const b = countTermOccurrences(original, term);
    const a = countTermOccurrences(rewritten, term);
    if (group === 'negation') {
      negBefore += b;
      negAfter += a;
      if (b > a && b >= 1 && ['不', '未', '并非', '不得'].includes(term)) negLost.push(`${term}(${b}→${a})`);
    } else if (group === 'possibility' || group === 'scope') {
      modalBefore += b;
      modalAfter += a;
      if (b >= 1 && a < b && ['可能', '或许', '也许', '仅', '不超过', '低于'].includes(term)) {
        modalLost.push(`${term}(${b}→${a})`);
      }
    }
  }

  if (negBefore > 0 && negAfter <= negBefore * 0.5 && negLost.length > 0) {
    issues.push({
      severity: 'warning',
      kind: 'negation-changed',
      detail: `否定词数量大幅下降（${negBefore} → ${negAfter}，含 ${negLost.slice(0, 4).join('、')}）。可能是精简掉重复否定，也可能把「不能/不得/未必」改成了肯定句，请核对极性。`,
    });
  }
  if (modalBefore >= 2 && modalAfter <= modalBefore * 0.4 && modalLost.length > 0) {
    issues.push({
      severity: 'warning',
      kind: 'modality-changed',
      detail: `限定词/情态词明显减少（${modalBefore} → ${modalAfter}，含 ${modalLost.slice(0, 5).join('、')}）。请确认没有把「可能」写成「一定」、把「部分」写成「全部」。`,
    });
  }

  // 5. 篇幅留存率
  const lengthRetention = original.length > 0 ? rewritten.length / original.length : 1;
  if (original.length >= 120) {
    if (lengthRetention < 0.75) {
      issues.push({
        severity: 'warning',
        kind: 'length-shrink',
        detail: `改后篇幅只有原文的 ${(lengthRetention * 100).toFixed(1)}%，删减幅度较大。请确认没有删掉独立论据、条件或结论。`,
      });
    } else if (lengthRetention > 1.15) {
      issues.push({
        severity: 'warning',
        kind: 'length-grow',
        detail: `改后篇幅比原文多了 ${((lengthRetention - 1) * 100).toFixed(1)}%。去 AI 味不应靠扩写凑内容，请检查是否新增了原文没有的解释或细节。`,
      });
    }
  }

  // 6. 用户保护词
  let protectedTermsPreserved = true;
  for (const term of options.protectedTerms ?? []) {
    if (!term) continue;
    if (original.includes(term) && !rewritten.includes(term)) {
      protectedTermsPreserved = false;
      issues.push({
        severity: 'error',
        kind: 'protected-term-changed',
        detail: `用户指定的保护词「${term}」在改后稿中被替换或删除了。`,
      });
    }
  }

  // 7. 受保护区整体完好性（front matter、表格等）：比对非代码类的保护块
  const protectedBlocksBefore = nonCodeProtectedBlocks(original);
  const protectedBlocksAfter = nonCodeProtectedBlocks(rewritten);
  for (const b of protectedBlocksBefore) {
    if (!protectedBlocksAfter.includes(b)) {
      // 表格单元格里可能含数字，改写过文字也算改表格
      issues.push({
        severity: 'warning',
        kind: 'code-changed',
        detail: `受保护块（表格行 / 引用块 / front matter）有变动：${b.slice(0, 60)}…`,
      });
      break;
    }
  }

  const pass = !issues.some((i) => i.severity === 'error');
  const reviewRecommended = !pass || issues.length > 0 || lengthRetention < 0.85;

  return {
    pass,
    reviewRecommended,
    issues,
    metrics: {
      lengthRetention: round3(lengthRetention),
      originalChars: original.length,
      rewrittenChars: rewritten.length,
      originalNumbers: origNums.length,
      missingNumbers: missingArr,
      addedNumbers: addedArr,
      headingCountBefore: hBefore.length,
      headingCountAfter: hAfter.length,
      verbatimNgramRatio: computeCharNgramOverlap(original, rewritten, 5),
      protectedTermsPreserved,
    },
  };
}

function buildHeadingIssues(before: number, after: number, mismatch: boolean): FidelityIssue[] {
  if (!mismatch) return [];
  return [
    {
      severity: 'warning',
      kind: 'heading-changed',
      detail: `Markdown 标题数量变化（${before} → ${after}）。若编辑范围允许合并章节可忽略；若要求保留结构请恢复标题层级。`,
    },
  ];
}

function nonCodeProtectedBlocks(text: string): string[] {
  const ranges = collectProtectedRanges(text);
  return ranges
    .map((r) => text.slice(r.start, r.end))
    .filter((s) => !s.startsWith('`') && !s.startsWith('http') && !s.startsWith('!['));
}

function numericValue(raw: string): number | null {
  const clean = raw.replace(/,/g, '').replace(/\s+/g, '');
  const m = clean.match(/^(\d+(?:\.\d+)?)/);
  if (m) {
    let v = parseFloat(m[1]!);
    if (clean.includes('万')) v *= 10000;
    else if (clean.includes('千')) v *= 1000;
    else if (clean.includes('百') && !/\d{3}/.test(clean)) v *= 100;
    return v;
  }
  const enWords: Record<string, number> = {
    two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
    twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  };
  const em = raw.trim().toLowerCase().match(/^([a-z]+)/);
  if (em && enWords[em[1]!] !== undefined) return enWords[em[1]!]!;
  // 简单中文数字解析（先剥掉末尾量词/单位，如「十五个」取「十五」、「三天」取「三」）
  const map: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const cm = clean.match(/^([零一二两三四五六七八九十]+(?:点[零一二两三四五六七八九十]+)?)/);
  if (!cm) return null;
  const cn = cm[1]!;
  if (cn.includes('点')) {
    const [intPart, decPart] = cn.split('点');
    const ip = cnInt(intPart!, map);
    if (ip === null || !decPart) return null;
    const dp = [...decPart].map((c) => (map[c] !== undefined ? String(map[c]) : '')).join('');
    return parseFloat(`${ip}.${dp || '0'}`);
  }
  return cnInt(cn, map);
}

function cnInt(s: string, map: Record<string, number>): number | null {
  if (!s) return null;
  if (s === '十') return 10;
  const idx = s.indexOf('十');
  if (idx !== -1) {
    const left = idx === 0 ? 1 : map[s.slice(0, idx)];
    const rightStr = s.slice(idx + 1);
    const right = rightStr.length === 0 ? 0 : map[rightStr];
    if (left === undefined || right === undefined) return null;
    return left * 10 + right;
  }
  if (s.length === 1 && map[s] !== undefined) return map[s]!;
  // 纯数字串如「二〇二五」不强行换算，交给原串匹配
  return null;
}

/** 计算改后稿中有多大比例的 5 字连续片段在原文里出现过（衡量「逐字骨架照抄」） */
export function computeCharNgramOverlap(original: string, rewritten: string, n = 5): number {
  const clean = (s: string) => s.replace(/\s+/g, '');
  const a = clean(original);
  const b = clean(rewritten);
  if (b.length < n || a.length < n) return 1;
  const origSet = new Set<string>();
  for (let i = 0; i <= a.length - n; i++) origSet.add(a.slice(i, i + n));
  let hit = 0;
  let total = 0;
  for (let i = 0; i <= b.length - n; i++) {
    total++;
    if (origSet.has(b.slice(i, i + n))) hit++;
  }
  return total > 0 ? round3(hit / total) : 0;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
