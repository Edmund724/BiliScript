import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";

const timing = /^(\d{1,3}:[0-5]\d:[0-5]\d[,.]\d{3})\s*-->\s*(\d{1,3}:[0-5]\d:[0-5]\d[,.]\d{3})$/;

function seconds(stamp: string): number {
  const [h, m, s, ms] = stamp.split(/[:,.]/);
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;
}

export function parseSrt(text: string): SubtitleBodyItem[] {
  const blocks = text.trim().replace(/\r\n?/g, "\n").split(/\n(?:[ \t]*\n)+/);
  return blocks.map((block, index) => {
    const lines = block.split("\n");
    if (/^\d+$/.test(lines[0]?.trim() ?? "")) lines.shift();
    const match = timing.exec(lines.shift()?.trim() ?? "");
    const content = lines.join("\n").trim();
    if (!match?.[1] || !match[2] || !content || lines.some(line => timing.test(line.trim()))) {
      throw new Error("SRT 第 " + (index + 1) + " 段格式有误，请检查时间码、正文和段间空行。");
    }
    const from = seconds(match[1]);
    const to = seconds(match[2]);
    if (to <= from) throw new Error("SRT 第 " + (index + 1) + " 段结束时间须晚于开始时间。");
    return { from, to, content };
  });
}
