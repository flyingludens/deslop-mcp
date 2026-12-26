/**
 * 保护区屏蔽与回填：在分析或改写前，把绝不能被规则误碰的内容替换成占位符，
 * 处理完再按原样填回，并核对占位符是否齐全。
 *
 * 保护对象：
 *  - YAML front matter、围栏代码块、缩进代码块、行内代码
 *  - 表格行、HTML 标签与注释、URL、Markdown 链接地址、图片语法、引用定义
 *  - LaTeX 数学公式（$...$、$$...$$）
 *  - 引用块（> 开头整行）与较长的直接引语（引号内是完整原话，不是短词黑话）
 *
 * 故意不屏蔽：Markdown 的 # 标题正文、列表标记后的正文、粗体词。因为标题和粗体标签恰恰是 AI 味高发区，只把行首标记留下即可。
 */

export interface ShieldResult {
  masked: string;
  restore: (text: string) => string;
  /** 原文中出现的全部占位符（用于保真守卫核对） */
  tokens: string[];
  /** 原始受保护区列表（值 -> 原文） */
  protectedSpans: string[];
  /** 把 masked 上的下标换算回原文下标；落在占位符内部时归到该保护区起点 */
  toOriginalOffset: (maskedOffset: number) => number;
}

export function makeToken(index: number): string {
  return `⟦DS${index}⟧`;
}

export interface SpanRange {
  start: number;
  end: number;
}

/** 按优先级收集不重叠的保护区间 */
export function collectProtectedRanges(text: string): SpanRange[] {
  const ranges: SpanRange[] = [];

  const overlaps = (s: number, e: number): boolean =>
    ranges.some((r) => s < r.end && e > r.start);

  const add = (s: number, e: number) => {
    if (s >= e || overlaps(s, e)) return;
    ranges.push({ start: s, end: e });
  };

  // 1. 围栏代码块与 front matter（按行扫描，最稳）
  let offset = 0;
  const lines = text.split('\n');
  let fenceChar: string | null = null;
  let fenceLen = 0;
  let fenceStart = 0;
  let inFrontMatter = false;
  let frontMatterStart = 0;
  let firstLine = true;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    const line = raw.replace(/\r$/, '');
    const lineEnd = offset + raw.length;

    if (firstLine && /^﻿?---\s*$/.test(line)) {
      inFrontMatter = true;
      frontMatterStart = offset;
      firstLine = false;
      offset = lineEnd + 1;
      continue;
    }
    firstLine = false;

    if (inFrontMatter) {
      if (/^---\s*$/.test(line) || /^\.\.\.\s*$/.test(line)) {
        add(frontMatterStart, Math.min(text.length, lineEnd));
        inFrontMatter = false;
      }
      offset = lineEnd + 1;
      continue;
    }

    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const seq = fenceMatch[1] ?? '```';
      if (!fenceChar) {
        fenceChar = seq[0] ?? '`';
        fenceLen = seq.length;
        fenceStart = offset;
      } else if (seq[0] === fenceChar && seq.length >= fenceLen) {
        add(fenceStart, Math.min(text.length, lineEnd));
        fenceChar = null;
      }
      offset = lineEnd + 1;
      continue;
    }

    if (fenceChar) {
      offset = lineEnd + 1;
      continue;
    }

    if (/^(?: {4}|\t)/.test(line) && line.trim().length > 0) {
      add(offset, lineEnd);
    } else if (/^\s*>/.test(line)) {
      // Markdown 引用块：可能是他人原话或摘录材料
      add(offset, lineEnd);
    } else if (/^\s*\|.*\|\s*$/.test(line)) {
      // 表格行整行保护
      add(offset, lineEnd);
    } else if (/^\s*\[[^\]]+\]:\s+\S+/.test(line)) {
      // 引用式链接定义
      add(offset, lineEnd);
    }

    offset = lineEnd + 1;
  }

  if (inFrontMatter) add(frontMatterStart, text.length);
  if (fenceChar) add(fenceStart, text.length);

  const patterns: Array<{ re: RegExp; group?: number }> = [
    { re: /<!--[\s\S]*?-->/g },
    { re: /`{2,}[\s\S]+?`{2,}/g },
    { re: /`[^`\n]+`/g },
    { re: /\$\$[\s\S]+?\$\$/g },
    { re: /(?<![\d\\])\$(?!\s)([^$\n]{1,120}?)(?<!\s)\$(?!\d)/g },
    { re: /!?\[[^\]\n]*\]\([^)\n]*\)/g, group: 0 },
    { re: /https?:\/\/[^\s<>()（）「」“”"'，。；、]+/gi },
    { re: /\bwww\.[a-z0-9-]+\.[a-z]{2,}[^\s<>()（）「」“”"']*/gi },
    { re: /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?>/g },
    { re: /\\(?:begin|end)\{[a-zA-Z*]+\}/g },
  ];

  for (const { re, group } of patterns) {
    for (const m of text.matchAll(re)) {
      const full = m[0];
      const s = m.index ?? 0;
      if (group === 0 && full.startsWith('![')) {
        add(s, s + full.length);
        continue;
      }
      if (group === 0 && full.startsWith('[')) {
        // 普通 Markdown 链接：链接文字允许去味，只保护 ](url) 部分
        const closeIdx = full.lastIndexOf('](');
        if (closeIdx > 0) add(s + closeIdx + 1, s + full.length);
        continue;
      }
      add(s, s + full.length);
    }
  }

  // 长直接引语：含句读或长度 >= 14 字的引号内容视为他人原话或材料引用，保护。
  // 短黑话（如“赋能”“闭环”）不保护，允许清理规则处理。
  const quoteRe = /“[^”\n]{1,400}”|「[^」\n]{1,400}」|『[^』\n]{1,400}』|‘[^’\n]{1,400}’/g;
  for (const m of text.matchAll(quoteRe)) {
    const full = m[0];
    const inner = full.slice(1, -1);
    if (inner.length >= 14 || /[。！？；]/.test(inner)) {
      add(m.index ?? 0, (m.index ?? 0) + full.length);
    }
  }

  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  return ranges;
}

export function maskProtected(text: string): ShieldResult {
  const ranges = collectProtectedRanges(text);
  const protectedSpans: string[] = [];
  const pieces: string[] = [];
  // 记录每一段拼接产物在原文里的对应关系，最后展开成逐字符偏移表
  const segments: Array<{ kind: 'plain' | 'token'; maskedStart: number; maskedLength: number; origStart: number; origEnd: number }> = [];
  let maskedLength = 0;
  let cursor = 0;

  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i]!;
    const plain = text.slice(cursor, r.start);
    if (plain.length > 0) {
      pieces.push(plain);
      segments.push({ kind: 'plain', maskedStart: maskedLength, maskedLength: plain.length, origStart: cursor, origEnd: r.start });
      maskedLength += plain.length;
    }
    const token = makeToken(i);
    pieces.push(token);
    segments.push({ kind: 'token', maskedStart: maskedLength, maskedLength: token.length, origStart: r.start, origEnd: r.end });
    maskedLength += token.length;
    protectedSpans.push(text.slice(r.start, r.end));
    cursor = r.end;
  }
  const tail = text.slice(cursor);
  if (tail.length > 0) {
    pieces.push(tail);
    segments.push({ kind: 'plain', maskedStart: maskedLength, maskedLength: tail.length, origStart: cursor, origEnd: text.length });
    maskedLength += tail.length;
  }

  const masked = pieces.join('');
  const offsetMap = new Int32Array(masked.length + 1);
  for (const seg of segments) {
    if (seg.kind === 'plain') {
      for (let k = 0; k < seg.maskedLength; k++) {
        offsetMap[seg.maskedStart + k] = seg.origStart + k;
      }
    } else {
      // 占位符内部位置映射到保护区起点；占位符结尾边界（下一个 plain 段首）由下一个 plain 段或结尾兜底写入
      for (let k = 0; k < seg.maskedLength; k++) {
        offsetMap[seg.maskedStart + k] = seg.origStart;
      }
    }
  }
  // 修正：若占位符后紧跟 plain 段，占位符最后一个字符之后的边界位置已经是 plain 段首（origStart = r.end），
  // 上面循环已正确写入。但若两段占位符相邻或占位符在文末，需要把「占位符结束边界」指到保护区末尾 r.end。
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (seg.kind !== 'token') continue;
    const afterIdx = seg.maskedStart + seg.maskedLength;
    const nextSeg = segments[i + 1];
    if (!nextSeg || nextSeg.kind === 'token') {
      offsetMap[afterIdx] = seg.origEnd;
    }
  }
  offsetMap[masked.length] = text.length;

  const toOriginalOffset = (maskedOffset: number): number => {
    const clamped = Math.max(0, Math.min(masked.length, Math.trunc(maskedOffset)));
    return offsetMap[clamped] ?? 0;
  };

  const tokens = ranges.map((_, i) => makeToken(i));

  const restore = (input: string): string => {
    let out = input;
    for (let i = 0; i < tokens.length; i++) {
      // 兼容模型把 ⟦DS0⟧ 写成 ⟦ DS0 ⟧ 或 ⟦DS 0⟧ 的情况
      const loose = new RegExp(`⟦\\s*DS\\s*${i}\\s*⟧`, 'g');
      out = out.replace(loose, () => protectedSpans[i]!);
    }
    return out;
  };

  return { masked, restore, tokens, protectedSpans, toOriginalOffset };
}

export function findMissingTokens(text: string, tokens: string[]): number[] {
  const missing: number[] = [];
  tokens.forEach((t, i) => {
    if (!text.includes(t)) missing.push(i);
  });
  return missing;
}
