import type { Category, EvidenceLevel, Genre, RuleTier, TokenMatch } from '../types.js';

export interface RuleContext {
  /** 已屏蔽代码、URL、表格、长引语的正文 */
  maskedText: string;
  genre: Genre;
  /** 用户指定的保护词：命中位置若落在保护词内则跳过 */
  protectedTerms: string[];
  /** 目标语言过滤：zh 规则在纯英文文本不跑，en 规则在纯中文不跑 */
  lang: 'zh' | 'en' | 'mixed';
  isProtectedAt: (start: number, end: number) => boolean;
}

export interface RuleDefinition {
  id: string;
  tier: RuleTier;
  category: Category;
  label: string;
  evidence: EvidenceLevel;
  /** 证据出处（人类可读，含来源与口径） */
  source: string;
  genres?: Genre[];
  excludeGenres?: Genre[];
  /** 每个命中对「特征密度分」的贡献权重（不是概率） */
  weight: number;
  /** 为什么算问题 */
  reason: string;
  /** 改法建议 */
  suggestion: string;
  /** 研究参考值或对照说明（展示在报告指标表里） */
  reference?: string;
  patterns?: RegExp[];
  /** 额外豁免判断：返回 true 表示此处不改也不计分 */
  exempt?: (matched: string, before: string, after: string, fullText: string) => boolean;
  /**
   * 本地确定性修复（仅限 A 级）。
   * 返回 undefined 表示这处不适合机械替换，交给后续或报告建议。
   */
  localFix?: (matched: string, before: string, after: string) => string | undefined;
  /** 自定义候选抽取（用于复合句、跨句结构） */
  customDetect?: (ctx: RuleContext) => TokenMatch[];
}

export const EVIDENCE_LABELS: Record<EvidenceLevel, string> = {
  'paired-experiment': '同题同事实配对实验支持',
  'corpus-measured': '平行语料库实测（受体裁/年代限制）',
  'cross-model-stable': '跨模型方向一致',
  'vendor-guidance': '模型厂商官方提示词指南点名',
  'editorial-consensus': '多家编辑规范共识（编辑实践）',
  debunked: '已被配对实验推翻（仅作防误改保护）',
};
