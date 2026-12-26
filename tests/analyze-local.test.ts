import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeText } from '../src/analyze/analyze.js';
import { localRewrite } from '../src/rewrite/local-rewrite.js';
import {
  HEAVY_AI_ZH,
  HUMAN_NATURAL_ZH,
  CLEAN_HUMAN_SHORT,
  TECH_DOC_WITH_PROTECTED,
  EN_SLOP,
} from './fixtures/samples.js';

describe('AI 写作特征分析与前后对比报告', () => {
  it('重 AI 味样本的特征指数显著高于人类自然叙事样本', () => {
    const ai = analyzeText({ text: HEAVY_AI_ZH, genre: 'essay', includeSemanticChecklist: false });
    const human = analyzeText({ text: HUMAN_NATURAL_ZH, genre: 'essay', includeSemanticChecklist: false });
    assert.equal(ai.aiToneScore > human.aiToneScore + 20, true, `AI=${ai.aiToneScore}, human=${human.aiToneScore}`);
    assert.match(ai.disclaimer, /不是 AI 概率|非 AI 概率|不鉴定作者身份/);
    assert.match(ai.reportMarkdown, /AI 写作特征指数/);
  });

  it('X 级防误改项不推高分数，只出现在 xProtection 与 whitelistTermsPresent', () => {
    // 纯 X 级特征文本：只有「一、二」小标题、「这意味着」、「原因如下：」和问句，没有 A/B 套话
    const xOnly = '一、先看现象\n原因如下：水温升得慢。\n二、再看数据\n这意味着加热管老化了吗？\n换句话说，需要换个角度想。';
    const r = analyzeText({ text: xOnly, genre: 'general', includeSemanticChecklist: false });
    assert.equal(r.categoryBreakdown.length, 0);
    assert.equal(r.xProtection.some((x) => x.label.includes('序数词小标题') && x.count >= 2), true);
    assert.equal(r.xProtection.some((x) => x.label.includes('引列表冒号') && x.count === 1), true);
    assert.equal(r.xProtection.some((x) => x.label.includes('设问与问句')), true);
    assert.equal(r.aiToneScore <= 10, true);
  });

  it('passive/「这意味着」不被判成 B 级问题', () => {
    const r = analyzeText({ text: '这意味着我们需要重新检查接线。他被派去现场核实情况。', genre: 'tech', includeSemanticChecklist: false });
    assert.equal(r.categoryBreakdown.length, 0);
  });

  it('compareText 生成 compare 摘要，改后套话减少则 scoreDelta 为负', () => {
    const cleanVersion = localRewrite(HEAVY_AI_ZH, { genre: 'essay' }).text;
    const r = analyzeText({
      text: HEAVY_AI_ZH,
      genre: 'essay',
      compareText: cleanVersion,
      includeSemanticChecklist: true,
    });
    assert.equal(r.compare !== undefined, true);
    assert.equal(r.compare!.scoreDelta < 0, true);
    assert.equal(r.compare!.fidelity.pass, true);
    assert.match(r.reportMarkdown, /对比/);
    assert.equal(r.semanticChecklist.length > 0, true);
    for (const g of r.semanticChecklist) {
      assert.deepEqual(g.labels, ['confirmed', 'false_positive', 'borderline']);
    }
  });

  it('模型指纹 F 级（破折号）只有密度超标才扣分', () => {
    const fewDash = '今天天气不错。我去公园走了一圈，看到湖边有人在放风筝。风不大，风筝飞得不算高。';
    const manyDash = '今天天气不错——我去公园走了一圈——看到湖边有人在放风筝——风不大——风筝飞得不算高——真是难得的好天气——让人心情舒畅——明天还想去。';
    const a = analyzeText({ text: fewDash, genre: 'general', includeSemanticChecklist: false });
    const b = analyzeText({ text: manyDash, genre: 'general', includeSemanticChecklist: false });
    assert.equal(a.modelFingerprints.emDashFlagged, false);
    assert.equal(b.modelFingerprints.emDashFlagged, true);
  });

  it('英文 AI 套话样本能命中英文规则并生成报告', () => {
    const r = analyzeText({ text: EN_SLOP, genre: 'essay', includeSemanticChecklist: false });
    assert.equal(r.aiToneScore >= 20, true);
    assert.equal(r.categoryBreakdown.some((c) => c.count > 0), true);
  });

  it('空文本输入不抛异常且返回稳定分数', () => {
    const r = analyzeText({ text: '', genre: 'general', includeSemanticChecklist: false });
    assert.equal(r.aiToneScore, 0);
    assert.equal(r.categoryBreakdown.length, 0);
  });
});

describe('本地确定性清理（local 引擎）', () => {
  it('清理 A 级套话，同时保留 X 级、真实因果排除、代码、URL、保护词', () => {
    const res = localRewrite(TECH_DOC_WITH_PROTECTED, { genre: 'tech' });
    assert.equal(res.fidelity.pass, true);
    assert.equal(res.changed, true);
    assert.equal(res.text.includes('值得注意的是，缓存模块'), false);
    assert.match(res.text, /闭环反馈机制依然保留/);
    assert.match(res.text, /超时不是因为网络抖动，而是因为上游连接池耗尽/);
    assert.match(res.text, /原因如下：/);
    assert.match(res.text, /一、命中率高说明/);
    assert.match(res.text, /二、写操作少意味着/);
    assert.match(res.text, /https:\/\/docs\.example\.com\/cache\/v1\.2\.3\?tab=config/);
    assert.match(res.text, /cache\.get\(key\)/);
    assert.match(res.text, /仅适用于读多写少/);
    assert.match(res.text, /可能因机房负载不同/);
  });

  it('重复出现相同前缀「值得注意的是，」「说白了，」时全部删对位置、不串行', () => {
    const text = '值得注意的是，第一项测试没有通过。\n\n说白了，这个结论下得太早。值得注意的是，第二项测试也没有通过。';
    const res = localRewrite(text, { genre: 'tech' });
    assert.equal(res.text, '第一项测试没有通过。\n\n这个结论下得太早。第二项测试也没有通过。');
    assert.equal(res.fidelity.pass, true);
  });

  it('正常人类文本零命中时逐字原样返回（changed=false）', () => {
    const res = localRewrite(CLEAN_HUMAN_SHORT, { genre: 'general' });
    assert.equal(res.changed, false);
    assert.equal(res.text, CLEAN_HUMAN_SHORT);
  });

  it('保留「闭环反馈」等技术词，不误删「赋能」在机械黑名单下整句重写', () => {
    const text = '控制系统的闭环反馈精度达到了预期，这套工具可以赋能第三方插件热加载。';
    const res = localRewrite(text, { genre: 'tech', protectedTerms: ['闭环反馈'] });
    assert.match(res.text, /闭环反馈/);
    assert.equal(res.fidelity.pass, true);
  });
});
