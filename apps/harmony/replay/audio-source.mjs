const reference = Buffer.from("IRoIAf+f2au9mEtkodnk1hMUisMjft+gD/H+/1VXTHcvTHfnbj04G7GkvOWKMUWWCQ+DkOBfM8n8teDkuBkzmeBLTCymS4liOJYjT1O09PMZRi6vKflMps1lnpGSkZKRkmrZqxzuuZBw1MlTJUSVMhGFGFRZkyWOMKMKMKMKMKMKP4HxQsjCjCjCjCjCjCo+i6oOjC5XV1dXV37PpMatdXVhv+x+QgAobvzzycrKsCvZaYACvZaYAAAACcVwSHlgAAADvgAAb/3e4ABv/ydYAAAABja5TEhwAAAAN35DigAK+Q0QAG/8j0wAy9QBgqGAShAbhsMlAMhAKi5AH//R5ZUDFRvVFDjWIIgiC0y0y0zS5GiWIISEhISE647MJCQkqEhOuRISEhIV58AFeTTAAAAAPX1iQywAAAAK50gAL9noAAN/+TxAAF97QACu8sABv/I6wAB5ZAAOMgMH", "base64");
const alternate = Buffer.from("IRoIAAf/dfN9qAiCsdGsKDsMmMbhW7f/Xsf/M/yuqlTDLwo2tg2LsbtXsrRsxIJF6SyqMwUaOMGyRDGesyfpTJWdjH+MEhISE4liMhTq+pCaNp6naep3EsRxK5bmp2zWWzWWzWWSkZKRkpGSkZKRkpFt3GQasmLJiyYsmLJiyYsmLJiMKMKMKMKMKiQwud3TIBwokIwowoSE6pCQkJCQkqVuhBW7du3bt26YaYaYaYaBphphuNndX6Bo0qwXQq6urq6ug34AAAAA3fkOjAAAABv/yfRAAHfAAACvWMfhQmHYiFIQDIQG4QDYVEA7DyAAP/8Zu0UZvWAyYvXpnnTs0ZNGccMcKa2dnZ2dnZxhRhRhVLlje44wowowv0+n0+n0eeeeeq9/5/65jVhV1dXV1d/n/kMQAC/tgAAAAAAAAD1/86wAAAAPIAAAAAAAAAeq6B4=", "base64");
const description = Buffer.from("00000064737473640000000000000001000000546d703461000000000000000100000000000000000002001000000000bb800000000000306573647300000000038080801f000000048080801440150006000001f4000001f40005808080021190060102", "hex");

function words(...values) {
  const data = Buffer.alloc(4 * values.length);
  values.forEach((value, index) => data.writeUInt32BE(value, index * 4));
  return data;
}

function box(type, ...payload) {
  return Buffer.concat([words(8 + payload.reduce((n, part) => n + part.length, 0)), Buffer.from(type), ...payload]);
}

function track(frame, seconds) {
  const count = seconds * 48000 / 1024;
  const duration = count * 1024;
  const ftyp = box("ftyp", Buffer.from("mp42"), words(0), Buffer.from("mp41isom"));
  const matrix = words(65536, 0, 0, 0, 65536, 0, 0, 0, 0x40000000);
  const clock = words(0, 0, 0, 48000, duration);
  const mvhd = box("mvhd", clock, words(65536, 16777216, 0, 0), matrix, Buffer.alloc(24), words(2));
  const tkhd = box("tkhd", words(3, 0, 0, 1, 0, duration, 0, 0, 0, 16777216), matrix, words(0, 0));
  const mdhd = box("mdhd", clock, words(0x55c40000));
  const hdlr = box("hdlr", words(0, 0), Buffer.from("soun"), Buffer.alloc(13));
  const dinf = box("dinf", box("dref", words(0, 1), box("url ", words(1))));
  const stbl = box("stbl", description,
    box("stts", words(0, 1, count, 1024)),
    box("stsc", words(0, 1, 1, count, 1)),
    box("stsz", words(0, frame.length, count)),
    box("stco", words(0, 1, ftyp.length + 8)));
  const minf = box("minf", box("smhd", words(0, 0)), dinf, stbl);
  const moov = box("moov", mvhd, box("trak", tkhd, box("mdia", mdhd, hdlr, minf)));
  return Buffer.concat([ftyp, box("mdat", Buffer.alloc(frame.length * count, frame)), moov]);
}

const tracks = new Map([
  ["/short.m4a", track(reference, 8)],
  ["/long.m4a", track(reference, 240)],
  ["/other.m4a", track(alternate, 240)]
]);

export function serveAudio(req, res, firstPcm) {
  const bytes = tracks.get(req.url);
  if (!bytes) return false;
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  const start = Number(range?.[1]);
  const end = Math.min(Number(range?.[2] || bytes.length - 1), bytes.length - 1);
  if (req.method !== "GET" || !range || start > end) {
    res.writeHead(416).end();
    return true;
  }
  res.writeHead(206, {
    "Content-Type": "audio/mp4",
    "Content-Range": `bytes ${start}-${end}/${bytes.length}`,
    "Content-Length": end - start + 1
  });
  const split = 1024 * 1024;
  if (firstPcm && start < split && end >= split) {
    res.write(bytes.subarray(start, split));
    firstPcm.then(() => {
      if (!res.destroyed) res.end(bytes.subarray(split, end + 1));
    });
  } else {
    res.end(bytes.subarray(start, end + 1));
  }
  return true;
}
