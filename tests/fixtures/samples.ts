export const HEAVY_AI_ZH = `随着人工智能技术的迅猛发展，内容创作领域正在经历一场前所未有的深刻变革。值得注意的是，AI 写作工具不仅能够显著提升创作效率，更能为创作者带来全新的灵感启迪。

一、技术赋能：重塑创作生态
在这个瞬息万变的时代，写作早已不是简单的文字堆砌，而是思想与技术的深度融合。说白了，核心在于：工具只是手段，人才是目的。这不仅仅是效率的提升，更是创作范式的根本性跃迁。

二、多元价值：构建全新格局
AI 写作具有三大核心优势：首先，它能够快速生成初稿；其次，它可以提供多样化的表达；最后，它还能帮助作者拓展思路。这意味着创作者可以把更多精力放在思考上。此外，AI 还能打破语言障碍；同时，AI 还能降低创作门槛；而且，AI 还能激发跨界灵感。

三、未来展望：拥抱无限可能
当然，任何技术的发展都不是一帆风顺的。我们需要清醒地认识到，AI 并非万能钥匙，而是辅助工具。只有将人的温度与机器的理性有机结合，才能真正实现人机协同的美好未来。总而言之，未来可期，让我们拭目以待！`;

export const HUMAN_NATURAL_ZH = `上周三我把部门那台跑了四年的测试服务器关了。风扇声音停下来的时候，办公室突然安静得有点不习惯。

这台机器是 2022 年双十一前买的，当时图便宜选了 32G 内存，结果今年跑两个容器就卡。报修过两次，第一次换了电源，第二次只是灰尘太多，清完吹了吹又接着用。

真正让我下决心换掉它的，是上周五下午那次宕机。前端小李在群里问为什么演示环境打不开，我上去一看，磁盘已经满了。删了四十多个 G 的旧日志，服务才重新拉起来。这种事今年已经是第三次了。

新机器昨天到了，贵是贵了点，但内存翻了两倍。我把它放在原来的位置，还是那排机柜最下层。老机器没扔，拆了两根还能用的内存条留作备用。`;

export const TECH_DOC_WITH_PROTECTED = `值得注意的是，缓存模块在本月 20 日前后完成了升级，平均响应时间下降了 42%。本次优化仅适用于读多写少的场景，不保证写密集业务的延迟表现。

参考文档见 https://docs.example.com/cache/v1.2.3?tab=config ，升级步骤如下：

\`\`\`ts
export function getCache(key: string): string | null {
  // 值得注意的是，这段注释里的套话也不应该被改动
  return cache.get(key);
}
\`\`\`

对于读多写少的业务来说，当缓存命中率超过 95% 时，收益比较明显。原因如下：

一、命中率高说明大多数请求不必回源数据库
二、写操作少意味着失效策略简单

有工程师担心「缓存穿透会不会在极端流量下把数据库打挂，导致整个集群雪崩」，这个担心是合理的。闭环反馈机制依然保留在控制回路里。

注意：超时不是因为网络抖动，而是因为上游连接池耗尽。详细指标可能因机房负载不同而有差异，预计下季度再评估是否全量推广。`;

export const CLEAN_HUMAN_SHORT = `楼下那家面馆涨价了，牛肉面从 22 块涨到 25 块。老板娘说牛肉批发价这两个月涨得厉害，没办法。我点了一碗，味道还是老样子，就是肉好像切得更薄了。`;

export const EN_SLOP = `In today's rapidly evolving digital landscape, artificial intelligence is not just a tool—it is a transformative force that is reshaping the very fabric of how we communicate. It is important to note that leveraging cutting-edge solutions can unlock unprecedented potential for teams.

Moreover, businesses must delve into these game-changing technologies to stay ahead of the curve. This is not merely an upgrade; it is a paradigm shift. Furthermore, experts agree that the possibilities are endless. In conclusion, the future looks brighter than ever!`;

export const VOICE_SAMPLE = `我这人写东西不爱绕弯。能用十个字说清的，绝不写二十个字。看到「赋能」就头疼，看到「抓手」也头疼。有问题就写问题，别先铺垫三段背景。`;
