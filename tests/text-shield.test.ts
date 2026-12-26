import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { maskProtected, findMissingTokens, collectProtectedRanges } from '../src/text/shield.js';
import { ensureSegmenterReady, splitSentences, splitParagraphs, extractNumericFacts } from '../src/text/segment.js';
import { runScan, applyLocalClean } from '../src/rules/matcher.js';
import { TECH_DOC_WITH_PROTECTED } from './fixtures/samples.js';

describe('保护区屏蔽与坐标回填', () => {
  it('屏蔽后 restore(masked) 必须与原文逐字相等', () => {
    const text = `${TECH_DOC_WITH_PROTECTED}\n\n| 列A | 列B |\n| --- | --- |\n| 1 | 2 |\n\n> 这是他人的原话引用，不能改动。`;
    const s = maskProtected(text);
    assert.equal(s.restore(s.masked), text);
    assert.equal(s.tokens.length, s.protectedSpans.length);
    assert.deepEqual(findMissingTokens(s.masked, s.tokens), []);
  });

  it('兼容模型把占位符写成带空格的变体', () => {
    const text = '请看这段代码 `const x = 42;` 的输出结果。';
    const s = maskProtected(text);
    const mutated = s.masked.replace('⟦DS0⟧', '⟦ DS0 ⟧');
    assert.equal(s.restore(mutated), text);
  });

  it('toOriginalOffset 把屏蔽文本偏移准确映射回原文（含代码块与长 URL）', () => {
    const text = '第一行普通文字。\n\n```js\n' + 'x'.repeat(500) + '\n```\n\n最后一行重点标记：值得注意的是，问题出现了。';
    const s = maskProtected(text);
    const idxInMasked = s.masked.lastIndexOf('值得注意');
    const origOffset = s.toOriginalOffset(idxInMasked);
    assert.equal(text.slice(origOffset, origOffset + 4), '值得注意');
    assert.equal(s.toOriginalOffset(s.masked.length), text.length);
  });

  it('代码块之后命中的 span.line、span.text 和 local 修改位置都基于原文', () => {
    const text = TECH_DOC_WITH_PROTECTED;
    const scan = runScan({ text, genre: 'tech' });
    const lines = text.split('\n');
    for (const m of scan.matches) {
      // span.text 必须是原文在该坐标上的真实切片
      assert.equal(text.slice(m.span.start, m.span.end), m.span.text);
      assert.equal(lines[m.span.line - 1]?.includes(m.span.text.trim().slice(0, 4)) ?? true, true);
    }

    // 「值得注意的是，」出现两次：第 1 行正文应删；代码块注释里那次绝不能动
    const clean = applyLocalClean(text, { genre: 'tech' });
    assert.equal(clean.text.startsWith('缓存模块在本月 20 日前后完成了升级'), true);
    assert.match(clean.text, /\/\/ 值得注意的是，这段注释里的套话也不应该被改动/);
    // 代码块后的提示语冒号仍在第 15 行附近正确报告行号
    const promptColon = scan.matches.find((m) => m.ruleId.includes('colon'));
    if (promptColon) {
      assert.equal(promptColon.span.line, 15);
    }
  });

  it('跨越代码/URL 占位符的正则命中只报告不机械替换（禁止把保护区文字吞掉）', () => {
    // 「当然可以，下面是用 `pip install` 安装的方法：」整行命中 chatbot-open 正则会跨过 `pip install` 占位符。
    // 正确行为：代码块原样保留；允许跨占位符机械删整行则会连带删掉 `pip install`。
    const text = '当然可以，下面是用 `pip install` 安装的方法：\n第二步执行 `pip install -U requests` 完成安装。';
    const clean = applyLocalClean(text, { genre: 'general' });
    assert.equal(clean.text.includes('`pip install`'), true);
    assert.equal(clean.text.includes('`pip install -U requests`'), true);
    assert.equal(clean.text.includes('⟦'), false);

    // 普通无代码的客套开场行仍可正常清理
    const plain = applyLocalClean('当然可以，下面为你整理方法：\n先检查依赖版本。', { genre: 'general' });
    assert.equal(plain.text.includes('当然可以'), false);
    assert.equal(plain.text.includes('先检查依赖版本。'), true);
  });

  it('命中区间绝不落在保护区内（代码块、URL、表格、长引语）', () => {
    const ranges = collectProtectedRanges(TECH_DOC_WITH_PROTECTED);
    const scan = runScan({ text: TECH_DOC_WITH_PROTECTED, genre: 'tech' });
    for (const m of scan.matches) {
      const inProtected = ranges.some((r) => m.span.start < r.end && m.span.end > r.start);
      assert.equal(inProtected, false, `命中 ${m.ruleId} 越界进入保护区：${m.span.text}`);
    }
  });
});

describe('分句、分段与事实提取', () => {
  it('英文缩写 e.g. 和版本号 v1.2.3 不被切成两句', async () => {
    await ensureSegmenterReady();
    const s = splitSentences('Use this approach, e.g. caching or batching. Version v1.2.3 works well. 这是第二句。');
    assert.equal(s.length, 3);
    assert.match(s[0]!.text, /e\.g\./);
    assert.match(s[1]!.text, /v1\.2\.3/);
  });

  it('分段行号与正文长度排除 Markdown 标题符号', () => {
    const ps = splitParagraphs('# 一、标题\n\n正文第一段在这里。\n\n## 子标题\n第二段。');
    assert.equal(ps.length, 4);
    assert.equal(ps[0]!.line, 1);
    assert.equal(ps[1]!.line, 3);
    assert.equal(ps[0]!.isHeading, true);
    assert.equal(ps[1]!.isHeading, false);
  });

  it('数字事实提取保留百分号、日期与版本信息', () => {
    const facts = extractNumericFacts('本月20日前后完成，响应时间下降 42%，版本 v1.2.3，预算 3.5 万元。');
    const raws = facts.map((f) => f.raw).join('|');
    assert.match(raws, /20/);
    assert.match(raws, /42%/);
  });
});
