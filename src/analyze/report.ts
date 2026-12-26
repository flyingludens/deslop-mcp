/**
 * Markdown 润色报告渲染器：把人读报告写得清楚、有据、不吓人。
 */
import type { AnalyzeResult } from './analyze.js';

export function buildMarkdownReport(r: Omit<AnalyzeResult, 'reportMarkdown'>): string {
  const L: string[] = [];
  L.push('# AI 写作特征分析与润色报告');
  L.push('');
  L.push('> 定位说明：这是一份**文本编辑体检报告**，衡量的是「常见 AI 写作套路在本篇中出现的密度与位置」。它**不鉴定作者身份**，分数**不是 AI 概率**，也不承诺对应任何外部 AI 检测器（朱雀、GPTZero、Originality 等）的结果。');
  L.push('');

  L.push('## 一、总体评估');
  L.push('');
  L.push('| 项目 | 结果 |');
  L.push('| --- | --- |');
  L.push(`| **AI 写作特征指数** | **${r.aiToneScore} / 100**（0–100 特征密度分，非概率） |`);
  L.push(`| 等级 | ${r.levelLabel} |`);
  L.push(`| 分析体裁 | ${r.genreLabel}（\`${r.genre}\`） |`);
  L.push(`| 文本规模 | ${r.charCount} 字符，约 ${r.metrics.totalCjk} 个汉字/词单位，${r.metrics.sentenceCount} 句，正文段 ${r.metrics.paragraphCount} 个 |`);
  L.push('');
  L.push(r.summary);
  L.push('');
  L.push('**处理优先级建议**（按「先低风险、后语义、最后结构」排序，不必全做）：');
  L.push('');
  L.push(`| 层级 | 命中量 | 建议动作 |`);
  L.push(`| --- | --- | --- |`);
  for (const t of r.tierBreakdown) {
    L.push(`| ${t.label} | ${t.hitCount} | ${t.action} |`);
  }
  L.push('');

  if (r.topPriorities.length > 0) {
    L.push('### 优先处理清单');
    L.push('');
    for (const p of r.topPriorities) {
      const lines = p.exampleLines.length > 0 ? `（参考行：${p.exampleLines.slice(0, 8).join('、')}）` : '';
      L.push(`${p.priority}. **${p.title}**${lines}`);
      L.push(`   - ${p.detail}`);
    }
    L.push('');
  }

  if (r.categoryBreakdown.length > 0) {
    L.push('## 二、具体命中：原文例句与改法');
    L.push('');
    L.push('以下按对分数的贡献从高到低排列。标了「本地可安全改」的可以直接用 \`humanize_text(engine="local")\` 处理；其余给出改法方向，需结合上下文改。');
    L.push('');
    let idx = 1;
    for (const c of r.categoryBreakdown) {
      L.push(`### ${idx}. ${c.label}（命中 ${c.count} 处，加权 ${c.weightedScore}）`);
      L.push('');
      L.push(`分布行号：${c.lines.slice(0, 20).join('、')}${c.lines.length > 20 ? ' 等' : ''}`);
      L.push('');
      for (const ex of c.examples) {
        L.push(`- **第 ${ex.line} 行**：命中 \`${escapeTicks(ex.matched)}\``);
        L.push(`  - 原文上下文：${escapeBlockquote(ex.excerpt)}`);
        L.push(`  - 为什么提示：${ex.reason}`);
        L.push(`  - 改法方向：${ex.suggestion}`);
        if (ex.evidenceLabel) L.push(`  - 依据等级：${ex.evidenceLabel}`);
      }
      if (c.count > c.examples.length) {
        L.push(`- *（另有 ${c.count - c.examples.length} 处同类命中，完整列表见结构化字段 \`categoryBreakdown\` 与规则命中坐标）*`);
      }
      L.push('');
      idx++;
    }
  } else {
    L.push('## 二、具体命中');
    L.push('');
    L.push('未命中 A/B 级规则层面的固定套话或句式模板。');
    L.push('');
  }

  L.push('## 三、篇章与语言指标对照（参考值≠硬阈值）');
  L.push('');
  L.push('| 指标 | 本篇实测 | 参考数据与口径 | 怎么看 |');
  L.push('| --- | --- | --- | --- |');
  for (const row of r.metricReferenceRows) {
    L.push(`| ${row.name} | ${row.value} | ${row.reference} | ${row.interpretation} |`);
  }
  L.push('');
  if (r.cDistributionNotes.length > 0) {
    L.push('**分布特征观察（C 级，默认不逐处强改）**：');
    L.push('');
    for (const note of r.cDistributionNotes) L.push(`- ${note}`);
    L.push('');
    if (r.metrics.isomorphicRuns.length > 0) {
      L.push('同构句候选示例：');
      L.push('');
      for (const run of r.metrics.isomorphicRuns.slice(0, 3)) {
        L.push(`- 第 ${run.line} 行（${run.reason}）：`);
        for (const s of run.sentences.slice(0, 3)) L.push(`  - ${s}`);
      }
      L.push('');
    }
  }

  L.push('## 四、模型指纹参考（破折号与分号，不按一个词定罪）');
  L.push('');
  L.push(`- 破折号「——」密度：**${r.modelFingerprints.emDashPer1k} / 千字** ${r.modelFingerprints.emDashFlagged ? '⚠️ 高于 2/千字 提示线' : '（未超 2/千字 提示线）'}`);
  L.push(`- 分号「；」密度：**${r.modelFingerprints.semicolonPer1k} / 千字** ${r.modelFingerprints.semicolonFlagged ? '⚠️ 高于 3/千字 提示线' : '（未超 3/千字 提示线）'}`);
  L.push(`- ${r.modelFingerprints.note}`);
  L.push('');

  if (r.xProtection.length > 0 || r.whitelistTermsPresent.length > 0) {
    L.push('## 五、防误改保护（这些看起来像「AI 味」，但实证不支持改）');
    L.push('');
    for (const x of r.xProtection) {
      L.push(`- **已识别并保留：${x.label}**（检测到 ${x.count} 处，示例：${x.examples.map((e) => `「${e.slice(0, 20)}」`).join('、')}）`);
      L.push(`  - 不扣分的理由：${x.reason}${x.reference ? `（参考数据：${x.reference}）` : ''}`);
    }
    if (r.whitelistTermsPresent.length > 0) {
      L.push('- **术语/词表边界保护**：');
      for (const w of r.whitelistTermsPresent) {
        L.push(`  - 文中出现了「${w.term}」：${w.note}`);
      }
    }
    L.push('');
  }

  L.push('## 六、保护区与最小误改承诺');
  L.push('');
  for (const p of r.protectionChecks) L.push(`- ${p}`);
  L.push('');

  if (r.semanticChecklist.length > 0) {
    L.push('## 七、语义复核清单（供模型或人逐组判读）');
    L.push('');
    L.push('研究实测表明：一次性按几十条大清单让模型自由打分，定位准确率很低（跨度精确率仅 0.13–0.16）。所以这里按维度拆成小问卷：**一次只判一组，每条只能选 `confirmed` / `false_positive` / `borderline`，必须引用证据，拿不准选 `borderline`（即保留原文）。**');
    L.push('');
    for (const g of r.semanticChecklist) {
      L.push(`### ${g.title}`);
      L.push('');
      L.push(g.instruction);
      L.push('');
      L.push('| 编号 | 行号 | 候选类型 | 原文证据 |');
      L.push('| --- | --- | --- | --- |');
      for (const item of g.items) {
        L.push(`| ${item.id} | ${item.line} | ${escapePipes(item.candidateKind.slice(0, 36))} | ${escapePipes(item.evidence)} |`);
      }
      L.push('');
    }
  }

  if (r.compare) {
    const c = r.compare;
    L.push('## 八、改前改后对比与保真核验');
    L.push('');
    L.push(`**结论**：${c.verdict}`);
    L.push('');
    L.push('| 对比项 | 改前 | 改后 | 变化 |');
    L.push('| --- | --- | --- | --- |');
    L.push(`| AI 写作特征指数 | ${c.scoreBefore} | ${c.scoreAfter} | ${c.scoreDelta > 0 ? '+' : ''}${c.scoreDelta} |`);
    L.push(`| A 级（机械可清）命中 | ${c.hitsBefore.A} | ${c.hitsAfter.A} | ${c.hitsAfter.A - c.hitsBefore.A} |`);
    L.push(`| B 级（建议改写）命中 | ${c.hitsBefore.B} | ${c.hitsAfter.B} | ${c.hitsAfter.B - c.hitsBefore.B} |`);
    L.push(`| F 级（指纹）命中 | ${c.hitsBefore.F} | ${c.hitsAfter.F} | ${c.hitsAfter.F - c.hitsBefore.F} |`);
    L.push(`| 篇幅留存率 | — | ${(c.fidelity.metrics.lengthRetention * 100).toFixed(1)}% | — |`);
    L.push(`| 连续 5 字片段与原文重合率 | — | ${(c.fidelity.metrics.verbatimNgramRatio * 100).toFixed(1)}% | 越低说明改写幅度越大（不直接代表质量） |`);
    L.push('');
    if (c.fidelity.issues.length === 0) {
      L.push('保真守卫未发现问题（数字、代码、URL、否定限定词硬项全部通过）。');
    } else {
      L.push('**保真守卫提醒**：');
      L.push('');
      for (const iss of c.fidelity.issues) {
        L.push(`- [${iss.severity === 'error' ? '需修复' : '需确认'}] ${iss.detail}`);
      }
    }
    L.push('');
  }

  L.push('---');
  L.push('数据口径说明：CCL 2023 语料为 6,586 对开放域问答（人类 vs GPT-3.5），lieflat 配对数据为 270 对同题同事实文章（GPT-5.6 / Claude Opus 4.6），均只代表各自样本分布。分数只用于同一篇稿改前改后对比与定位编辑优先级，不作为作者身份证据。');
  L.push('');
  return L.join('\n');
}

function escapeTicks(s: string): string {
  return s.replace(/`/g, '\\`').replace(/\n/g, ' ');
}

function escapePipes(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function escapeBlockquote(s: string): string {
  return s.replace(/\n/g, ' ');
}
