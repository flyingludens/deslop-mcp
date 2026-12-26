/**
 * 规则匹配执行器：负责把正则/自定义检测跑在「已屏蔽代码/URL/长引语」的文本上，
 * 处理规则重叠去重、保护词豁免、体裁过滤，并给本地确定性引擎提供安全的替换执行。
 */
import type { Genre, RuleTier, TokenMatch } from '../types.js';
import { buildLineIndex, detectLanguage } from '../text/segment.js';
import { maskProtected, type ShieldResult } from '../text/shield.js';
import type { RuleContext, RuleDefinition } from './types.js';
import { ZH_RULES } from './zh-rules.js';
import { EN_RULES } from './en-rules.js';
import { X_RULES } from './x-rules.js';

export const ALL_RULES: RuleDefinition[] = [...ZH_RULES, ...EN_RULES, ...X_RULES];

export function getRuleById(id: string): RuleDefinition | undefined {
  return ALL_RULES.find((r) => r.id === id);
}

export interface ScanOptions {
  text: string;
  genre?: Genre;
  protectedTerms?: string[];
  tiers?: RuleTier[];
  includeX?: boolean;
}

export interface MaskedLocalEdit {
  start: number;
  end: number;
  replacement: string;
  ruleId: string;
  before: string;
  after: string;
  line: number;
}

export interface ScanResult {
  shield: ShieldResult;
  /** span 坐标与 line 均为原始文本坐标（可直接在原文切片、按原文行号定位） */
  matches: TokenMatch[];
  xHits: TokenMatch[];
  lang: 'zh' | 'en' | 'mixed';
  /** 仅供本地 A 级替换使用：坐标基于 shield.masked，且不包含占位符 */
  localEditsInMasked: MaskedLocalEdit[];
}

function buildProtectedRanges(text: string, terms: string[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const term of terms) {
    if (!term) continue;
    let idx = 0;
    while ((idx = text.indexOf(term, idx)) !== -1) {
      ranges.push([idx, idx + term.length]);
      idx += term.length;
    }
  }
  return ranges;
}

export function runScan(options: ScanOptions): ScanResult {
  const genre = options.genre ?? 'general';
  const tiers = new Set<RuleTier>(options.tiers ?? ['A', 'B', 'C', 'F', 'H']);
  const includeX = options.includeX ?? true;
  const lang = detectLanguage(options.text);
  const shield = maskProtected(options.text);
  const text = shield.masked;
  const locateOriginalLine = buildLineIndex(options.text);

  const userProtected = buildProtectedRanges(text, options.protectedTerms ?? []);
  // 默认保护的技术/领域固定词组
  const defaultProtected = buildProtectedRanges(text, [
    '闭环反馈', '闭环控制', '闭环回路', '闭环系统', '双闭环',
    '语义闭环' /* 若用户自定义概念，可少误伤 */, '抓手工具', '机械抓手',
  ]);
  const allProtected = [...userProtected, ...defaultProtected];

  const isProtectedAt = (start: number, end: number): boolean =>
    allProtected.some(([s, e]) => start < e && end > s);

  const ctx: RuleContext = {
    maskedText: text,
    genre,
    protectedTerms: options.protectedTerms ?? [],
    lang,
    isProtectedAt,
  };

  // 先全部在屏蔽文本坐标下匹配与去重，最后统一换算成原文坐标输出，避免中途换算导致重叠判断失真
  interface InternalMatch extends TokenMatch {
    maskedStart: number;
    maskedEnd: number;
    crossesPlaceholder: boolean;
  }
  const rawMatches: InternalMatch[] = [];

  for (const rule of ALL_RULES) {
    if (rule.tier === 'X' && !includeX) continue;
    if (rule.tier !== 'X' && !tiers.has(rule.tier)) continue;
    if (rule.genres && !rule.genres.includes(genre)) continue;
    if (rule.excludeGenres && rule.excludeGenres.includes(genre)) continue;

    if (rule.patterns && rule.patterns.length > 0) {
      const isZhRule = rule.id.startsWith('zh-');
      const isEnRule = rule.id.startsWith('en-');
      // 混合语言中按比例过滤不相关语种规则
      if (isEnRule && lang === 'zh') continue;
      if (isZhRule && lang === 'en') continue;

      for (const pattern of rule.patterns) {
        const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g');
        for (const m of text.matchAll(re)) {
          const full = m[0];
          if (!full.trim()) continue;
          const start = m.index ?? 0;
          const end = start + full.length;
          if (isProtectedAt(start, end)) continue;
          // 含占位符的命中说明正则跨过了代码/URL/引语保护区：只报告，绝不机械替换
          const crossesPlaceholder = /⟦\s*DS\s*\d+\s*⟧/.test(full);
          const before = text.slice(Math.max(0, start - 120), start);
          const after = text.slice(end, Math.min(text.length, end + 120));
          if (rule.exempt && rule.exempt(full, before, after, text)) continue;

          let replacement: string | undefined;
          if (rule.localFix && rule.tier === 'A' && !crossesPlaceholder) {
            replacement = rule.localFix(full, before, after);
            if (replacement === full) replacement = undefined;
          }

          const origStart = shield.toOriginalOffset(start);
          const origEnd = shield.toOriginalOffset(end);
          rawMatches.push({
            ruleId: rule.id,
            tier: rule.tier,
            category: rule.category,
            span: { start: origStart, end: origEnd, text: options.text.slice(origStart, origEnd), line: locateOriginalLine(origStart) },
            matched: crossesPlaceholder ? options.text.slice(origStart, origEnd).trim() : full.trim(),
            suggestion: rule.suggestion,
            reason: rule.reason,
            localReplacement: replacement,
            weight: rule.weight,
            maskedStart: start,
            maskedEnd: end,
            crossesPlaceholder,
          });
        }
      }
    }

    if (rule.customDetect) {
      for (const cm of rule.customDetect(ctx)) {
        if (isProtectedAt(cm.span.start, cm.span.end)) continue;
        const origStart = shield.toOriginalOffset(cm.span.start);
        const origEnd = shield.toOriginalOffset(cm.span.end);
        const crossesPlaceholder = /⟦\s*DS\s*\d+\s*⟧/.test(cm.span.text);
        rawMatches.push({
          ...cm,
          span: { start: origStart, end: origEnd, text: options.text.slice(origStart, origEnd), line: locateOriginalLine(origStart) },
          localReplacement: crossesPlaceholder ? undefined : cm.localReplacement,
          maskedStart: cm.span.start,
          maskedEnd: cm.span.end,
          crossesPlaceholder,
        });
      }
    }
  }

  // 重叠处理：X 级单独返回（用于防误改报告，避免同一句既进 X 又进 B 时看着冲突——
  // 所以 X 命中区间内的「X 豁免」只过滤掉被 X 明确否决的误报，而 B 级真实问题保留。
  // 注意：X-questions 覆盖所有问号句，不能把整句的翻案腔都盖掉；因此 X 只做并列展示，不做区间覆盖屏蔽，
  // 只对「整条命中完全等于 X 命中」的少数重叠做去重。）
  const sorted = rawMatches.sort((a, b) => {
    if (a.tier === 'X' && b.tier !== 'X') return 1;
    if (a.tier !== 'X' && b.tier === 'X') return -1;
    if (a.span.start !== b.span.start) return a.span.start - b.span.start;
    return b.span.end - b.span.start - (a.span.end - a.span.start);
  });

  const kept: InternalMatch[] = [];
  const xHitsInternal: InternalMatch[] = [];

  for (const m of sorted) {
    if (m.tier === 'X') {
      xHitsInternal.push(m);
      continue;
    }
    // 与已保留的非 X 规则高度重叠时，优先保留更长、更高权重的命中
    const conflict = kept.find(
      (k) => k.tier !== 'X' && m.span.start < k.span.end && m.span.end > k.span.start,
    );
    if (conflict) {
      const mLen = m.span.end - m.span.start;
      const kLen = conflict.span.end - conflict.span.start;
      if (m.span.end - m.span.start <= kLen && m.weight <= conflict.weight) {
        continue; // 完全被子规则包含，跳过碎片命中
      }
      // 若两个都是同级不同规则且部分交叉，保留权重更高者
      if (m.weight > conflict.weight && mLen > kLen) {
        const idx = kept.indexOf(conflict);
        kept.splice(idx, 1, m);
      }
      continue;
    }
    kept.push(m);
  }

  kept.sort((a, b) => a.maskedStart - b.maskedStart);

  const stripInternal = (m: InternalMatch): TokenMatch => {
    const { maskedStart: _s, maskedEnd: _e, crossesPlaceholder: _c, ...pub } = m;
    return pub;
  };

  const localEditsInMasked: MaskedLocalEdit[] = kept
    .filter((m) => m.tier === 'A' && !m.crossesPlaceholder && m.localReplacement !== undefined && m.localReplacement !== text.slice(m.maskedStart, m.maskedEnd))
    .map((m) => ({
      start: m.maskedStart,
      end: m.maskedEnd,
      replacement: m.localReplacement!,
      ruleId: m.ruleId,
      before: text.slice(m.maskedStart, m.maskedEnd),
      after: m.localReplacement!,
      line: m.span.line,
    }));

  return {
    shield,
    matches: kept.map(stripInternal),
    xHits: xHitsInternal.map(stripInternal),
    lang,
    localEditsInMasked,
  };
}

export interface LocalCleanResult {
  text: string;
  appliedEdits: Array<{
    ruleId: string;
    before: string;
    after: string;
    line: number;
  }>;
  skippedRisky: number;
}

/**
 * 本地确定性最小改动：
 *  - 只执行带 localFix 且不跨保护区的 A 级规则
 *  - 在屏蔽代码/URL/长引语的文本上按屏蔽坐标替换并清理标点粘连，最后原样回填
 *  - 做有限轮次收敛（最多 3 轮）
 *  - 若没有任何安全改动，返回原文（changed = false），保证正常文本零误改
 */
export function applyLocalClean(text: string, options: { genre?: Genre; protectedTerms?: string[] } = {}): LocalCleanResult {
  let current = text;
  const appliedEdits: LocalCleanResult['appliedEdits'] = [];

  for (let round = 0; round < 3; round++) {
    const scan = runScan({
      text: current,
      genre: options.genre,
      protectedTerms: options.protectedTerms,
      tiers: ['A'],
      includeX: false,
    });
    const edits = scan.localEditsInMasked;
    if (edits.length === 0) break;

    const reversed = [...edits].sort((a, b) => b.start - a.start);
    let editedMasked = scan.shield.masked;
    for (const e of reversed) {
      editedMasked = editedMasked.slice(0, e.start) + e.replacement + editedMasked.slice(e.end);
    }

    editedMasked = cleanupArtifacts(editedMasked);
    const restored = scan.shield.restore(editedMasked);

    if (restored === current) break;
    current = restored;
    for (const e of edits) {
      appliedEdits.push({ ruleId: e.ruleId, before: e.before, after: e.after, line: e.line });
    }
  }

  return {
    text: current,
    appliedEdits,
    skippedRisky: 0,
  };
}

function cleanupArtifacts(masked: string): string {
  let s = masked;
  // 删掉纯空白行（原本只有一句客套/口号，被删空后留下的空行）
  // 但要保留 Markdown 段落之间的空行结构：连续 3 个以上换行压缩为 2 个
  s = s.replace(/\n{3,}/g, '\n\n');
  // 删掉紧跟在换行后的空格
  s = s.replace(/\n[ \t]+/g, '\n');
  // 句末重复标点：由于删掉了句中/句尾插入语，可能留下「，。」「，，」「。。 」
  s = s.replace(/，\s*。/g, '。');
  s = s.replace(/，{2,}/g, '，');
  s = s.replace(/。{2,}/g, '。');
  // 英文删除开头后剩余的小写句首不动语法，但多余空格收一收
  s = s.replace(/[ \t]{2,}/g, ' ');
  return s;
}
