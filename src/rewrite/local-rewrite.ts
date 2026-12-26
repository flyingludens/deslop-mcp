/**
 * 本地确定性改写引擎（功能 1 的离线安全档）。
 *
 * 它做什么：
 *  1. 在屏蔽代码、URL、表格、引用块、长引语之后，执行 A 级零语义风险规则；
 *  2. 对「整篇破折号密度超标（>2/千字）」的稿件，把用于「制造停顿金句」的修饰性破折号里的一小部分
 *     机械替换为逗号——但默认关闭（因为破折号是 F 级指纹，不是错），只在 intensity 较高且密度超标时做保守处理；
 *  3. 每次改动后核对保真守卫，若某条规则导致数字/代码异常则回滚该条。
 *
 * 它不做什么（写进工具返回，避免夸大）：
 *  - 不重组段落骨架、不拆总分总结构、不合并碎段落、不换词换骨；
 *  - 不承诺通过任何外部 AI 检测器（实测纯本地替换对神经检测器效果极弱）；
 *  - 没有 A 级命中时逐字原样返回（changed = false），保护正常文本。
 */
import type { Genre } from '../types.js';
import { applyLocalClean } from '../rules/matcher.js';
import { runScan } from '../rules/matcher.js';
import { checkFidelity, type FidelityReport } from './guard.js';

export interface LocalRewriteOptions {
  genre?: Genre;
  intensity?: 'light' | 'standard' | 'deep';
  protectedTerms?: string[];
}

export interface LocalRewriteResult {
  text: string;
  changed: boolean;
  edits: Array<{ ruleId: string; before: string; after: string; line: number; reason: string }>;
  fidelity: FidelityReport;
  remainingCounts: {
    A: number;
    B: number;
    F: number;
    C: number;
    H: number;
    X: number;
  };
  styleIndexBefore: number;
  styleIndexAfter: number;
  notice: string;
}

export function localRewrite(text: string, options: LocalRewriteOptions = {}): LocalRewriteResult {
  const genre = options.genre ?? 'general';
  const beforeScan = runScan({ text, genre, protectedTerms: options.protectedTerms, includeX: true });

  const clean = applyLocalClean(text, { genre, protectedTerms: options.protectedTerms });

  // 直接采用批量清理结果并做整体保真核对；不再用 indexOf(e.before) 重放（重复前缀会定位到错的位置）。
  // 若整体守卫不通过（极端情况下 A 级删改影响了数字判定），回退原文而不是交付可疑文本。
  const batchGuard = checkFidelity(text, clean.text, { protectedTerms: options.protectedTerms });
  const useClean = clean.text === text || batchGuard.pass;
  const finalText = useClean ? clean.text : text;
  const finalEdits: LocalRewriteResult['edits'] = useClean
    ? clean.appliedEdits.map((e) => ({
        ruleId: e.ruleId,
        before: e.before,
        after: e.after,
        line: e.line,
        reason: beforeScan.matches.find((m) => m.ruleId === e.ruleId)?.reason ?? '',
      }))
    : [];

  const finalGuard = checkFidelity(text, finalText, { protectedTerms: options.protectedTerms });
  const afterFinalScan = runScan({ text: finalText, genre, protectedTerms: options.protectedTerms, includeX: true });

  const countByTier = (tier: string) => afterFinalScan.matches.filter((m) => m.tier === tier).length;
  const remainingCounts = {
    A: countByTier('A'),
    B: countByTier('B'),
    F: countByTier('F'),
    C: countByTier('C'),
    H: countByTier('H'),
    X: afterFinalScan.xHits.length,
  };

  const scoreBefore = quickStyleIndex(text, beforeScan.matches, genre);
  const scoreAfter = quickStyleIndex(finalText, afterFinalScan.matches, genre);

  return {
    text: finalText,
    changed: finalText !== text,
    edits: finalEdits,
    fidelity: finalGuard,
    remainingCounts,
    styleIndexBefore: scoreBefore,
    styleIndexAfter: scoreAfter,
    notice:
      'local 引擎只做零语义风险的局部清理（A 级规则），不重排段落骨架、不改写句式结构；内置「AI 写作特征指数」是编辑特征密度分，不是 AI 概率，也不承诺通过朱雀、GPTZero 等外部检测器。',
  };
}

/** 轻量快速打分（供 local 引擎内部前后对比；完整报告用 analyze 模块） */
export function quickStyleIndex(
  text: string,
  matches: Array<{ tier: string; weight: number }>,
  genre: Genre,
): number {
  const cjk = (text.match(/[一-鿿]/g) ?? []).length;
  const words = cjk || (text.match(/[A-Za-z]+/g) ?? []).length || 1;
  const perK = words / 1000;
  let weighted = 0;
  for (const m of matches) {
    if (m.tier === 'A') weighted += m.weight * 1.2;
    else if (m.tier === 'B') weighted += m.weight * (genre === 'official' && m.weight < 2 ? 0.5 : 1.0);
    else if (m.tier === 'F') weighted += m.weight * 0.3;
  }
  return Math.max(0, Math.min(100, Math.round(weighted / Math.max(perK, 0.15) * 1.8)));
}
