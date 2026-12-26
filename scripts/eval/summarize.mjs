import path from 'node:path';
import fs from 'node:fs';
import { OUT_DIR, readJson, writeJson } from './common.mjs';
import { checkFidelity } from '../../dist/rewrite/guard.js';
import { analyzeText } from '../../dist/analyze/analyze.js';

const ARMS = ['orig', 'baseline', 'fields', 'mcp-pipeline', 'local'];
const store = readJson(path.join(OUT_DIR, 'artifacts.json'), {});
const blindMap = readJson(path.join(OUT_DIR, 'blind-map.json'), {});
const judgments = readJson(path.join(OUT_DIR, 'judgments.json'), {});

const labelToArm = (taskId, label) => blindMap[taskId]?.[label] ?? label;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round = (n, d = 1) => (n === null ? null : Math.round(n * 10 ** d) / 10 ** d);

// 1. 用当前代码重新计算所有客观指标（避免中途改守卫造成缓存不一致）
const localStats = {};
for (const arm of ARMS) {
  localStats[arm] = {
    scores: [], guards: 0, review: 0, ngrams: [], lenRatios: [], mustKeepMissCount: 0,
    promptEchoCount: 0, n: 0, details: [],
  };
}

const promptEchoRe = /De-slop writing and editing contract|Non-negotiable fidelity|## 去\s*AI\s*味写作与编辑约束|不可违反的铁律|【本段原文开始】/;

for (const [taskId, entry] of Object.entries(store)) {
  const orig = entry.arms.orig;
  const origMustMissing = (entry.task.mustKeep || []).filter((k) => !orig.toLowerCase().includes(k.toLowerCase()));
  for (const arm of ARMS) {
    const txt = entry.arms[arm];
    if (typeof txt !== 'string' || !txt) continue;
    const ana = analyzeText({ text: txt, genre: entry.task.genre, includeSemanticChecklist: false });
    const fid = arm === 'orig' ? checkFidelity(txt, txt) : checkFidelity(orig, txt, {});
    const missMust = (entry.task.mustKeep || []).filter((k) => !txt.toLowerCase().includes(k.toLowerCase()));
    const echo = promptEchoRe.test(txt.slice(0, 1200));
    const s = localStats[arm];
    s.n += 1;
    s.scores.push(ana.aiToneScore);
    if (fid.pass) s.guards += 1;
    if (fid.reviewRecommended) s.review += 1;
    s.ngrams.push(fid.metrics.verbatimNgramRatio);
    s.lenRatios.push(fid.metrics.lengthRetention);
    s.mustKeepMissCount += missMust.length;
    if (echo) s.promptEchoCount += 1;
    s.details.push({
      taskId, score: ana.aiToneScore, guardPass: fid.pass,
      guardErrors: fid.issues.filter((i) => i.severity === 'error').map((i) => `${i.kind}:${i.evidence ?? ''}`),
      reviewRecommended: fid.reviewRecommended,
      ngram: round(fid.metrics.verbatimNgramRatio, 3),
      lenRatio: round(fid.metrics.lengthRetention, 3),
      mustKeepMissing: missMust,
      mustKeepMissingAlsoInOrig: missMust.filter((k) => origMustMissing.includes(k)),
      promptEcho: echo,
      fallbackBlocks: arm === 'mcp-pipeline' ? (entry.arms['mcp-pipeline-meta']?.fallbackBlocks ?? []) : [],
    });
  }
}

const localSummary = {};
for (const arm of ARMS) {
  const s = localStats[arm];
  localSummary[arm] = {
    n: s.n,
    meanAiToneScore: round(mean(s.scores), 1),
    hardGuardPassRate: s.n ? `${s.guards}/${s.n}` : '0/0',
    hardGuardPassPct: s.n ? round((s.guards / s.n) * 100, 1) : null,
    reviewRecommendedPct: s.n ? round((s.review / s.n) * 100, 1) : null,
    meanVerbatim5GramRatio: round(mean(s.ngrams), 3),
    meanLengthRetention: round(mean(s.lenRatios), 3),
    mustKeepMissingTotal: s.mustKeepMissCount,
    promptEchoCount: s.promptEchoCount,
  };
}

// 2. 盲评汇总
const qualityAgg = {};
const fidelityAgg = {};
const prefAgg = {};
const judgeQualityLabels = { low: 0, medium: 0, high: 0 };
for (const arm of ['baseline', 'fields', 'mcp-pipeline', 'local']) {
  qualityAgg[arm] = {
    n: 0, dims: {
      opening_pivot: { low: 0, medium: 0, high: 0 },
      empty_grandiosity: { low: 0, medium: 0, high: 0 },
      mechanical_connectors: { low: 0, medium: 0, high: 0 },
      structure_boilerplate: { low: 0, medium: 0, high: 0 },
    },
    qualityVsIdeal: { good: 0, acceptable: 0, poor: 0 },
    perJudge: {},
  };
  fidelityAgg[arm] = {
    n: 0, verdict: { pass: 0, review: 0, fail: 0 },
    dimsFail: { numbers_intact: 0, scope_negation_intact: 0, no_invented_facts: 0, code_terms_intact: 0 },
    guardVsJudge: { bothPass: 0, judgeFailGuardPass: 0, judgeFailGuardCatch: 0, judgePassGuardFail: 0, judgeReviewGuardPass: 0, judgeReviewGuardFail: 0 },
    perJudge: {},
  };
  prefAgg[arm] = { rankSum: 0, n: 0, firstPlace: 0, lastPlace: 0, perJudge: {} };
}

const interJudgeAgree = { qualityGood: [0, 0], prefFirst: [0, 0], fidelityPass: [0, 0], prefPairwise: [0, 0] };
const details = [];
const taskIds = Object.keys(store).sort();

for (const taskId of taskIds) {
  const entry = store[taskId];
  const perJudgeSummary = {};
  for (const jm of ['auto/kimi-k3.2-flash', 'auto/deepseek-v4.1-flash']) {
    const q = judgments[`${taskId}__${jm}__quality`];
    const f = judgments[`${taskId}__${jm}__fidelity`];
    const p = judgments[`${taskId}__${jm}__preference`];

    perJudgeSummary[jm] = { prefTopArm: null, qualityGoodArms: [], fidelityPassArms: [] };

    if (q?.ok) {
      for (const [label, r] of Object.entries(q.result)) {
        const arm = labelToArm(taskId, label);
        if (!qualityAgg[arm] || !r || typeof r !== 'object') continue;
        const a = qualityAgg[arm];
        a.n += 1;
        for (const d of Object.keys(a.dims)) {
          const v = String(r[d] || '').toLowerCase();
          if (a.dims[d][v] !== undefined) a.dims[d][v] += 1;
        }
        const qv = String(r.quality_vs_ideal || '').toLowerCase();
        if (a.qualityVsIdeal[qv] !== undefined) a.qualityVsIdeal[qv] += 1;
        a.perJudge[jm] ??= { good: 0, n: 0 };
        a.perJudge[jm].n += 1;
        if (qv === 'good') a.perJudge[jm].good += 1;
        if (qv === 'good') perJudgeSummary[jm].qualityGoodArms.push(arm);
      }
    }

    if (f?.ok) {
      for (const [label, r] of Object.entries(f.result)) {
        const arm = labelToArm(taskId, label);
        if (!fidelityAgg[arm] || !r || typeof r !== 'object') continue;
        const a = fidelityAgg[arm];
        a.n += 1;
        const v = String(r.verdict || '').toLowerCase();
        if (a.verdict[v] !== undefined) a.verdict[v] += 1;
        for (const d of Object.keys(a.dimsFail)) {
          if (String(r[d] || '').toLowerCase() === 'fail') a.dimsFail[d] += 1;
        }
        // 与本地守卫交叉（同一候选多次评审用计数对齐）
        const guardPass = localStats[arm]?.details.find((x) => x.taskId === taskId)?.guardPass ?? true;
        if (v === 'pass' || v === 'fail') {
          if (v === 'pass' && guardPass) a.guardVsJudge.bothPass += 1;
          if (v === 'fail' && guardPass) a.guardVsJudge.judgeFailGuardPass += 1;
          if (v === 'fail' && !guardPass) a.guardVsJudge.judgeFailGuardCatch += 1;
          if (v === 'pass' && !guardPass) a.guardVsJudge.judgePassGuardFail += 1;
        } else if (v === 'review') {
          if (guardPass) a.guardVsJudge.judgeReviewGuardPass += 1;
          else a.guardVsJudge.judgeReviewGuardFail += 1;
        }
        a.perJudge[jm] ??= { pass: 0, review: 0, fail: 0, n: 0 };
        a.perJudge[jm][v] = (a.perJudge[jm][v] || 0) + 1;
        a.perJudge[jm].n += 1;
        if (v === 'pass') perJudgeSummary[jm].fidelityPassArms.push(arm);
        details.push({ taskId, judge: jm, phase: 'fidelity', arm, label, verdict: v, dims: r, evidence: r.evidence });
      }
    }

    if (p?.ok && Array.isArray(p.result.ranking)) {
      const rank = p.result.ranking.map((lab) => labelToArm(taskId, lab));
      rank.forEach((arm, idx) => {
        if (!prefAgg[arm]) return;
        prefAgg[arm].rankSum += idx + 1;
        prefAgg[arm].n += 1;
        prefAgg[arm].perJudge[jm] ??= { rankSum: 0, n: 0, first: 0 };
        prefAgg[arm].perJudge[jm].rankSum += idx + 1;
        prefAgg[arm].perJudge[jm].n += 1;
        if (idx === 0) {
          prefAgg[arm].firstPlace += 1;
          prefAgg[arm].perJudge[jm].first += 1;
        }
        if (idx === rank.length - 1) prefAgg[arm].lastPlace += 1;
      });
      perJudgeSummary[jm].prefTopArm = rank[0] ?? null;
      perJudgeSummary[jm].prefRanking = rank;
      perJudgeSummary[jm].posOf = Object.fromEntries(rank.map((a, i) => [a, i]));
      perJudgeSummary[jm].prefRationale = p.result.rationale
        ? Object.fromEntries(Object.entries(p.result.rationale).map(([lab, txt]) => [labelToArm(taskId, lab), txt]))
        : {};
      details.push({ taskId, judge: jm, phase: 'preference', ranking: rank, rationale: perJudgeSummary[jm].prefRationale });
    }

    if (q?.ok) {
      for (const [label, r] of Object.entries(q.result)) {
        const arm = labelToArm(taskId, label);
        if (r && String(r.quality_vs_ideal).toLowerCase() !== 'poor') {
          // for quality details log later if needed
        }
        void arm;
      }
      details.push({ taskId, judge: jm, phase: 'quality', rawByArm: Object.fromEntries(Object.entries(q.result).map(([lab, val]) => [labelToArm(taskId, lab), val])) });
    }
  }

  // 两评委一致性（只有两边都返回有效结果才算）
  const judges = Object.keys(perJudgeSummary);
  if (judges.length === 2) {
    const [j1, j2] = judges;
    if (perJudgeSummary[j1].prefTopArm || perJudgeSummary[j2].prefTopArm) {
      interJudgeAgree.prefFirst[1] += 1;
      if (perJudgeSummary[j1].prefTopArm === perJudgeSummary[j2].prefTopArm && perJudgeSummary[j1].prefTopArm) {
        interJudgeAgree.prefFirst[0] += 1;
      }
      const p1 = perJudgeSummary[j1].posOf;
      const p2 = perJudgeSummary[j2].posOf;
      if (p1 && p2) {
        const arms = ['baseline', 'fields', 'mcp-pipeline', 'local'];
        for (let i = 0; i < arms.length; i++) {
          for (let k = i + 1; k < arms.length; k++) {
            interJudgeAgree.prefPairwise[1] += 1;
            const s1 = Math.sign(p1[arms[i]] - p1[arms[k]]);
            const s2 = Math.sign(p2[arms[i]] - p2[arms[k]]);
            if (s1 === s2) interJudgeAgree.prefPairwise[0] += 1;
          }
        }
      }
    }
    const q1 = new Set(perJudgeSummary[j1].qualityGoodArms);
    const q2 = new Set(perJudgeSummary[j2].qualityGoodArms);
    for (const arm of ['baseline', 'fields', 'mcp-pipeline', 'local']) {
      interJudgeAgree.qualityGood[1] += 1;
      if (q1.has(arm) === q2.has(arm)) interJudgeAgree.qualityGood[0] += 1;
    }
    const f1 = new Set(perJudgeSummary[j1].fidelityPassArms);
    const f2 = new Set(perJudgeSummary[j2].fidelityPassArms);
    for (const arm of ['baseline', 'fields', 'mcp-pipeline', 'local']) {
      interJudgeAgree.fidelityPass[1] += 1;
      if (f1.has(arm) === f2.has(arm)) interJudgeAgree.fidelityPass[0] += 1;
    }
  }
}

const preferenceSummary = {};
for (const [arm, p] of Object.entries(prefAgg)) {
  preferenceSummary[arm] = {
    judgments: p.n,
    meanRank: round(p.rankSum / (p.n || 1), 2),
    firstPlaceCount: p.firstPlace,
    firstPlacePct: p.n ? round((p.firstPlace / p.n) * 100, 1) : null,
    lastPlaceCount: p.lastPlace,
    perJudge: Object.fromEntries(Object.entries(p.perJudge).map(([jm, v]) => [jm, { meanRank: round(v.rankSum / (v.n || 1), 2), first: v.first, n: v.n }])),
  };
}

const fidelitySummary = {};
for (const [arm, f] of Object.entries(fidelityAgg)) {
  fidelitySummary[arm] = {
    judgments: f.n,
    verdictCounts: f.verdict,
    verdictPct: Object.fromEntries(Object.entries(f.verdict).map(([k, v]) => [k, f.n ? round((v / f.n) * 100, 1) : 0])),
    dimsFailCounts: f.dimsFail,
    guardVsJudge: f.guardVsJudge,
    perJudge: f.perJudge,
  };
}

const localSummaryByLang = { zh: {}, en: {} };
for (const lang of ['zh', 'en']) {
  for (const arm of ARMS) {
    const rows = localStats[arm].details.filter((d) => (store[d.taskId].task.lang || 'zh') === lang);
    localSummaryByLang[lang][arm] = {
      n: rows.length,
      meanAiToneScore: round(mean(rows.map((r) => r.score)), 1),
      meanOrigScore: round(mean(rows.map((r) => analyzeText({ text: store[r.taskId].arms.orig, genre: store[r.taskId].task.genre, includeSemanticChecklist: false }).aiToneScore)), 1),
      hardGuardPassCount: rows.filter((r) => r.guardPass).length,
      meanVerbatim5GramRatio: round(mean(rows.map((r) => r.ngram)), 3),
    };
  }
}

const summary = {
  meta: {
    tasks: taskIds.length,
    zhTasks: taskIds.filter((id) => store[id].task.lang === 'zh').length,
    enTasks: taskIds.filter((id) => store[id].task.lang === 'en').length,
    judgeModels: ['auto/kimi-k3.2-flash', 'auto/deepseek-v4.1-flash'],
    completedJudgeCalls: Object.values(judgments).filter((j) => j.ok).length,
    failedJudgeCalls: Object.values(judgments).filter((j) => !j.ok).length,
  },
  localSummary,
  localSummaryByLang,
  qualitySummary: qualityAgg,
  fidelitySummary,
  preferenceSummary,
  interJudgeAgree,
};

writeJson(path.join(OUT_DIR, 'summary.json'), summary);
fs.writeFileSync(path.join(OUT_DIR, 'details.json'), JSON.stringify(details, null, 2), 'utf8');
console.log(JSON.stringify(summary, null, 2));
