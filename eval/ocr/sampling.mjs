import { decode, detect, raster, recognize, threads, video } from "./tiny.mjs";

const now = () => performance.now();
const han = text => (text.match(/[\u3400-\u9fff]/g) || []).join("");
const median = values => {
  const sorted = [...values].sort((a,b) => a-b);
  const mid = Math.floor(sorted.length/2);
  return (sorted[mid] + sorted[sorted.length-1-mid])/2;
};
const full = {top:0, rows:352};

function locate(samples, checked) {
  const seen = samples.flatMap(({lines}, i) => lines.map(({box, text}) => ({
    i, text:han(text), x:box.x+box.w/2, y:box.cy, h:box.h, w:box.w
  }))).filter(a => a.text.length >= 3);
  // A persistent label can otherwise outvote intermittent dialogue.
  const votes = seen.filter(a => seen.filter(b =>
    a.text === b.text && Math.abs(a.x-b.x) < a.h && Math.abs(a.y-b.y) < a.h/2
  ).length < samples.length/2);
  if (!votes.length) {
    const evidence = samples.some(s => s.lines.some(a => han(a.text).length));
    return {status:evidence ? "uncertain" : "miss"};
  }
  const candidates = votes.map(seed => {
    const near = votes.filter(a =>
      Math.abs(a.y-seed.y) <= seed.h*1.6 && Math.abs(a.x-seed.x) <= seed.h*2.5 &&
      a.h >= seed.h*.6 && a.h <= seed.h*1.65);
    const times = new Set(near.map(a => a.i));
    const texts = new Set([...times].map(i => near.filter(a => a.i === i).map(a => a.text).join("")));
    const count = times.size;
    const span = Math.max(...times) - Math.min(...times);
    const score = texts.size + Math.min(count, texts.size*2)/3 + span / samples.length;
    return {near, score, count, span, distinct:texts.size};
  }).sort((a,b) => b.score-a.score);
  const {near, score, count, span, distinct} = candidates[0];
  const evidence = {count, span, distinct};
  if (count < 3 || distinct < 3 || span < samples.length/4) {
    return {status:"uncertain", ...evidence};
  }
  const h = median(near.map(a => a.h));
  const x = median(near.map(a => a.x));
  const y = median(near.map(a => a.y));
  const rival = candidates.some(c => {
    if (c.distinct < 3 || Math.abs(median(c.near.map(a => a.y))-y) <= h*2.5) return false;
    const disjoint = c.near.at(-1).i < near[0].i || near.at(-1).i < c.near[0].i;
    return c.score >= score*.85 || (checked && disjoint);
  });
  if (rival) return {status:"uncertain", ...evidence};
  // Keep convolution stride aligned to the original image, with context on both sides.
  const top = Math.max(0, Math.floor((y-2.5*h)/32)*32);
  const end = Math.min(352, Math.ceil((y+2.5*h)/32)*32);
  const left = Math.max(0, Math.round(x-median(near.map(a => a.w))*.65));
  const right = Math.min(640, Math.round(2*x-left));
  const start = Math.max(top, Math.floor(Math.min(...near.map(a => a.y))-.55*h));
  const stop = Math.min(end, Math.ceil(Math.max(...near.map(a => a.y))+.55*h));
  return {status:"hit", ...evidence, top, rows:end-top, x, y, h, left, right, start, stop};
}

async function edges(frame, {left,right,start,stop}) {
  if (!["I420","NV12"].includes(frame.format)) throw new Error("不支持的亮度平面 " + frame.format);
  // 4:2:0 requires an even crop origin. Only the first plane contributes to the mask.
  const {width,height,x,y} = frame.visibleRect;
  const rect = {x:(x+left*width/640)&~1, y:(y+start*height/352)&~1,
    width:Math.floor((right-left)*width/640)&~1, height:Math.floor((stop-start)*height/352)&~1};
  const luma = new Uint8Array(frame.allocationSize({rect}));
  const [{offset,stride}] = await frame.copyTo(luma,{rect});
  const step = Math.max(1, Math.round(width/640));
  const mask = new Uint8Array(Math.ceil(rect.width/step)*Math.ceil(rect.height/step));
  let j = 0;
  for (let r=step;r<rect.height-step;r+=step) {
    for (let c=step;c<rect.width-step;c+=step) {
      const i = offset+r*stride+c;
      mask[j++] = Math.abs(luma[i-step]-luma[i+step]) > 70 ||
                  Math.abs(luma[i-step*stride]-luma[i+step*stride]) > 70;
    }
  }
  return mask;
}

function difference(a,b) {
  let changed = 0, total = 0;
  for (let i=0;i<a.length;i++) {
    changed += a[i]^b[i];
    total += a[i]+b[i];
  }
  return changed / Math.max(total, a.length*.04);
}

export async function run({key, mode}) {
  const source = await video(key);
  const baseline = mode === "full";
  const checked = mode === "checked";
  const dynamic = mode === "adaptive" || checked;
  const n = source.info.frames;
  const probes = Array.from({length:12},(_,j) => Math.floor(n*(j+.5)/12)*250000);
  const stats = {detections:0, recognitions:0, probeMs:0, edgeMs:0};
  async function read(frame, area, bounds) {
    const canvas = raster(frame);
    const boxes = await detect(canvas,bounds.top,bounds.rows,baseline,checked && area !== full);
    stats.detections++;
    const lines = [];
    for (const box of boxes) {
      if (area !== full && (Math.abs(box.cy-area.y) > 1.9*area.h ||
          Math.abs(box.x+box.w/2-area.x) > 3.5*area.h)) continue;
      const result = await recognize(canvas,box);
      stats.recognitions++;
      // Check a narrower, centered crop only when a side label may have joined the line.
      if (area !== full && Math.abs(box.x+box.w/2-area.x) > area.h &&
          han(result.text).length >= 3 && /[a-z]{3}/i.test(result.text)) {
        const radius = Math.min(area.x-box.x, box.x+box.w-area.x) + .2*area.h;
        if (radius > 1.5*area.h) {
          const centered = {...box,x:Math.round(area.x-radius),w:Math.round(2*radius)};
          const check = await recognize(canvas,centered);
          stats.recognitions++;
          if (han(check.text) === han(result.text) && check.score >= .9 && check.text.length < result.text.length) {
            lines.push({box:centered,...check});
            continue;
          }
        }
      }
      lines.push({box,...result});
    }
    return lines;
  }
  const start = now();
  const samples = [];
  if (!baseline) {
    await decode(source, probes, async frame => {
      samples.push({t:frame.timestamp, lines:await read(frame, full, full)});
    });
  }
  const area = baseline ? full : locate(samples, checked);
  if (!baseline) stats.probeMs = now()-start;
  const ticks = [];
  if (baseline || area.status === "hit") {
    const period = dynamic ? 125000 : 250000;
    const targets = Array.from({length:n*250000/period},(_,i) => i*period);
    let anchor, last, confirm = false;
    await decode(source, targets, async (frame,i) => {
      const t = frame.timestamp;
      const tick = {t};
      ticks.push(tick);
      if (dynamic) {
        const before = now();
        const mask = await edges(frame,area);
        const change = anchor ? difference(mask,anchor) : 1;
        stats.edgeMs += now()-before;
        tick.change = Number(change.toFixed(3));
        const delay = t-last;
        if (change >= .18) {
          tick.reason = "change";
          confirm = true;
        } else if (confirm && delay >= 220000) {
          tick.reason = "confirm";
          confirm = false;
        } else if (delay >= 950000 || i === targets.length-1) {
          tick.reason = "refresh";
        } else {
          return;
        }
        anchor = mask;
        last = t;
      }
      tick.lines = await read(frame,area,area);
      if (checked) {
        const usable = lines => lines.filter(a => han(a.text).length >= 2);
        const hits = usable(tick.lines);
        const weak = hits.some(a => a.score < .9);
        if (weak || (!hits.length && tick.reason === "change")) {
          const retry = usable(await read(frame,area,full));
          tick.retry = retry.length;
          if (retry.length && retry.length >= hits.length &&
              retry.every(a => a.score >= .9)) tick.lines = retry;
        }
      }
    });
  }
  stats.elapsedMs = now()-start;
  return {key,mode,threads,area,samples,stats,ticks};
}
