/******************************
脚本功能：GLaDOS 自动签到 + Cookie 自动抓取（单文件版）
Version  : v3.0.0
更新时间：2026-11-23
Platform : Quantumult X / Loon / Surge / Stash

【核心特点：一个文件同时承担「抓 Cookie」和「签到」两件事】
同一个脚本被 rewrite 触发时走抓取分支，被 cron 触发时走签到分支。
判定依据：typeof $request !== "undefined"

【为什么这样设计】
· 只需上传一个 .js，重写规则和定时任务都指向它
· 不存在「抓取脚本和签到脚本版本不一致」的问题
· 抓到的 Cookie 存在同一个 key，签到直接复用

【抓包入口（控制台会主动请求的 API）】
控制台是单页应用，点导航不一定会发请求。以下接口在打开页面时必调：
  /api/user/status          应用启动即拉，最可靠
  /api/user/points          签到页挂载即拉
  /api/user/checkin/challenge
  /api/user/info
打开控制台任意页面即可抓到 Cookie。

【Cookie 抓取通知策略】
每次捕获都通知（不幂等、不限流），方便确认抓取链路是否正常。

【签到协议】
1) GET  /api/user/checkin/challenge  -> nonce
2) proof = SHA256(nonce + ".glados-observe-v1")
3) 等 >= 2500ms
4) POST /api/user/checkin {token, nonce, proof, tsState}

【返回码】
  code 0  无 reason          签到成功（repeated:true 表示今日已签）
  code 1  含 "Tomorrow"      今日已签（不是失败！）
  code 0  reason turnstile   需 Cloudflare 人机验证
  code 4  reason device-mismatch  账号绑定设备不符
  code -2                    未登录 / Cookie 失效

【部署步骤】
1. QX 开启 MITM，安装并信任证书
2. 把本文件上传到 GitHub 的 js/ 目录
3. 把下面 [rewrite_local] 和 [task_local] 里的 URL 换成你的实际地址
4. QX → 配置 → 引用/编辑，加入这两条
5. 重新载入配置
6. Safari 打开 glados.cloud 控制台，收到「Cookie 已捕获」即成功
7. 每天定时自动签到

[rewrite_local]
^https?://(glados\.cloud|glados\.rocks|glados\.one|glados\.vip|glados\.network|glados\.space)/(api/user/(status|points|info|checkin|checkin/challenge))(\?.*)?$ url script-request-header https://raw.githubusercontent.com/wenye618/qx/main/js/glados_checkin.js

[task_local]
5 0 * * * https://raw.githubusercontent.com/wenye618/qx/main/js/glados_checkin.js, tag=GLaDOS 签到, enabled=true

[MITM]
hostname = %APPEND% glados.cloud, glados.rocks, glados.one, glados.vip, glados.network, glados.space
*******************************/

// ============================================================
// 用户配置
// ============================================================
var CFG = {
  // 留空 = 用抓到的 Cookie；也可手动填死
  manualCookie: "",

  host: "https://glados.cloud",

  ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) " +
      "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",

  salt: "glados-observe-v1",
  minDelayMs: 2600,
  timeoutMs: 20000,

  retries: 2,
  retryGapMs: 20000,

  // 每次捕获都通知（按需求：不限流）
  notifyEveryCapture: true,

  // 签到成功/失败都通知
  notifyCheckin: true
};

// ============================================================
// 存储 key
// ============================================================
var K_SESSION = "glados_session";   // 完整 headers JSON
var K_COOKIE = "glados_cookie";     // 仅 Cookie 字符串
var K_META = "glados_meta";         // 元信息
var K_COUNT = "glados_capture_count";

// 抓取时保留的请求头
var KEEP_HEADERS = [
  "cookie", "authorization", "extra-data", "user-agent",
  "accept", "accept-language", "content-type", "origin", "referer"
];

// ============================================================
// 三端适配
// ============================================================
var isQX = typeof $task !== "undefined";
var isLoon = typeof $loon !== "undefined";
var isSurge = typeof $httpClient !== "undefined" && !isLoon;

function storeGet(key) {
  try {
    if (isQX) return $prefs.valueForKey(key);
    return $persistentStore.read(key);
  } catch (e) { return null; }
}

function storeSet(key, val) {
  try {
    if (isQX) { $prefs.setValueForKey(val, key); return true; }
    $persistentStore.write(val, key); return true;
  } catch (e) { return false; }
}

function notify(title, sub, body) {
  try {
    if (isQX) { $notify(title, sub, body, {}); return; }
    $notification.post(title, sub, body, {});
  } catch (e) {}
}

function finish(obj) {
  try {
    if (typeof $done !== "undefined") $done(obj || {});
  } catch (e) {}
}

function httpFetch(opts) {
  if (isQX) return $task.fetch(opts);
  return new Promise(function (resolve, reject) {
    var method = (opts.method || "GET").toUpperCase();
    var handler = function (err, resp, data) {
      if (err) reject(new Error(String(err)));
      else resolve({ statusCode: resp.statusCode, headers: resp.headers, body: data });
    };
    if (method === "POST") $httpClient.post(opts, handler);
    else $httpClient.get(opts, handler);
  });
}

function sleep(ms) {
  return new Promise(function (r) { setTimeout(r, ms); });
}

function pickHeader(headers, name) {
  var lower = name.toLowerCase();
  for (var k in headers) {
    if (!Object.prototype.hasOwnProperty.call(headers, k)) continue;
    if (String(k).toLowerCase() === lower) return headers[k];
  }
  return null;
}

// ============================================================
// SHA-256（纯 JS，QX 无 crypto.subtle）
// 已与 Python hashlib 逐位比对验证
// ============================================================
var SHA256 = (function () {
  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function utf8Bytes(str) {
    var out = [], i, c, c2, cp;
    for (i = 0; i < str.length; i++) {
      c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        c2 = str.charCodeAt(i + 1);
        if (c2 >= 0xdc00 && c2 <= 0xdfff) {
          cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
          i++;
          out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63),
                   0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
        } else {
          out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        }
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      }
    }
    return out;
  }

  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  return function sha256Hex(message) {
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
             0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var bytes = utf8Bytes(String(message));
    var len = bytes.length;
    var bitLo = (len * 8) >>> 0;
    var bitHi = Math.floor(len * 8 / 0x100000000) >>> 0;

    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    bytes.push((bitHi >>> 24) & 255, (bitHi >>> 16) & 255, (bitHi >>> 8) & 255, bitHi & 255);
    bytes.push((bitLo >>> 24) & 255, (bitLo >>> 16) & 255, (bitLo >>> 8) & 255, bitLo & 255);

    var w = new Array(64);
    for (var off = 0; off < bytes.length; off += 64) {
      var i;
      for (i = 0; i < 16; i++) {
        w[i] = (bytes[off + i * 4] << 24) | (bytes[off + i * 4 + 1] << 16) |
               (bytes[off + i * 4 + 2] << 8) | bytes[off + i * 4 + 3];
      }
      for (i = 16; i < 64; i++) {
        var s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        var s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }

      var a = H[0], b = H[1], c = H[2], d = H[3];
      var e = H[4], f = H[5], g = H[6], h = H[7];

      for (i = 0; i < 64; i++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ ((~e) & g);
        var t1 = (h + S1 + ch + K[i] + w[i]) | 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) | 0;

        h = g; g = f; f = e; e = (d + t1) | 0;
        d = c; c = b; b = a; a = (t1 + t2) | 0;
      }

      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0;
      H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0;
      H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }

    var hex = "";
    for (var k = 0; k < 8; k++) {
      hex += ("00000000" + (H[k] >>> 0).toString(16)).slice(-8);
    }
    return hex;
  };
})();

// ============================================================
// 分支 A：被 rewrite 触发 → 抓 Cookie
// ============================================================
var hasRequest = (typeof $request !== "undefined") && $request && $request.url;

if (hasRequest) {
  var url = $request.url || "";
  var headers = $request.headers || {};

  var count = parseInt(storeGet(K_COUNT) || "0", 10) + 1;
  storeSet(K_COUNT, String(count));

  var ck = pickHeader(headers, "cookie") || "";

  if (ck && ck.length >= 8) {
    // 只保留需要的头
    var keep = {};
    for (var hk in headers) {
      if (!Object.prototype.hasOwnProperty.call(headers, hk)) continue;
      var lk = String(hk).toLowerCase();
      for (var j = 0; j < KEEP_HEADERS.length; j++) {
        if (lk === KEEP_HEADERS[j]) { keep[hk] = headers[hk]; break; }
      }
    }

    var prev = storeGet(K_COOKIE) || "";
    storeSet(K_SESSION, JSON.stringify(keep));
    storeSet(K_COOKIE, ck);
    storeSet(K_META, JSON.stringify({
      savedAt: new Date().toISOString(),
      url: url,
      cookieLen: ck.length,
      headerCount: Object.keys(keep).length,
      count: count
    }));

    // 每次捕获都通知（不限流）
    if (CFG.notifyEveryCapture) {
      var names = ck.split(";").map(function (p) {
        var i = p.indexOf("=");
        return (i > 0 ? p.slice(0, i) : p).trim();
      }).filter(Boolean);

      var extra = [];
      for (var n in keep) {
        if (Object.prototype.hasOwnProperty.call(keep, n) &&
            String(n).toLowerCase() !== "cookie") extra.push(n);
      }

      notify(
        "GLaDOS Cookie 已捕获",
        (prev === ck ? "内容未变" : (prev ? "已更新" : "首次获取")) +
        " · 第 " + count + " 次",
        "Cookie: " + ck.length + " 字符\n" +
        "名称: " + names.join(", ") + "\n" +
        "附带: " + (extra.join(", ") || "无") + "\n" +
        "来源: " + url.replace(/^https?:\/\/[^/]+/, "")
      );
    }
  } else {
    // 规则触发了但没有 Cookie —— 重要诊断信息
    if (CFG.notifyEveryCapture) {
      notify(
        "GLaDOS 规则已触发",
        "但请求无 Cookie · 第 " + count + " 次",
        "来源: " + url.replace(/^https?:\/\/[^/]+/, "") + "\n" +
        "说明 rewrite 生效了，但请求头没有 Cookie。\n" +
        "请在 Safari 里登录 glados.cloud。"
      );
    }
  }

  finish({});
  return;
}

// ============================================================
// 分支 B：被 cron 触发 → 签到
// ============================================================

function getSession() {
  // 1) 手动填的优先
  if (CFG.manualCookie && CFG.manualCookie.trim()) return null;

  // 2) 抓到的完整 headers
  try {
    var raw = storeGet(K_SESSION);
    if (raw) {
      var h = JSON.parse(raw);
      if (h && typeof h === "object") return h;
    }
  } catch (e) {}
  return null;
}

function getCookie() {
  if (CFG.manualCookie && CFG.manualCookie.trim()) return CFG.manualCookie.trim();

  // 优先从 session 里取，保证 Cookie 与 Authorization 同源
  var sess = getSession();
  if (sess) {
    var c = pickHeader(sess, "cookie");
    if (c) return String(c).trim();
  }

  var own = storeGet(K_COOKIE) || "";
  return String(own).trim();
}

function buildHeaders(cookie) {
  var h = {
    "Cookie": cookie,
    "User-Agent": CFG.ua,
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "Referer": CFG.host + "/console/checkin",
    "Origin": CFG.host,
    "Content-Type": "application/json"
  };

  var sess = getSession();
  if (sess) {
    var skip = ["host", "content-length", "connection", "accept-encoding"];
    for (var k in sess) {
      if (!Object.prototype.hasOwnProperty.call(sess, k)) continue;
      if (skip.indexOf(String(k).toLowerCase()) >= 0) continue;
      h[k] = sess[k];
    }
    // Cookie 以实际使用的为准
    for (var k2 in h) {
      if (Object.prototype.hasOwnProperty.call(h, k2) &&
          String(k2).toLowerCase() === "cookie") {
        h[k2] = cookie;
      }
    }
    if (!h["Cookie"] && !h["cookie"]) h["Cookie"] = cookie;
  }

  return h;
}

function fmtNum(v) {
  var n = Number(v) || 0;
  return n % 1 ? n.toFixed(1) : String(n);
}

function fmtBreakdown(res) {
  var b = res.breakdown;
  if (!b || typeof b !== "object") return "";
  var parts = [];
  if (b.base != null) parts.push("基础" + fmtNum(b.base));
  if (Number(b.level) > 0) parts.push("套餐+" + fmtNum(b.level));
  if (Number(b.streak) > 0) parts.push("连续+" + fmtNum(b.streak));
  if (Number(b.cable) > 0) parts.push("线路+" + fmtNum(b.cable));
  if (Number(b.lucky) > 0) parts.push("幸运+" + fmtNum(b.lucky));
  if (Number(b.site) > 0) parts.push("站点+" + fmtNum(b.site));
  if (Number(b.exitIp) > 0) parts.push("节点出口+" + fmtNum(b.exitIp));
  if (!parts.length) return "";
  var s = parts.join(" ");
  if (Number(b.freeCap) > 0) {
    s += "\n免费账号单次上限 " + fmtNum(b.freeCap) + " 分，任意付费可解除";
  }
  return s;
}

function fmtPoints(res) {
  var pts = (res.points != null) ? res.points : "?";
  var s = "积分 " + pts;
  if (res.streak != null) s += "，连续 " + res.streak + " 天";
  if (res.message) s += "（" + res.message + "）";
  return s;
}

function parseJSON(text, tag) {
  try { return JSON.parse(text); }
  catch (e) { throw new Error(tag + " 返回非 JSON: " + String(text).slice(0, 100)); }
}

function doCheckin(attemptNo) {
  var cookie = getCookie();

  if (!cookie) {
    notify("GLaDOS 签到", "未配置 Cookie",
      "存储里没有抓到 Cookie。\n" +
      "请用 Safari 打开 glados.cloud 控制台一次，\n" +
      "等收到「Cookie 已捕获」通知后再试。");
    return Promise.resolve({ ok: false, fatal: true });
  }

  var hdrs = buildHeaders(cookie);

  return httpFetch({
    url: CFG.host + "/api/user/checkin/challenge",
    method: "GET",
    headers: hdrs,
    timeout: CFG.timeoutMs
  }).then(function (r) {
    var ch = parseJSON(r.body, "challenge");
    if (ch.code !== 0) {
      var err = new Error("challenge 失败 code=" + ch.code + " msg=" + (ch.message || ""));
      err.code = ch.code;
      throw err;
    }

    var startedAt = Date.now();
    var proof = SHA256(ch.nonce + "." + CFG.salt);
    if (!proof) throw new Error("SHA256 计算失败");

    var tsState = ch.turnstile ? "timeout" : "off";
    var wait = Math.max(0, CFG.minDelayMs - (Date.now() - startedAt));

    return sleep(wait).then(function () {
      return httpFetch({
        url: CFG.host + "/api/user/checkin",
        method: "POST",
        headers: hdrs,
        body: JSON.stringify({
          token: "glados.cloud",
          nonce: ch.nonce,
          proof: proof,
          tsState: tsState
        }),
        timeout: CFG.timeoutMs
      });
    }).then(function (r2) {
      var res = parseJSON(r2.body, "checkin");
      return { res: res, ch: ch };
    });
  }).then(function (o) {
    var res = o.res, ch = o.ch;

    // code=1 + Tomorrow = 今日已签（不是失败）
    if (res.code === 1 && /Tomorrow/i.test(String(res.message || ""))) {
      var d1 = fmtBreakdown(res);
      notify("GLaDOS 今日已签",
        "今天已经签过了，明天再来" +
        (d1 ? "\n" + d1 : ""));
      return { ok: true, duplicate: true, res: res };
    }

    // 成功
    if (res.code === 0 && res.reason !== "turnstile") {
      var d = fmtBreakdown(res);
      if (res.repeated) {
        notify("GLaDOS 今日已签", fmtPoints(res) + (d ? "\n" + d : ""));
      } else {
        notify("GLaDOS 签到成功",
          "✔ " + fmtPoints(res) + (d ? "\n" + d : "") +
          "\nIP: " + (ch.ip || "?"));
      }
      return { ok: true, res: res };
    }

    // 需要人机验证
    if (res.code === 0 && res.reason === "turnstile") {
      notify("GLaDOS 签到失败",
        "需要 Cloudflare 人机验证\n请在 Safari 打开签到页手动点一次");
      return { ok: false, fatal: true };
    }

    // 设备不一致
    if (res.code === 4 && res.reason === "device-mismatch") {
      notify("GLaDOS 签到失败",
        "设备不一致\n登录端 " + (res.loginDevice || "?") +
        " / 当前 " + (res.currentDevice || "?") +
        "\n请在 Safari 重新登录 glados.cloud");
      return { ok: false, fatal: true };
    }

    // 未登录
    if (res.code === -2) {
      notify("GLaDOS 签到失败",
        "Cookie 失效\n请用 Safari 重新登录 glados.cloud");
      return { ok: false, fatal: true };
    }

    throw new Error("checkin code=" + res.code +
      " reason=" + (res.reason || "-") + " msg=" + (res.message || "-"));

  }).catch(function (e) {
    var msg = (e && e.message) ? e.message : String(e);

    if (/Tomorrow/i.test(msg)) {
      notify("GLaDOS 今日已签", "今天已经签过了，明天再来");
      return { ok: true, duplicate: true };
    }

    if (e && e.code === -2) {
      notify("GLaDOS 签到失败",
        "Cookie 失效\n请用 Safari 重新登录 glados.cloud");
      return { ok: false, fatal: true };
    }

    if (attemptNo <= CFG.retries) {
      return sleep(CFG.retryGapMs).then(function () {
        return doCheckin(attemptNo + 1);
      });
    }

    notify("GLaDOS 签到失败", "重试 " + CFG.retries + " 次仍未成功\n" + msg);
    return { ok: false };
  });
}

// ============================================================
// 入口
// ============================================================
doCheckin(1).then(function () {
  finish({});
}).catch(function () {
  finish({});
});
