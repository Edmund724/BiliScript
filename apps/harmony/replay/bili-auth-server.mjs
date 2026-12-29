import { once } from "node:events";
import { createServer } from "node:http";

const IMG_KEY = "7cd084941338484aae1ad9425b84077c";
const SUB_KEY = "4932caff0ff746eab6f01bf08b70ac45";

const SESS_A = "sessA%2C2026";
const JCT_A = "jctA2026";
const MID_A = "10086";

const SESS_B = "sessB%2C2026";
const JCT_B = "jctB2026";
const MID_B = "20099";

let qrIssueIndex = 0;
const pollCount = new Map();
let faultMode = "normal";
let lateArrival = Promise.withResolvers();
let releaseLate = null;

const stats = {
  qrGenerated: 0,
  qrPolls: 0,
  navOkA: 0,
  navOkB: 0,
  foldersOk: 0,
  favItemsOk: 0,
  watchLaterOk: 0,
  historyOk: 0,
  videoAuthParts: 0,
  videoAnonOk: 0,
  deniedReading: 0,
  expiredReplayed: 0,
  riskReplayed: 0,
  lateHeld: 0,
  lateReleased: 0,
  loginHeld: 0,
  loginReleased: 0,
  anonymousHadCookie: 0,
  cdnHadCookie: 0,
  unexpectedCount: 0
};

function jsonReply(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    Connection: "close",
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

function detectAccount(req) {
  const cookie = String(req.headers["cookie"] || "");
  if (!cookie) return null;
  if (cookie.includes(`SESSDATA=${SESS_A}`) && cookie.includes(`DedeUserID=${MID_A}`)) return "A";
  if (cookie.includes(`SESSDATA=${SESS_B}`) && cookie.includes(`DedeUserID=${MID_B}`)) return "B";
  return "UNKNOWN";
}

function wbiImg() {
  return {
    img_url: `https://i0.hdslb.com/bfs/wbi/${IMG_KEY}.png`,
    sub_url: `https://i0.hdslb.com/bfs/wbi/${SUB_KEY}.png`
  };
}

const server = createServer((req, res) => {
  req.resume();
  const parsed = new URL(req.url || "/", "http://127.0.0.1");
  const path = parsed.pathname;

  if (path === "/_ctrl/mode") {
    faultMode = parsed.searchParams.get("value") || "normal";
    return jsonReply(res, 200, { ok: true, mode: faultMode });
  }
  if (path === "/_ctrl/await-late") {
    return lateArrival.promise.then(() => jsonReply(res, 200, { held: true }));
  }
  if (path === "/_ctrl/release-late") {
    if (!releaseLate) return jsonReply(res, 409, { released: false });
    releaseLate();
    releaseLate = null;
    lateArrival = Promise.withResolvers();
    return jsonReply(res, 200, { released: true });
  }

  if (path === "/x/passport-login/web/qrcode/generate") {
    if (req.headers["cookie"]) stats.anonymousHadCookie++;
    stats.qrGenerated++;
    const keys = ["qr_key_expired", "qr_key_risk", "qr_key_ok_a", "qr_key_ok_b"];
    const key = keys[Math.min(qrIssueIndex++, keys.length - 1)];
    return jsonReply(res, 200, {
      code: 0,
      data: {
        url: `https://passport.bilibili.com/h5-app/passport/login/scan?qrcode_key=${key}`,
        qrcode_key: key
      }
    });
  }

  if (path === "/x/passport-login/web/qrcode/poll") {
    if (req.headers["cookie"]) stats.anonymousHadCookie++;
    stats.qrPolls++;
    const key = parsed.searchParams.get("qrcode_key") || "";
    const step = (pollCount.get(key) || 0) + 1;
    pollCount.set(key, step);
    if (key === "qr_key_expired") {
      const code = step === 1 ? 86101 : step === 2 ? 86090 : 86038;
      return jsonReply(res, 200, { code: 0, data: { code } });
    }
    if (key === "qr_key_risk") {
      return jsonReply(res, 200, { code: 0, status: 2, data: { code: 0 } });
    }
    if (key === "qr_key_ok_a") {
      return jsonReply(
        res,
        200,
        {
          code: 0,
          data: {
            code: 0,
            url: `https://passport.bilibili.com/crossDomain?DedeUserID=${MID_A}&SESSDATA=${SESS_A}&bili_jct=${JCT_A}`
          }
        },
        {
          "Set-Cookie": [
            `SESSDATA=${SESS_A}; Path=/; Domain=.bilibili.com`,
            `DedeUserID=${MID_A}; Path=/; Domain=.bilibili.com`,
            `bili_jct=${JCT_A}; Path=/; Domain=.bilibili.com`
          ]
        }
      );
    }
    if (key === "qr_key_ok_b") {
      return jsonReply(
        res,
        200,
        {
          code: 0,
          data: {
            code: 0,
            url: `https://passport.bilibili.com/crossDomain?DedeUserID=${MID_B}&SESSDATA=${SESS_B}&bili_jct=${JCT_B}`
          }
        },
        {
          "Set-Cookie": [
            `SESSDATA=${SESS_B}; Path=/; Domain=.bilibili.com`,
            `DedeUserID=${MID_B}; Path=/; Domain=.bilibili.com`,
            `bili_jct=${JCT_B}; Path=/; Domain=.bilibili.com`
          ]
        }
      );
    }
    stats.unexpectedCount++;
    return jsonReply(res, 400, { code: -400 });
  }

  if (path === "/x/web-interface/nav") {
    const acc = detectAccount(req);
    if (acc === "A" && faultMode === "expired") {
      stats.expiredReplayed++;
      return jsonReply(res, 200, { code: -101, message: "账号未登录", data: { isLogin: false, wbi_img: wbiImg() } });
    }
    if (acc === "A" && faultMode === "risk") {
      stats.riskReplayed++;
      return jsonReply(res, 412, { code: -412, message: "风控限制" });
    }
    if (acc === "A") {
      stats.navOkA++;
      const profile = {
        code: 0,
        data: { isLogin: true, mid: Number(MID_A), uname: "测试账号A", face: "", wbi_img: wbiImg() }
      };
      if (faultMode === "hold_login") {
        stats.loginHeld++;
        releaseLate = () => {
          stats.loginReleased++;
          jsonReply(res, 200, profile);
        };
        return lateArrival.resolve();
      }
      return jsonReply(res, 200, profile);
    }
    if (acc === "B") {
      stats.navOkB++;
      return jsonReply(res, 200, {
        code: 0,
        data: { isLogin: true, mid: Number(MID_B), uname: "测试账号B", face: "", wbi_img: wbiImg() }
      });
    }
    return jsonReply(res, 200, { code: 0, data: { isLogin: false, wbi_img: wbiImg() } });
  }

  if (path === "/x/v3/fav/folder/created/list-all") {
    const acc = detectAccount(req);
    if (acc === "A" && faultMode === "expired") {
      stats.expiredReplayed++;
      return jsonReply(res, 200, { code: -101, message: "登录已过期" });
    }
    if (acc === "A" && faultMode === "risk") {
      stats.riskReplayed++;
      return jsonReply(res, 200, { code: -352, data: { v_voucher: "voucher_test_1" } });
    }
    if (acc !== "A" && acc !== "B") {
      return jsonReply(res, 200, { code: -101, message: "未登录" });
    }
    stats.foldersOk++;
    const title = acc === "A" ? "账号A收藏夹" : "账号B收藏夹";
    const id = acc === "A" ? 7001 : 7002;
    return jsonReply(res, 200, {
      code: 0,
      data: {
        count: 1,
        list: [{ id, fid: id, title, media_count: 1 }]
      }
    });
  }

  if (path === "/x/v3/fav/folder/collected/list" || path === "/x/space/fav/season/list") {
    const acc = detectAccount(req);
    if (acc !== "A" && acc !== "B") return jsonReply(res, 200, { code: -101 });
    return jsonReply(res, 200, { code: 0, data: { count: 0, list: [], has_more: false } });
  }

  if (path === "/x/v3/fav/resource/list") {
    const acc = detectAccount(req);
    if (acc === "A" && faultMode === "hold_late") {
      stats.lateHeld++;
      releaseLate = () => {
        stats.lateReleased++;
        jsonReply(res, 200, {
          code: 0,
          data: {
            has_more: false,
            info: { media_count: 1 },
            medias: [
              {
                id: 9001,
                bvid: "BV1staleLate01",
                title: "迟到旧账号视频",
                duration: 120,
                upper: { name: "旧账号UP" },
                cover: ""
              }
            ]
          }
        });
      };
      return lateArrival.resolve();
    }
    if (acc !== "A" && acc !== "B") return jsonReply(res, 200, { code: -101 });
    stats.favItemsOk++;
    return jsonReply(res, 200, {
      code: 0,
      data: {
        has_more: false,
        info: { media_count: 1 },
        medias: [
          {
            id: acc === "A" ? 8001 : 8002,
            bvid: acc === "A" ? "BV1authDemo01" : "BV1authDemoB1",
            title: acc === "A" ? "个人库多P视频" : "账号B视频",
            duration: 300,
            upper: { name: acc === "A" ? "演示UP主" : "B号UP主" },
            cover: ""
          }
        ]
      }
    });
  }

  if (path === "/x/v2/history/toview/web") {
    const acc = detectAccount(req);
    if (acc !== "A" && acc !== "B") return jsonReply(res, 200, { code: -101 });
    stats.watchLaterOk++;
    return jsonReply(res, 200, {
      code: 0,
      data: {
        count: 1,
        list: [
          {
            aid: 8003,
            bvid: "BV1authDemo02",
            title: "稍后再看测试视频",
            duration: 210,
            owner: { name: "稍后再看UP" },
            pic: ""
          }
        ]
      }
    });
  }

  if (path === "/x/web-interface/history/cursor") {
    const acc = detectAccount(req);
    if (acc !== "A" && acc !== "B") return jsonReply(res, 200, { code: -101 });
    stats.historyOk++;
    return jsonReply(res, 200, {
      code: 0,
      data: {
        cursor: { max: 0, view_at: 0, business: "archive" },
        list: [
          {
            title: "个人库多P视频",
            author_name: "演示UP主",
            duration: 300,
            progress: 45,
            view_at: 1766995200,
            history: {
              oid: 8001,
              bvid: "BV1authDemo01",
              business: "archive",
              part: "第二讲"
            }
          }
        ]
      }
    });
  }

  if (path === "/x/web-interface/view") {
    const bvid = parsed.searchParams.get("bvid") || "";
    if (bvid === "BV1anonDemo01") {
      if (req.headers["cookie"]) stats.anonymousHadCookie++;
      if (faultMode === "denied") {
        stats.deniedReading++;
        return jsonReply(res, 403, { code: -403, message: "无权访问" });
      }
      return jsonReply(res, 200, {
        code: 0,
        data: {
          bvid: "BV1anonDemo01",
          aid: 99001,
          cid: 990011,
          title: "独立匿名公开视频",
          owner: { name: "公开UP主" },
          pic: "",
          pubdate: 1766995200,
          pages: [{ cid: 990011, page: 1, part: "公开P1", duration: 60 }]
        }
      });
    }
    return jsonReply(res, 200, {
      code: 0,
      data: {
        bvid: "BV1authDemo01",
        aid: 8001,
        cid: 91001,
        title: "个人库多P视频",
        owner: { name: "演示UP主" },
        pic: "",
        pubdate: 1766995200,
        pages: [
          { cid: 91001, page: 1, part: "第一讲", duration: 150 },
          { cid: 91002, page: 2, part: "第二讲", duration: 150 }
        ]
      }
    });
  }

  if (path === "/x/tag/archive/tags" || path === "/x/v2/dm/view") {
    return jsonReply(res, 200, { code: 0, data: [] });
  }

  if (path === "/x/player/wbi/v2" || path === "/x/player/v2") {
    const cid = parsed.searchParams.get("cid") || "";
    const acc = detectAccount(req);
    if (cid === "990011") {
      if (req.headers["cookie"]) stats.anonymousHadCookie++;
      stats.videoAnonOk++;
      return jsonReply(res, 200, {
        code: 0,
        data: {
          subtitle: {
            subtitles: [
              {
                id: 991,
                id_str: "991",
                lan: "zh-CN",
                lan_doc: "中文",
                subtitle_url: "//aisubtitle.hdslb.com/bfs/subtitle/anon-p1.json"
              }
            ]
          }
        }
      });
    }
    if (acc === "A" && faultMode === "risk") {
      stats.riskReplayed++;
      return jsonReply(res, 412, { code: -412, message: "风控限制" });
    }
    if (acc !== "A" && acc !== "B") {
      return jsonReply(res, 200, {
        code: 0,
        data: { need_login_subtitle: true, subtitle: { subtitles: [] } }
      });
    }
    stats.videoAuthParts++;
    const subtitleFile = cid === "91002" ? "auth-p2.json" : "auth-p1.json";
    return jsonReply(res, 200, {
      code: 0,
      data: {
        subtitle: {
          subtitles: [
            {
              id: cid === "91002" ? 912 : 911,
              id_str: cid === "91002" ? "912" : "911",
              lan: "zh-CN",
              lan_doc: "中文",
              subtitle_url: `//aisubtitle.hdslb.com/bfs/subtitle/${subtitleFile}`
            }
          ]
        }
      }
    });
  }

  if (path.startsWith("/bfs/subtitle/")) {
    if (req.headers["cookie"]) stats.cdnHadCookie++;
    const label = path.includes("auth-p2")
      ? "登录态分P2字幕"
      : path.includes("auth-p1")
        ? "登录态分P1字幕"
        : "匿名公开字幕";
    return jsonReply(res, 200, {
      body: [
        { from: 0.0, to: 4.0, content: `${label}-句1` },
        { from: 4.0, to: 8.0, content: `${label}-句2` }
      ]
    });
  }

  stats.unexpectedCount++;
  return jsonReply(res, 404, { error: "unexpected", path });
});

server.listen(0, "127.0.0.1");
await once(server, "listening");
console.log(JSON.stringify({ port: server.address().port }));

process.stdin.once("data", () => {
  const ok =
    stats.unexpectedCount === 0 &&
    stats.anonymousHadCookie === 0 &&
    stats.cdnHadCookie === 0 &&
    stats.qrGenerated >= 4 &&
    stats.foldersOk >= 2 &&
    stats.favItemsOk >= 2 &&
    stats.watchLaterOk >= 1 &&
    stats.historyOk >= 1 &&
    stats.videoAuthParts >= 2 &&
    stats.videoAnonOk >= 1 &&
    stats.deniedReading === 1 &&
    stats.expiredReplayed >= 1 &&
    stats.riskReplayed >= 1 &&
    stats.lateHeld >= 1 &&
    stats.lateReleased >= 1 &&
    stats.loginHeld === 1 &&
    stats.loginReleased === 1;
  console.log(JSON.stringify({ ok, ...stats }));
  process.exitCode = ok ? 0 : 1;
  process.stdin.destroy();
  server.close();
  server.closeAllConnections();
});
