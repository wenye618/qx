/**
 * X (Twitter) 全量去广告 —— Quantumult X 版
 * 移植自 nnkk000023/X-loon 的 scripts/x-adblock.js（Loon 3.5.1+ 插件脚本）
 *
 * 移植改动（原版 → QX）：
 *   1. Loon 的 [Argument] ${xxx} 参数注入 → QX 没有 $argument，改为脚本内 CONFIG 常量
 *      + 可选 $prefs 持久化覆盖（BoxJS 可写 "XAdBlockConfig" 键，JSON 字符串）
 *   2. Loon 的 `script(...) with enable=...` → QX 的 `url script-response-body`
 *   3. Loon 的 reject_dict(200) → QX 的 `url reject-200`（见 .snippet 文件）
 *   4. 去掉 WeakSet（JSON.parse 结果无循环引用，QX 大 body 下省开销）
 *   5. 全程 try/catch：任何异常都 $done({}) 放行原响应，绝不把 X 搞成白屏
 *   6. URL 兜底：$request 缺失时不影响处理
 *
 * 兼容：Quantumult X 全版本 / Surge / Loon / Stash / Shadowrocket（$argument 存在时优先用）
 * 作者：nnkk000023（原版） / 本文件为 QX 移植
 */

(function () {
  "use strict";

  /* ============================================================
   * 1. 配置区 —— 想关掉某项就改这里的 true / false
   *    想在线改又不重装脚本：$prefs 里写 JSON，
   *    键名 XAdBlockConfig，值形如 {"debug_log":true}
   * ============================================================ */
  var CONFIG = {
    remove_promoted_tweets: true,   // 推广推文（首页/搜索/主页/详情页回复/视频流）
    remove_promoted_trends: true,   // 推广趋势（探索页/热搜/guide.json）
    remove_video_ads: true,         // 视频前贴片（vmapUrl / dynamic_ads / preroll）
    remove_upsell: true,            // Premium / Grok / 认证订阅弹窗卡片
    remove_recommendations: false,  // 推荐关注 / 推荐订阅 / 推荐话题（默认关，开了容易删掉正常内容）
    debug_log: false                // true 时在 QX 日志打印 [X-AdBlock] 统计
  };

  var CFG_KEY = "XAdBlockConfig";

  /* ============================================================
   * 2. 配置解析
   * ============================================================ */
  function toBoolean(value, fallback) {
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value !== 0;
    if (typeof value === "string") {
      var s = value.trim().toLowerCase();
      if (s === "true" || s === "1" || s === "yes" || s === "on") return true;
      if (s === "false" || s === "0" || s === "no" || s === "off") return false;
    }
    return fallback;
  }

  function readPrefs() {
    var raw = null;
    try {
      if (typeof $prefs !== "undefined" && $prefs && typeof $prefs.valueForKey === "function") {
        raw = $prefs.valueForKey(CFG_KEY);                    // Quantumult X
      } else if (typeof $persistentStore !== "undefined" && $persistentStore) {
        raw = $persistentStore.read(CFG_KEY);                 // Surge / Loon / Stash / SR
      }
    } catch (e) {
      raw = null;
    }
    if (!raw || typeof raw !== "string") return null;
    try {
      var obj = JSON.parse(raw);
      return obj && typeof obj === "object" ? obj : null;
    } catch (e) {
      return null;
    }
  }

  function applyOverrides(target, source) {
    if (!source || typeof source !== "object") return target;
    var keys = Object.keys(target);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (Object.prototype.hasOwnProperty.call(source, k) && source[k] !== null && typeof source[k] !== "undefined") {
        target[k] = toBoolean(source[k], target[k]);
      }
    }
    return target;
  }

  function buildConfig() {
    var cfg = {};
    var defaults = ["remove_promoted_tweets", "remove_promoted_trends", "remove_video_ads", "remove_upsell", "remove_recommendations", "debug_log"];
    for (var i = 0; i < defaults.length; i++) {
      cfg[defaults[i]] = CONFIG[defaults[i]];
    }

    // 优先级：$argument（Surge/Loon 插件参数） > $prefs（BoxJS） > 脚本内 CONFIG
    var fromPrefs = readPrefs();
    if (fromPrefs) applyOverrides(cfg, fromPrefs);

    try {
      if (typeof $argument !== "undefined" && $argument) {
        if (typeof $argument === "object") {
          applyOverrides(cfg, $argument);
        } else if (typeof $argument === "string") {
          var s = $argument.trim();
          if (s.charAt(0) === "{") {
            applyOverrides(cfg, JSON.parse(s));
          } else if (s) {
            var flat = {};
            var pairs = s.split("&");
            for (var p = 0; p < pairs.length; p++) {
              var eq = pairs[p].indexOf("=");
              if (eq > 0) flat[pairs[p].slice(0, eq).trim()] = pairs[p].slice(eq + 1).trim();
            }
            applyOverrides(cfg, flat);
          }
        }
      }
    } catch (e) {
      /* 参数解析失败时静默用默认值 */
    }

    return cfg;
  }

  /* ============================================================
   * 3. 结构判定工具
   * ============================================================ */
  function isPlainObject(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  }

  function getEntryContainer(entry) {
    if (!isPlainObject(entry)) return null;
    if (isPlainObject(entry.content)) return entry.content;
    if (isPlainObject(entry.item)) return entry.item;
    return null;
  }

  function getItemContent(container) {
    if (!isPlainObject(container)) return null;
    if (isPlainObject(container.itemContent)) return container.itemContent;
    if (isPlainObject(container.content)) return container.content;
    if (isPlainObject(container.item) && isPlainObject(container.item.content)) return container.item.content;
    return null;
  }

  function extractText(val) {
    if (typeof val === "string") return val;
    if (isPlainObject(val) && typeof val.text === "string") return val.text;
    return "";
  }

  /* 游标条目必须保留 —— 删了会导致翻页卡死 */
  function isCursorEntry(entry) {
    if (!isPlainObject(entry)) return false;
    var entryId = typeof entry.entryId === "string" ? entry.entryId : "";
    if (/^cursor[-_]/i.test(entryId)) return true;

    var container = getEntryContainer(entry);
    if (!container) return false;
    if (
      container.__typename === "TimelineTimelineCursor" ||
      container.entryType === "TimelineTimelineCursor" ||
      container.itemType === "TimelineTimelineCursor"
    ) return true;
    if (isPlainObject(container.operation) && container.operation.cursor) return true;

    var ic = getItemContent(container);
    if (ic && (ic.__typename === "TimelineTimelineCursor" || ic.itemType === "TimelineTimelineCursor" || isPlainObject(ic.cursor))) {
      return true;
    }
    return false;
  }

  function hasPromotedClientEvent(cei) {
    if (!isPlainObject(cei)) return false;
    if (typeof cei.component === "string" && /promoted|ad_slot/i.test(cei.component)) return true;
    if (
      isPlainObject(cei.details) &&
      isPlainObject(cei.details.timelinesDetails) &&
      typeof cei.details.timelinesDetails.injectionType === "string" &&
      /promoted|advert/i.test(cei.details.timelinesDetails.injectionType)
    ) return true;
    return false;
  }

  function hasPromotedSignal(obj) {
    if (!isPlainObject(obj)) return false;
    if (
      obj.promotedMetadata ||
      obj.promoted_metadata ||
      obj.promotedTrendMetadata ||
      obj.promoted_trend_metadata ||
      obj.advertiser_results
    ) return true;
    if (
      obj.ad_id &&
      (obj.impression_id || obj.disclosure_type || obj.ad_metadata || obj.creative_id || obj.is_promoted ||
        /promoted|ad/i.test(String(obj.type || obj.__typename || "")))
    ) return true;
    if (hasPromotedClientEvent(obj.clientEventInfo)) return true;
    return false;
  }

  function isPromotedTweetEntry(entry) {
    if (!isPlainObject(entry) || isCursorEntry(entry)) return false;
    var entryId = typeof entry.entryId === "string" ? entry.entryId : "";
    if (/^(?:promoted[-_]?tweet|promoted-|tweet-promoted)/i.test(entryId) || /-promoted-tweet-/i.test(entryId)) return true;

    var container = getEntryContainer(entry);
    if (hasPromotedSignal(container)) return true;

    var ic = getItemContent(container);
    if (hasPromotedSignal(ic)) return true;

    if (ic) {
      var tr = isPlainObject(ic.tweet_results) ? ic.tweet_results.result : null;
      if (hasPromotedSignal(tr)) return true;
      if (tr && hasPromotedSignal(tr.tweet)) return true;
      if (hasPromotedSignal(ic.tweet)) return true;
    }
    if (container && isPlainObject(container.item) && isPlainObject(container.item.content)) {
      if (hasPromotedSignal(container.item.content.tweet)) return true;
    }
    if (hasPromotedClientEvent(entry.clientEventInfo)) return true;
    return false;
  }

  function isPromotedTrendEntry(entry) {
    if (!isPlainObject(entry) || isCursorEntry(entry)) return false;
    var entryId = typeof entry.entryId === "string" ? entry.entryId : "";
    if (/^(?:promoted-trend-|trend-promoted-)/i.test(entryId)) return true;

    var container = getEntryContainer(entry);
    var ic = getItemContent(container);
    var candidates = [container, ic];
    if (ic && isPlainObject(ic.trend)) candidates.push(ic.trend);
    if (container && isPlainObject(container.item) && isPlainObject(container.item.content)) {
      candidates.push(container.item.content);
      if (isPlainObject(container.item.content.trend)) candidates.push(container.item.content.trend);
    }

    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (!isPlainObject(c)) continue;
      if (
        c.promotedMetadata || c.promoted_metadata || c.promotedTrendMetadata ||
        c.promoted_trend_metadata || c.promoted_content || c.advertiser_results
      ) return true;
      if (hasPromotedClientEvent(c.clientEventInfo)) return true;
      if ((c.__typename === "TimelineTrend" || c.itemType === "TimelineTrend" || isPlainObject(c.trend_metadata)) && hasPromotedSignal(c)) {
        return true;
      }
    }
    return false;
  }

  function isUpsellEntry(entry) {
    if (!isPlainObject(entry) || isCursorEntry(entry)) return false;
    var entryId = typeof entry.entryId === "string" ? entry.entryId : "";
    if (/^(?:premium-upsell|verified-upsell|blue-upsell|grok-upsell|superfollows|creator-subscriptions)/i.test(entryId)) return true;

    var container = getEntryContainer(entry);
    var ic = getItemContent(container);
    var promptPattern = /premium|subscribe|verified|grok|blue|upsell|superfollow/i;
    var isMessagePrompt = /^messageprompt-/i.test(entryId);
    var candidates = [container, ic];

    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (!isPlainObject(c)) continue;
      if (
        c.__typename === "TimelinePrompt" || c.__typename === "TimelineMessagePrompt" ||
        c.itemType === "TimelinePrompt" || c.itemType === "TimelineMessagePrompt"
      ) isMessagePrompt = true;
    }
    if (!isMessagePrompt) return false;

    for (var j = 0; j < candidates.length; j++) {
      var node = candidates[j];
      if (!isPlainObject(node)) continue;
      if (isPlainObject(node.clientEventInfo)) {
        if (typeof node.clientEventInfo.component === "string" && promptPattern.test(node.clientEventInfo.component)) return true;
        if (typeof node.clientEventInfo.element === "string" && promptPattern.test(node.clientEventInfo.element)) return true;
      }
      var contentNode = isPlainObject(node.content) ? node.content : node;
      var headerText = extractText(contentNode.headerText || contentNode.header);
      var bodyText = extractText(contentNode.bodyText || contentNode.body);
      if (promptPattern.test(headerText) || promptPattern.test(bodyText)) return true;
    }
    return false;
  }

  function isRecommendationEntry(entry) {
    if (!isPlainObject(entry) || isCursorEntry(entry)) return false;
    var entryId = typeof entry.entryId === "string" ? entry.entryId : "";
    if (
      /^(?:who-to-follow|who-to-subscribe|connect-module|topics-module|topic-follow-prompt|communities-to-join|lists-to-follow)-/i.test(entryId)
    ) return true;

    var container = getEntryContainer(entry);
    var ic = getItemContent(container);
    var nodes = [entry, container, ic];
    var targetTypes = { WhoToFollow: 1, WhoToSubscribe: 1, TopicFollowPrompt: 1, RankedOrganicProduct: 1 };

    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (isPlainObject(n) && isPlainObject(n.clientEventInfo) && isPlainObject(n.clientEventInfo.details) &&
          isPlainObject(n.clientEventInfo.details.timelinesDetails)) {
        var inj = n.clientEventInfo.details.timelinesDetails.injectionType;
        if (typeof inj === "string" && targetTypes[inj]) return true;
      }
    }
    return false;
  }

  /* ============================================================
   * 4. 清理流程
   * ============================================================ */
  function classifyAndCheckRemoval(entry, cfg, stats) {
    if (!isPlainObject(entry) || isCursorEntry(entry)) return false;
    if (cfg.remove_promoted_tweets && isPromotedTweetEntry(entry)) { stats.promotedTweets++; stats.total++; return true; }
    if (cfg.remove_promoted_trends && isPromotedTrendEntry(entry)) { stats.promotedTrends++; stats.total++; return true; }
    if (cfg.remove_upsell && isUpsellEntry(entry)) { stats.upsells++; stats.total++; return true; }
    if (cfg.remove_recommendations && isRecommendationEntry(entry)) { stats.recommendations++; stats.total++; return true; }
    return false;
  }

  function cleanModuleItems(items, cfg, stats) {
    if (!Array.isArray(items)) return items;
    var kept = [];
    for (var i = 0; i < items.length; i++) {
      if (classifyAndCheckRemoval(items[i], cfg, stats)) continue;
      kept.push(items[i]);
    }
    return kept;
  }

  function processEntry(entry, cfg, stats) {
    if (!isPlainObject(entry) || isCursorEntry(entry)) return true;
    if (classifyAndCheckRemoval(entry, cfg, stats)) return false;

    var container = getEntryContainer(entry);
    if (container) {
      if (Array.isArray(container.items) && container.items.length > 0) {
        var before = container.items.length;
        container.items = cleanModuleItems(container.items, cfg, stats);
        if (before > 0 && container.items.length === 0) { stats.emptyModules++; stats.total++; return false; }
      }
      if (isPlainObject(container.timelineModule) && Array.isArray(container.timelineModule.items) && container.timelineModule.items.length > 0) {
        var before2 = container.timelineModule.items.length;
        container.timelineModule.items = cleanModuleItems(container.timelineModule.items, cfg, stats);
        if (before2 > 0 && container.timelineModule.items.length === 0) { stats.emptyModules++; stats.total++; return false; }
      }
    }
    return true;
  }

  function cleanInstructions(instructions, cfg, stats) {
    if (!Array.isArray(instructions)) return instructions;
    var keptInstructions = [];

    for (var i = 0; i < instructions.length; i++) {
      var inst = instructions[i];
      if (!isPlainObject(inst)) { keptInstructions.push(inst); continue; }

      var dropInstruction = false;

      if (Array.isArray(inst.entries)) {
        var filtered = [];
        for (var j = 0; j < inst.entries.length; j++) {
          if (processEntry(inst.entries[j], cfg, stats)) filtered.push(inst.entries[j]);
        }
        inst.entries = filtered;
      }

      if (isPlainObject(inst.addEntries) && Array.isArray(inst.addEntries.entries)) {
        var filteredLegacy = [];
        for (var k = 0; k < inst.addEntries.entries.length; k++) {
          if (processEntry(inst.addEntries.entries[k], cfg, stats)) filteredLegacy.push(inst.addEntries.entries[k]);
        }
        inst.addEntries.entries = filteredLegacy;
      }

      if (Array.isArray(inst.moduleItems)) {
        inst.moduleItems = cleanModuleItems(inst.moduleItems, cfg, stats);
      }

      if ((inst.type === "TimelineReplaceEntry" || inst.type === "TimelinePinEntry") && isPlainObject(inst.entry)) {
        if (!processEntry(inst.entry, cfg, stats)) dropInstruction = true;
      }

      if (isPlainObject(inst.replaceEntry) && isPlainObject(inst.replaceEntry.entry)) {
        if (!processEntry(inst.replaceEntry.entry, cfg, stats)) dropInstruction = true;
      }

      if (!dropInstruction) keptInstructions.push(inst);
    }
    return keptInstructions;
  }

  function cleanVideoConfig(obj, cfg, stats) {
    if (!cfg.remove_video_ads || !isPlainObject(obj)) return;
    var adKeys = ["vmapUrl", "vmap_url", "dynamic_ads", "preroll", "preroll_metadata", "ads_info"];
    var i;

    if (isPlainObject(obj.track)) {
      for (i = 0; i < adKeys.length; i++) {
        var key = adKeys[i];
        if (Object.prototype.hasOwnProperty.call(obj.track, key) && obj.track[key] !== null && typeof obj.track[key] !== "undefined") {
          delete obj.track[key];
          stats.videoAds++; stats.total++;
        }
      }
    }
    for (i = 0; i < adKeys.length; i++) {
      var topKey = adKeys[i];
      if (Object.prototype.hasOwnProperty.call(obj, topKey) && obj[topKey] !== null && typeof obj[topKey] !== "undefined") {
        delete obj[topKey];
        stats.videoAds++; stats.total++;
      }
    }
  }

  function cleanLegacyTrends(obj, cfg, stats) {
    if (!cfg.remove_promoted_trends || !isPlainObject(obj) || !Array.isArray(obj.trends)) return;
    var kept = [];
    for (var i = 0; i < obj.trends.length; i++) {
      var trend = obj.trends[i];
      if (isPlainObject(trend) && (trend.promoted_content || trend.promotedMetadata || trend.promoted_metadata)) {
        stats.promotedTrends++; stats.total++;
        continue;
      }
      kept.push(trend);
    }
    obj.trends = kept;
  }

  /* 深度上限保护：QX 对单脚本执行时间有限制，超深/超大响应直接放弃改动 */
  var MAX_DEPTH = 40;

  function walkAndClean(node, cfg, stats, depth) {
    if (node === null || typeof node !== "object") return;
    if (depth > MAX_DEPTH) return;

    if (Array.isArray(node)) {
      var len = node.length;
      for (var i = 0; i < len; i++) walkAndClean(node[i], cfg, stats, depth + 1);
      return;
    }

    if (Array.isArray(node.instructions)) node.instructions = cleanInstructions(node.instructions, cfg, stats);
    cleanVideoConfig(node, cfg, stats);
    cleanLegacyTrends(node, cfg, stats);

    var keys = Object.keys(node);
    for (var j = 0; j < keys.length; j++) {
      var k = keys[j];
      if (k === "instructions" || k === "trends") continue;
      var child = node[k];
      if (child !== null && typeof child === "object") walkAndClean(child, cfg, stats, depth + 1);
    }
  }

  function emptyStats() {
    return { promotedTweets: 0, promotedTrends: 0, videoAds: 0, upsells: 0, recommendations: 0, emptyModules: 0, total: 0 };
  }

  function processResponse(url, rawBody, cfg) {
    if (typeof rawBody !== "string" || !rawBody) return null;

    var data;
    try {
      data = JSON.parse(rawBody);
    } catch (e) {
      return null;   // 非 JSON：原样放行
    }
    if (data === null || typeof data !== "object") return null;

    var stats = emptyStats();
    walkAndClean(data, cfg, stats, 0);

    if (stats.total > 0) {
      if (cfg.debug_log) {
        try {
          console.log(
            "[X-AdBlock] " + String(url || "") + " -> removed total=" + stats.total +
            " (tweets=" + stats.promotedTweets + ", trends=" + stats.promotedTrends +
            ", video=" + stats.videoAds + ", upsell=" + stats.upsells +
            ", rec=" + stats.recommendations + ", emptyModules=" + stats.emptyModules + ")"
          );
        } catch (e) { /* console 不可用时忽略 */ }
      }
      return JSON.stringify(data);
    }
    return null;
  }

  /* ============================================================
   * 5. 入口
   * ============================================================ */
  function getRequestUrl() {
    try {
      if (typeof $request !== "undefined" && $request && $request.url) return String($request.url);
    } catch (e) { /* ignore */ }
    return "";
  }

  function getResponseBody() {
    try {
      if (typeof $response !== "undefined" && $response) {
        if (typeof $response.body === "string" && $response.body) return $response.body;
        if (typeof $response.bodyBytes !== "undefined" && $response.bodyBytes) {
          try {
            return String.fromCharCode.apply(null, new Uint8Array($response.bodyBytes));
          } catch (e) { /* 二进制 body 放弃处理 */ }
        }
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function main() {
    var body = getResponseBody();
    if (!body) {
      $done({});
      return;
    }
    var cfg = buildConfig();
    var updated = processResponse(getRequestUrl(), body, cfg);
    if (updated !== null) {
      $done({ body: updated });
    } else {
      $done({});
    }
  }

  // 暴露给本地测试 / 其他脚本复用
  try {
    if (typeof globalThis !== "undefined") {
      globalThis.__XAdBlock = { buildConfig: buildConfig, processResponse: processResponse };
    }
  } catch (e) { /* ignore */ }

  if (typeof $done === "function" && typeof $response !== "undefined") {
    try {
      main();
    } catch (err) {
      // 任何异常都放行原始响应，避免 X 页面白屏或无限转圈
      try {
        console.log("[X-AdBlock] error: " + (err && err.message ? err.message : String(err)));
      } catch (e) { /* ignore */ }
      $done({});
    }
  }
})();
