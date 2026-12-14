/*
 * 华住会 每日签到 · Quantumult X 优化版 v2.0
 * ============================================================
 * 【病灶一】误报成功（已实测复现）
 *   网关在未登录/令牌失效时返回 HTTP 401，但 body 里 code 仍是 200：
 *     {"businessCode":"1003","code":200,"message":"","responseDes":"未登录"}
 *   原版判定 `obj.code === 0 || obj.code === 200 || ...` 必然命中 → 播报「签到成功 🎉」。
 *   本版改为先判 HTTP 状态 + businessCode/responseDes，再判 code。
 *
 * 【病灶二】"账号有风险" 的真正成因
 *   原版保存凭证时只硬编码 5 个头（Cookie/UA/Client-Platform/Origin/Referer），
 *   且每次任务直接 GET /game/sign_in，中间不碰任何页面接口 —— 这是最典型的机器特征。
 *   真实 H5 签到页（cdn.huazhu.com/hzapp-signinfe/）会先加载 sign_header、任务 Banner、
 *   游戏信息等接口再点签到；风控（腾讯 SaaS + 极验）比对的就是这个行为序列。
 *   本版签到前按真实页面顺序预热 warmupPaths，并在接口间与签到前加随机停顿。
 *
 * 【病灶三】固定整点触发
 *   原版 cron `0 9 * * *` 每天同一秒直打签到接口。本版加 0~90s 随机错峰（jitterMaxSec）。
 *
 * 【病灶四】区域/网络
 *   签到域名走代理节点＝机房 IP，是腾讯风控的高危特征。
 *   本版文档与 conf 里显式给出 DOMAIN,appgw.huazhu.com,DIRECT，必须直连。
 *
 * 【病灶五】状态码与容错缺失
 *   原版不识别 5004（今日已签）、不重试 429/5xx、不读下发的新 userToken、
 *   不支持多账号、风控返回 code 9000 时只说"状态未知"。
 *
 * 【病灶六】Env 框架死代码
 *   原版 Env 塞满了 BoxJs / Node / Surge / Loon 四端兼容：got、tough-cookie、
 *   lodash_get/set、runScript、getScript、loaddata、writedata、time()、toObj/toStr…
 *   在 QX 里 100% 不执行。本版只保留 QX 必需路径，并彻底不用 Object.assign
 *   （全部逐字段赋值），从根上避免底层 Object.assign 相关崩溃。
 *
 * ------------------------------------------------------------
 * [rewrite_local]
 * ^https:\/\/appgw\.huazhu\.com\/game\/sign_in(\?.*)?$ url script-request-header https://raw.githubusercontent.com/wenye618/qx/main/js/hzh.js
 *
 * [task_local]
 * 0 9 * * * https://raw.githubusercontent.com/wenye618/qx/main/js/hzh.js, tag=华住会签到, img-url=https://raw.githubusercontent.com/Koolson/Qure/master/IconSet/mini/Hotel.png
 *
 * [mitm]
 * hostname = appgw.huazhu.com
 *
 * [filter_local]  ← 重要：签到域名必须直连，走代理节点 = 机房 IP = 必被风控
 * DOMAIN,appgw.huazhu.com,DIRECT
 * DOMAIN,cdn.huazhu.com,DIRECT
 * ------------------------------------------------------------
 * 可选调参（QX「存储」里写入 key = huazhu_cfg，值为 JSON）：
 *   {"jitterMaxSec":90,"humanize":true,"retryTimes":3,"notifyOn":"all"}
 * 全量参数见 DEFAULT_CFG。
 */

const NAME = "华住会签到";
const KEY_ACCOUNTS = "huazhu_accounts_v2"; // 新：多账号数组
const KEY_LEGACY = "huazhu_header";        // 旧：原版单账号 headers（自动迁移）
const KEY_TOKEN = "huazhu_token";          // 手动令牌：免抓包逃生通道，多账号用 & 或换行
const KEY_CFG = "huazhu_cfg";              // 可选运行时配置

const DEFAULT_CFG = {
  api: "https://appgw.huazhu.com",
  origin: "https://cdn.huazhu.com",
  referer: "https://cdn.huazhu.com/hzapp-signinfe/",
  accept: "application/json, text/plain, */*",
  acceptLanguage: "zh-CN,zh;q=0.9",
  // 兜底 UA：仅在抓包没拿到 UA（免抓包 token 模式）时使用
  ua: "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/114 Mobile Safari/537.36",

  // 拟人化：签到前先"打开签到页"
  humanize: true,
  warmupPaths: ["/game/sign_header", "/task/api/getTaskBanner", "/game/game/info"],
  warmupGapMs: [400, 1300],     // 预热接口之间的间隔
  preSignDelayMs: [2000, 5000], // 预热完到真正点签到之间的"阅读时间"

  // 错峰
  jitterMaxSec: 90,   // 任务开始随机延迟 0~N 秒；0 = 关闭
  gapMinMs: 1500,     // 多账号之间的间隔
  gapMaxMs: 4000,

  // 容错
  retryTimes: 3,
  retryDelaySec: 60,
  retryCodes: [429, 500, 502, 503, 504],

  notifyOn: "all", // all | success | fail
  maxAccounts: 10,

  // 命中风控后自动冷却的天数；0 = 不冷却（不推荐）
  riskCooldownDays: 7
};

/* ============================ 精简 Env（仅保留 QX 必需） ============================ */

class Env {
  constructor(name) {
    this.name = name;
    this.startTime = Date.now();
    this.logSeparator = "\n";
    this.isMute = false;
    this.dataFile = "huazhu_box.dat";
    this.log("🔔 " + this.name + " 开始");
  }

  isQuanX() { return typeof $task !== "undefined"; }
  isSurge() { return typeof $httpClient !== "undefined" && typeof $loon === "undefined"; }
  isLoon() { return typeof $loon !== "undefined"; }
  isNode() { return typeof module !== "undefined" && !!module.exports && typeof process !== "undefined"; }

  /* --- 存储 --- */
  getval(key) {
    if (this.isQuanX()) return $prefs.valueForKey(key);
    if (this.isSurge() || this.isLoon()) return $persistentStore.read(key);
    if (this.isNode()) {
      const d = this._load();
      return d[key] === undefined ? null : d[key];
    }
    return null;
  }

  setval(value, key) {
    if (this.isQuanX()) { $prefs.setValueForKey(value, key); return true; }
    if (this.isSurge() || this.isLoon()) { $persistentStore.write(value, key); return true; }
    if (this.isNode()) {
      const d = this._load();
      d[key] = value;
      this._save(d);
      return true;
    }
    return false;
  }

  getjson(key, fallback) {
    const v = this.getval(key);
    if (v === null || v === undefined || v === "") return fallback;
    if (typeof v === "object") return v;
    try { return JSON.parse(v); } catch (e) { return fallback; }
  }

  setjson(value, key) {
    try { return this.setval(JSON.stringify(value), key); } catch (e) { return false; }
  }

  /* --- 网络 --- */
  fetch(options) {
    const opts = typeof options === "string" ? { url: options } : options;
    if (this.isQuanX()) {
      return $task.fetch(opts).then(function (r) {
        return { statusCode: r.statusCode || r.status || 0, headers: r.headers || {}, body: r.body || "" };
      });
    }
    if (this.isSurge() || this.isLoon()) {
      return new Promise(function (resolve, reject) {
        const cb = function (err, resp, body) {
          if (err) return reject(new Error(typeof err === "string" ? err : JSON.stringify(err)));
          resolve({
            statusCode: (resp && (resp.status || resp.statusCode)) || 0,
            headers: (resp && resp.headers) || {},
            body: body || (resp && resp.body) || ""
          });
        };
        if (String(opts.method || "GET").toUpperCase() === "POST") $httpClient.post(opts, cb);
        else $httpClient.get(opts, cb);
      });
    }
    if (this.isNode()) return this._nodeRequest(opts);
    return Promise.reject(new Error("不支持的运行环境"));
  }

  get(options) {
    const opts = {};
    for (const k in options) opts[k] = options[k];
    opts.method = "GET";
    return this.fetch(opts);
  }

  post(options) {
    const opts = {};
    for (const k in options) opts[k] = options[k];
    opts.method = "POST";
    return this.fetch(opts);
  }

  _nodeRequest(opts) {
    return new Promise(function (resolve, reject) {
      const u = new URL(opts.url);
      const lib = u.protocol === "http:" ? require("http") : require("https");
      const req = lib.request(
        {
          hostname: u.hostname,
          port: u.port || (u.protocol === "http:" ? 80 : 443),
          path: u.pathname + (u.search || ""),
          method: opts.method || "GET",
          headers: opts.headers || {}
        },
        function (res) {
          let buf = "";
          res.setEncoding("utf8");
          res.on("data", function (c) { buf += c; });
          res.on("end", function () {
            resolve({ statusCode: res.statusCode, headers: res.headers || {}, body: buf });
          });
        }
      );
      req.on("error", reject);
      if (opts.body) req.write(opts.body);
      req.end();
    });
  }

  /* --- 通知 / 日志 --- */
  log() {
    const args = Array.prototype.slice.call(arguments);
    console.log(args.join(this.logSeparator));
  }

  logErr(e) {
    console.log("❗️ " + this.name + " 错误：" + String((e && e.stack) || e));
  }

  msg(title, subtitle, body) {
    const t = title || this.name;
    const s = subtitle || "";
    const b = body || "";
    if (!this.isMute) {
      if (this.isQuanX()) $notify(t, s, b);
      else if (this.isSurge() || this.isLoon()) $notification.post(t, s, b);
    }
    console.log("📣 " + t + (s ? " | " + s : "") + (b ? "\n" + b : ""));
  }

  wait(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  done(value) {
    const cost = ((Date.now() - this.startTime) / 1000).toFixed(1);
    this.log("🔔 " + this.name + " 结束，耗时 " + cost + "s");
    if (typeof $done === "function") $done(value || {});
  }

  /* --- Node 落盘（QX 不执行） --- */
  _load() {
    if (!this._cache) {
      try {
        this.fs = this.fs || require("fs");
        this.path = this.path || require("path");
        const f = this.path.resolve(this.dataFile);
        this._cache = this.fs.existsSync(f) ? JSON.parse(this.fs.readFileSync(f, "utf8")) : {};
      } catch (e) {
        this._cache = {};
      }
    }
    return this._cache;
  }

  _save(data) {
    try {
      this.fs = this.fs || require("fs");
      this.path = this.path || require("path");
      this.fs.writeFileSync(this.path.resolve(this.dataFile), JSON.stringify(data));
      this._cache = data;
    } catch (e) {}
  }
}

/* ============================ 初始化 ============================ */

const $ = new Env(NAME);
let CFG = mergeCfg(DEFAULT_CFG, $.getjson(KEY_CFG, null));

// 仅本地自测用：QX 里没有 process，此处恒不生效
if (typeof process !== "undefined" && process && process.env && process.env.HZ_API_BASE) {
  CFG.api = process.env.HZ_API_BASE;
}

if (typeof $request !== "undefined") {
  capture();
} else {
  main().catch(function (e) {
    $.logErr(e);
    $.msg(NAME, "任务异常 ⚠️", String((e && e.message) || e));
    $.done();
  });
}

/* ============================ 抓包：保存凭证 ============================ */

function capture() {
  try {
    const req = $request || {};
    const url = String(req.url || "");
    if (!/\/game\/sign_in(\?|$)/.test(url)) return;

    const raw = lowerHeaders(req.headers);
    const cookie = raw["cookie"] || "";
    const token = tokenOf(cookie);
    if (!token) {
      $.log("未捕获到 userToken，忽略本次：" + url);
      return;
    }

    const account = {
      token: token,
      cookie: cookie,
      ua: raw["user-agent"] || "",
      platform: raw["client-platform"] || "",
      auth: raw["authorization"] || raw["access-token"] || raw["x-access-token"] || "",
      updated: Date.now()
    };

    const list = loadAccounts();
    const idx = indexOfToken(list, token);
    if (idx >= 0) list[idx] = account;
    else list.push(account);
    const kept = list.slice(-CFG.maxAccounts);
    saveAccounts(kept);

    $.msg(NAME, "凭证已保存 🎉", "当前共 " + kept.length + " 个账号，签到任务可正常运行");
  } catch (e) {
    $.logErr(e);
  } finally {
    $.done({});
  }
}

/* ============================ 主流程：签到 ============================ */

async function main() {
  const accounts = loadAccounts();
  if (!accounts.length) {
    $.msg(NAME, "签到失败 ⚠️", "未找到凭证：先在 App 里打开签到页抓一次包（rewrite 需开启）");
    $.done();
    return;
  }

  $.log("账号数 " + accounts.length + "｜humanize=" + CFG.humanize + "｜api=" + CFG.api);

  // ★ 先算冷却：若所有账号都在冷却期，直接退出，不必白等错峰与预热
  const cdList = accounts.map(function (a) { return riskCooldownLeft(a); });
  const allCooling = cdList.every(function (d) { return d > 0; });
  if (allCooling) {
    saveAccounts(accounts);
    const lines2 = cdList.map(function (d, i) {
      return "账号" + (i + 1) + " ⏸ 风控冷却中，还剩 " + d + " 天（到期自动恢复，无需操作）";
    });
    $.log(lines2.join("\n"));
    $.msg(NAME + " 冷却中 ⏸", "全部 " + accounts.length + " 个账号处于风控冷却", lines2.join("\n"));
    $.done();
    return;
  }

  if (CFG.jitterMaxSec > 0) {
    const d = randInt(0, CFG.jitterMaxSec);
    if (d > 3) {
      $.log("随机错峰 " + d + "s 后开始（降低固定时刻的机器特征）");
      await $.wait(d * 1000);
    }
  }

  const lines = [];
  const briefs = [];
  let okCount = 0;
  let riskCount = 0;
  let skipped = 0;

  for (let i = 0; i < accounts.length; i++) {
    const acc = accounts[i];
    const tag = "账号" + (i + 1);

    // 风控冷却：命中风控后 N 天内不再请求，避免把临时标记打成长期封禁
    const cd = riskCooldownLeft(acc);
    if (cd > 0) {
      skipped++;
      const t = tag + " ⏸ 风控冷却中，还剩 " + cd + " 天（到期自动恢复，无需操作）";
      lines.push(t);
      briefs.push(t);
      continue;
    }

    if (i > 0) await $.wait(randInt(CFG.gapMinMs, CFG.gapMaxMs));
    try {
      const r = await signOne(acc, i + 1);
      lines.push(r.text);          // 完整详情只进通知
      briefs.push(r.brief || r.text); // 日志只打一行摘要，避免长文案刷屏
      if (r.ok) okCount++;
      if (r.risk) {
        riskCount++;
        acc.riskAt = Date.now(); // 记录风控时间，进入冷却
        acc.riskCode = r.code || "";
      }
      if (r.cookie) {
        // 滑动续期：服务器下发了新令牌，同步 cookie 与 token 字段
        acc.cookie = r.cookie;
        acc.token = tokenOf(r.cookie) || acc.token;
        acc.updated = Date.now();
        $.log("[续期] " + tag + " 收到服务器下发的新 userToken，已保存");
      }
    } catch (e) {
      const t = tag + " ❌ 请求异常：" + String((e && e.message) || e);
      lines.push(t);
      briefs.push(t);
      $.logErr(e);
    }
  }

  saveAccounts(accounts);
  briefs.forEach(function (l) { $.log(l); });

  const done = okCount + skipped;
  const allOk = done === accounts.length;
  if (shouldNotify(allOk)) {
    const sub = "成功 " + okCount + "/" + accounts.length +
      (skipped ? "｜冷却跳过 " + skipped : "") +
      (riskCount ? "｜风控 " + riskCount : "");
    // 只有真正签到成功才算「成功」；纯冷却跳过不庆祝
    const title = allOk && skipped === 0 ? NAME + " 成功 🎉" : NAME + " 需关注 ⚠️";
    $.msg(title, sub, lines.join("\n"));
  }
  $.done();
}

async function signOne(acc, idx) {
  const tag = "账号" + idx;
  await warmup(acc);

  const path = "/game/sign_in?date=" + Math.floor(Date.now() / 1000);
  const res = await request(path, acc);
  const fresh = freshCookie(res.headers, acc.cookie);
  const data = parseJson(res.body);
  // text = 通知里的完整详情；brief = 日志里的一行摘要（避免长文案重复刷屏）
  const out = { ok: false, text: "", brief: "", cookie: fresh || "" };
  const status = res.statusCode || 0;

  // ★ 关键：网关对未登录/过期会返回 HTTP 401，但 body 里 code 仍是 200
  //   {"businessCode":"1003","code":200,"responseDes":"未登录"}
  //   必须先按 HTTP 状态与 businessCode 判定，否则会把"未登录"误报成"签到成功"。
  if (status === 401 || status === 403 || isAuthError(data)) {
    out.text = tag + " 🔑 鉴权失败（HTTP " + status + " / " + describe(data) + "）" +
      "：userToken 已失效或被顶号，请重新在 App 打开签到页抓包";
    out.brief = tag + " 🔑 鉴权失败（HTTP " + status + "）：userToken 失效";
    out.cookie = "";
    return out;
  }

  if (!data) {
    out.text = tag + " ❌ 返回非 JSON（HTTP " + status + "）：" + snippet(res.body);
    out.brief = tag + " ❌ 返回非 JSON（HTTP " + status + "）";
    return out;
  }

  const code = data.code;
  const msg = String(data.message || data.msg || "");
  const content = data.content && typeof data.content === "object" ? data.content : null;
  const risk = content && content.riskResult ? content.riskResult : null;

  // 1) 成功
  if (code === 200 && status < 400) {
    const extra = await statusText(acc);
    out.ok = true;
    out.text = tag + " ✅ 签到成功" + (msg ? "（" + msg + "）" : "") + extra;
    out.brief = out.text;
    return out;
  }

  // 2) 今日已签
  if (code === 5004 || /已签到|已经签到|重复签到|今日.*签/.test(msg)) {
    const extra = await statusText(acc);
    out.ok = true;
    out.text = tag + " ☕ 今日已签到" + extra;
    out.brief = out.text;
    return out;
  }

  // 3) 风控：9000=需人机校验，9001/9002=账号被标记风险（实测 9002 最常见）
  //    注意 9002 的 content 里没有 riskResult，必须按 code 区间 + 文案双重识别
  if (isRiskCode(code) || risk || RISK_TEXT.test(msg)) {
    const rc = risk && risk.resultCode ? risk.resultCode : "";
    const reason = risk && risk.reasonCode ? risk.reasonCode : "";
    const detail = risk ? "（" + rc + " / " + reason + "）" : "";
    out.risk = true;
    out.code = code;
    out.brief = tag + " ⚠️ 风控 code=" + code + detail + "：" + (msg || "账号存在风险") +
      " → 已冷却 " + CFG.riskCooldownDays + " 天";
    // 完整说明只进通知，日志里一行即可（同一段文案不重复输出两遍）
    out.text = out.brief + "\n" +
      "   说明：服务端按账号维度标记风险，与 MITM/抓包无关（本次请求已正常鉴权并抵达业务层）。\n" +
      "   处置：① 该账号已自动进入 " + CFG.riskCooldownDays + " 天冷却，期间不再请求；\n" +
      "   ② 冷却期内用 App 手动签到养号；\n" +
      "   ③ 确认 appgw.huazhu.com 走 DIRECT 直连（代理节点=机房 IP，权重最高的风控特征）；\n" +
      "   ④ 恢复后保持 humanize 开启、勿整点固定时刻签。";
    return out;
  }

  // 4) 其它
  out.text = tag + " ❌ 签到失败 code=" + code + "（" + describe(data) + "）：" +
    (msg || "未知状态") + snippet(res.body);
  out.brief = tag + " ❌ 签到失败 code=" + code + "：" + (msg || "未知状态");
  return out;
}

/* ============================ 请求层 ============================ */

function buildHeaders(acc) {
  // 白名单重建：只保留鉴权凭证与客户端标识，其余按 H5 页面真实值补齐。
  // 不重放抓包里的 x-hz-*/sec-*/Host/Content-Length 等一次性字段。
  const h = {
    Accept: CFG.accept,
    "Accept-Language": CFG.acceptLanguage,
    Origin: CFG.origin,
    Referer: CFG.referer,
    Cookie: acc.cookie
  };
  if (acc.ua) h["User-Agent"] = acc.ua;
  else if (CFG.ua) h["User-Agent"] = CFG.ua;
  if (acc.platform) h["Client-Platform"] = acc.platform;
  if (acc.auth) h["Authorization"] = acc.auth;
  return h;
}

async function request(path, acc) {
  const url = /^https?:/.test(path) ? path : CFG.api + path;
  const opts = { url: url, method: "GET", headers: buildHeaders(acc) };
  let lastErr = null;

  for (let attempt = 0; attempt <= CFG.retryTimes; attempt++) {
    try {
      const res = await $.fetch(opts);
      const status = res.statusCode || 0;
      if (CFG.retryCodes.indexOf(status) > -1 && attempt < CFG.retryTimes) {
        const wait = retryAfterSec(res.headers) || CFG.retryDelaySec * (attempt + 1);
        $.log("[重试] " + path + " → " + status + "，" + wait + "s 后重试（" + (attempt + 1) + "/" + CFG.retryTimes + "）");
        await $.wait(wait * 1000);
        continue;
      }
      return res;
    } catch (e) {
      lastErr = e;
      if (attempt < CFG.retryTimes) {
        const wait = CFG.retryDelaySec * (attempt + 1);
        $.log("[重试] " + path + " 网络异常（" + String((e && e.message) || e) + "），" + wait + "s 后重试");
        await $.wait(wait * 1000);
        continue;
      }
    }
  }
  throw lastErr || new Error("请求失败：" + path);
}

async function warmup(acc) {
  if (!CFG.humanize) return;
  for (let i = 0; i < CFG.warmupPaths.length; i++) {
    try {
      await request(CFG.warmupPaths[i], acc);
    } catch (e) {
      $.log("[预热] " + CFG.warmupPaths[i] + " 忽略异常");
    }
    await $.wait(randInt(CFG.warmupGapMs[0], CFG.warmupGapMs[1]));
  }
  await $.wait(randInt(CFG.preSignDelayMs[0], CFG.preSignDelayMs[1]));
}

async function statusText(acc) {
  try {
    const res = await request("/game/sign_header", acc);
    const d = parseJson(res.body);
    const c = d && d.content;
    if (!c || typeof c !== "object") return "";
    const parts = [];
    if (c.memberPoint !== undefined && c.memberPoint !== null) parts.push("积分 " + c.memberPoint);
    if (c.yearSignInCount !== undefined && c.yearSignInCount !== null) parts.push("今年累计 " + c.yearSignInCount + " 天");
    return parts.length ? "｜" + parts.join(" ") : "";
  } catch (e) {
    return "";
  }
}

/* ============================ 存储 ============================ */

function loadAccounts() {
  let list = $.getjson(KEY_ACCOUNTS, null);
  if (!Array.isArray(list)) list = [];
  list = list.filter(function (a) { return a && a.cookie && tokenOf(a.cookie); });

  // 兼容旧版单账号存储（原版存的是 headers 对象）
  if (!list.length) {
    const legacy = $.getjson(KEY_LEGACY, null);
    if (legacy) {
      const cookie = legacy.Cookie || legacy.cookie || "";
      const token = tokenOf(cookie);
      if (token) {
        list.push({
          token: token,
          cookie: cookie,
          ua: legacy["User-Agent"] || legacy.ua || "",
          platform: legacy["Client-Platform"] || legacy.platform || "",
          auth: "",
          updated: 0
        });
        $.log("已从旧版存储迁移 1 个账号");
      }
    }
  }

  // 免抓包逃生通道：直接填 userToken（网页端 F12 就能拿到）
  if (!list.length) {
    const manual = String($.getval(KEY_TOKEN) || "").trim();
    if (manual) {
      manual.split(/[&\n\r]+/).forEach(function (raw) {
        const t = raw.trim();
        if (!t) return;
        const token = /^[^=;]+=/.test(t) ? tokenOf(t) : t;
        if (!token) return;
        if (indexOfToken(list, token) >= 0) return;
        list.push({
          token: token,
          cookie: "userToken=" + token,
          ua: DEFAULT_CFG.ua,
          platform: "APP-IOS",
          auth: "",
          updated: Date.now()
        });
      });
      if (list.length) $.log("已从 " + KEY_TOKEN + " 载入 " + list.length + " 个账号（免抓包模式）");
    }
  }

  return list;
}

function saveAccounts(list) {
  $.setjson(list || [], KEY_ACCOUNTS);
}

function indexOfToken(list, token) {
  for (let i = 0; i < list.length; i++) {
    if (list[i] && list[i].token === token) return i;
  }
  return -1;
}

/* ============================ 小工具 ============================ */

function lowerHeaders(h) {
  const out = {};
  if (!h || typeof h !== "object") return out;
  for (const k in h) {
    const v = h[k];
    if (v === null || v === undefined || v === "") continue;
    out[String(k).toLowerCase()] = String(v);
  }
  return out;
}

function tokenOf(cookie) {
  const m = /(?:^|;\s*)userToken=([^;]+)/.exec(String(cookie || ""));
  if (!m) return "";
  try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
}

function tokenFromSetCookie(headers, oldCookie) {
  try {
    if (!headers) return "";
    const oldToken = tokenOf(oldCookie);
    const newToken = pickNewToken(headers, oldToken);
    if (!newToken) return "";
    const rest = String(oldCookie || "").replace(/(^|;\s*)userToken=[^;]*/g, "$1");
    return "userToken=" + newToken + (rest ? ";" + rest.replace(/^;/, "") : "");
  } catch (e) {}
  return "";
}

// 网关在 access-control-expose-headers 里公开了 userToken / sk，说明新令牌可能随响应下发改写
function freshCookie(headers, oldCookie) {
  return tokenFromSetCookie(headers, oldCookie);
}

function pickNewToken(headers, oldToken) {
  const h = lowerHeaders(headers);
  const candidates = [];

  const raw = h["set-cookie"];
  if (raw) {
    const arr = Array.isArray(raw) ? raw : [String(raw)];
    for (let i = 0; i < arr.length; i++) {
      const m = /userToken=([^;]+)/.exec(String(arr[i]));
      if (m && m[1]) candidates.push(m[1]);
    }
  }
  ["usertoken", "user-token", "x-usertoken"].forEach(function (k) {
    if (h[k]) candidates.push(String(h[k]));
  });

  for (let i = 0; i < candidates.length; i++) {
    let t = candidates[i];
    try { t = decodeURIComponent(t); } catch (e) {}
    if (t && t !== oldToken && t.length > 8) return t;
  }
  return "";
}

// 网关的错误结构：{"businessCode":"1003","code":200,"responseDes":"未登录"}
function isAuthError(data) {
  if (!data || typeof data !== "object") return false;
  const bc = String(data.businessCode || "");
  const des = String(data.responseDes || "");
  if (bc === "1003") return true;
  if (/未登录|未登陆|登录失效|token.*(失效|过期)|Unauthorized/i.test(des)) return true;
  if (/Unauthorized|未登录|登录失效/i.test(String(data.message || ""))) return true;
  return false;
}

function describe(data) {
  if (!data || typeof data !== "object") return "-";
  const bits = [];
  if (data.businessCode !== undefined) bits.push("businessCode=" + data.businessCode);
  if (data.responseDes !== undefined && data.responseDes !== null && data.responseDes !== "null") {
    bits.push("responseDes=" + data.responseDes);
  }
  return bits.length ? bits.join(" ") : "-";
}


function parseJson(body) {
  if (!body) return null;
  try {
    const o = JSON.parse(body);
    return o && typeof o === "object" ? o : null;
  } catch (e) {
    return null;
  }
}

// 风控码区间（实测）：
//   9000 需人机校验（极验/腾讯 SaaS）
//   9001 / 9002 账号被标记风险，业务层直接拒绝（content 内无 riskResult）
function isRiskCode(code) {
  const n = parseInt(code, 10);
  return n === 9000 || n === 9001 || n === 9002;
}

const RISK_TEXT = /账号存在风险|存在风险|风险用户|暂时无法参与|需要二次校验|安全验证/i;

// 风控冷却：命中后 riskCooldownDays 天内不再打接口
function riskCooldownLeft(acc) {
  const days = parseInt(CFG.riskCooldownDays, 10);
  if (!(days > 0) || !acc || !acc.riskAt) return 0;
  const elapsed = Date.now() - Number(acc.riskAt);
  const leftMs = days * 86400000 - elapsed;
  if (leftMs <= 0) {
    acc.riskAt = 0; // 冷却结束，自动恢复
    return 0;
  }
  return Math.ceil(leftMs / 86400000);
}

function snippet(body) {
  const s = String(body || "").replace(/\s+/g, " ").trim();
  return s ? "｜返回：" + s.slice(0, 160) : "";
}

function retryAfterSec(headers) {
  try {
    const h = headers || {};
    const ra = String(h["retry-after"] || h["Retry-After"] || "").trim();
    if (/^\d+$/.test(ra)) return parseInt(ra, 10);
  } catch (e) {}
  return 0;
}

function randInt(min, max) {
  min = Math.round(min || 0);
  max = Math.round(max || 0);
  if (max <= min) return min;
  return min + Math.floor(Math.random() * (max - min + 1));
}

function shouldNotify(allOk) {
  const mode = String(CFG.notifyOn || "all");
  if (mode === "success") return allOk;
  if (mode === "fail") return !allOk;
  return true;
}

function mergeCfg(base, override) {
  const out = {};
  for (const k in base) out[k] = base[k];
  if (override && typeof override === "object") {
    for (const k in override) {
      if (override[k] !== undefined && override[k] !== null) out[k] = override[k];
    }
  }
  return out;
}

if (typeof module !== "undefined" && module.exports) module.exports = { Env: Env };
