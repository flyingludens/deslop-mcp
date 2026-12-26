import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkFidelity } from '../src/rewrite/guard.js';

describe('保真守卫：硬错误拦截与边界声明', () => {
  it('完全未改或纯删套话时 pass=true', () => {
    const orig = '值得注意的是，系统平均响应时间下降了 42%，本次优化仅适用于读多写少场景。';
    const clean = '系统平均响应时间下降了 42%，本次优化仅适用于读多写少场景。';
    assert.equal(checkFidelity(orig, clean).pass, true);
  });

  it('改掉数字（12% → 15%）判 pass=false 且报 number-missing 与 number-added', () => {
    const orig = '准确率提升了 12%，覆盖 3000 名用户。';
    const bad = '准确率提升了 15%，覆盖 3000 名用户。';
    const r = checkFidelity(orig, bad);
    assert.equal(r.pass, false);
    const kinds = r.issues.filter((i) => i.severity === 'error').map((i) => i.kind);
    assert.equal(kinds.includes('number-missing'), true);
    assert.equal(kinds.includes('number-added'), true);
  });

  it('编造原文没有的精确数字判 pass=false', () => {
    const orig = '不少用户反馈加载偏慢。';
    const bad = '73% 的用户反馈加载超过 4.5 秒。';
    assert.equal(checkFidelity(orig, bad).pass, false);
  });

  it('口语不定冠词（做一次调整/给一个例子）不误判编造数字或丢数量，但「3 家客户」仍硬拦截', () => {
    const orig = '我们建议团队优化发布流程，减少线上故障。';
    const natural = '我们建议团队做一次发布流程的复盘，举一个典型故障的例子来讲清楚问题。';
    const r = checkFidelity(orig, natural);
    assert.equal(r.pass, true);

    const withOne = '我们建议团队先解决一个发布流程问题，并抓两块工作落实。';
    const dropOne = '我们建议团队先解决发布流程问题，并落实工作。';
    assert.equal(checkFidelity(withOne, dropOne).pass, true);

    const invented = '我们建议团队做一次发布流程复盘，上周已经有 3 家公司靠这个方法降了 40% 故障。';
    assert.equal(checkFidelity(orig, invented).pass, false);
  });

  it('阿拉伯数字改中文/英文同值写法不报 error，但改成别的英文数词仍判 pass=false', () => {
    const orig = '这次改动影响了 3 个模块，耗时 2 小时，共 15 人参与。';
    const same = '这次改动影响了三个模块，耗时两小时，共十五人参与。';
    const r = checkFidelity(orig, same);
    assert.equal(r.pass, true);

    const enOrig = 'After 4 months, the team of 12 developers stopped tagging 1,400 notes.';
    const enSame = 'After four months, twelve developers stopped tagging 1,400 notes.';
    assert.equal(checkFidelity(enOrig, enSame).pass, true);
    const enWrong = 'After six months, twelve developers stopped tagging 1,400 notes.';
    assert.equal(checkFidelity(enOrig, enWrong).pass, false);
  });

  it('已知边界：「本月20日前后」→「20号以前」数字本身还在，字符串守卫只给提示不判死', () => {
    const orig = '项目预计在本月20日前后交付。';
    const drift = '项目预计在本月20号以前交付。';
    const r = checkFidelity(orig, drift);
    // 明确锁定当前真实行为：纯数字串检查抓不到范围词「前后→以前」的漂移，语义约束交给 LLM 提示词与复核清单
    assert.equal(r.pass, true);
  });

  it('删除否定词导致极性反转时给出 reviewRecommended 提醒', () => {
    const orig = '该方案不适用于离线环境，不能在没有网关的情况下运行，不得跳过鉴权。';
    const bad = '该方案适用于离线环境，可以在没有网关的情况下运行，跳过鉴权。';
    const r = checkFidelity(orig, bad);
    assert.equal(r.reviewRecommended, true);
    assert.equal(r.issues.some((i) => i.kind === 'negation-changed'), true);
  });

  it('原稿裸写命令被加上行内反引号格式时不误判 code-changed，但改命令本身仍报错', () => {
    const orig = '运行 cargo run --release 即可启动服务。';
    const formatted = '运行 `cargo run --release` 即可启动服务。';
    assert.equal(checkFidelity(orig, formatted).pass, true);
    const broken = '运行 `cargo run` 即可启动服务。';
    assert.equal(checkFidelity(orig, broken).pass, false);
  });

  it('英文日常动词 go back 不被误判为命令行，而真实命令 go test 改动会被拦', () => {
    const essay = 'After a month away, I go back to my notes and re-read them carefully.';
    const rewritten = 'A month later, I revisit my notes and read them again.';
    assert.equal(checkFidelity(essay, rewritten).pass, true);
    const cli = 'Verify with go test ./... before shipping.';
    const cliBroken = 'Verify with go build ./... before shipping.';
    assert.equal(checkFidelity(cli, cliBroken).pass, false);
  });

  it('代码块或行内代码被改动时判 pass=false（code-changed）', () => {
    const orig = '执行命令 `npm run build` 即可：\n```bash\nnode dist/index.js --port 3000\n```';
    const bad = '执行命令 `npm run start` 即可：\n```bash\nnode dist/index.js --port 8080\n```';
    const r = checkFidelity(orig, bad);
    assert.equal(r.pass, false);
    assert.equal(r.issues.some((i) => i.kind === 'code-changed' && i.severity === 'error'), true);
  });

  it('URL 被替换或丢失判 pass=false（url-changed）', () => {
    const orig = '详情见 https://example.com/report/2026 ，里面有完整数据。';
    const bad = '详情见官网首页，里面有完整数据。';
    const r = checkFidelity(orig, bad);
    assert.equal(r.pass, false);
    assert.equal(r.issues.some((i) => i.kind === 'url-changed'), true);
  });

  it('用户指定的保护词被删掉判 pass=false', () => {
    const orig = '这里的闭环反馈机制很关键。';
    const bad = '这里的反馈机制很关键。';
    const r = checkFidelity(orig, bad, { protectedTerms: ['闭环反馈'] });
    assert.equal(r.pass, false);
    assert.equal(r.metrics.protectedTermsPreserved, false);
  });

  it('原文非空但改后为空时判 empty-output 硬错误', () => {
    const r = checkFidelity('这是一段超过二十个字符的原文内容，绝对不能被改成一个空字符串返回。', '   ');
    assert.equal(r.pass, false);
    assert.equal(r.issues[0]!.kind, 'empty-output');
  });

  it('异常抛出物形状稳定：所有 issue 都有非空 detail 中文字符串', () => {
    const r = checkFidelity('这里有 100% 的保证。', '根本没有保证，而且新增了 99% 的概率。');
    assert.equal(r.issues.every((i) => typeof i.detail === 'string' && i.detail.length > 4), true);
  });
});
