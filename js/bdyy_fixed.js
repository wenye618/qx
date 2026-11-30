/*
 *
 *
脚本功能：波点音乐 会员解锁 + 去广告 + 高品质播放 + 珍藏下载(付费专辑导出) + 付费专辑解锁
软件版本：5.2.5 及最新 Flutter 版（适配 playbasic/audioUrl/baseMode 新接口 + 新版 payRights 权限位）
下载地址：
脚本作者：
更新时间：2026年11月30日
电报频道：https://t.me/GieGie777
问题反馈：
使用声明：此脚本仅供学习与交流，请在下载使用24小时内删除！请勿在中国大陆转载与贩卖。
*******************************
[rewrite_local]
# > 波点音乐 会员/去广告/下载/付费专辑（新版接口 + 老版接口双兼容）
^https?:\/\/(?:bd-api|h5app|bodianyin|ab-bodian|bodian|mobilebasedata|mlyric|pay|vip1)\.kuwo\.(?:cn|com)\/(?:api\/(?:ucenter\/(?:users\/(?:pub|login)|vip\/context)|play\/music\/v2\/(?:audioUrl|checkRight)|playbasic\/music\/v2\/audioUrl\/baseMode|service\/base\/mode\/music|play\/advert\/info|service\/(?:music\/(?:info|audition|download\/(?:info|config)|download\/callback\/success)|home\/(?:module|index)|finds\/module|global\/config\/(?:scene|vipEnter|mvPlayConfig)|banner\/positions|advert\/(?:config|watch)|custom\/splash\/[a-z]+|version\/popup)|bdmember\/rights|search\/topic\/word\/list|pay\/|advert\/(?:free|earning|fmHome|shield|vip)\/|popup\/|rec\/(?:feed|config)|abtest\/ui\/info|activity\/(?:splash|welfare|month_card)\/)|abtest\/ui\/info) url script-response-body https://raw.githubusercontent.com/WeiGiegie/666/main/bdyy.js
# > 腾讯音乐广告（开屏/贴片/信息流/优量汇）
^https?:\/\/(?:tmeadcomm\.y\.qq\.com|ad\.tencentmusic\.com|xs\.gdt\.qq\.com|us\.l\.qq\.com|u\.l\.qq\.com)\/ url reject-200
[mitm]
hostname = bd-api.kuwo.cn,ab-bodian.kuwo.cn,h5app.kuwo.cn,bodian.kuwo.cn,bodianyin.kuwo.cn,mobilebasedata.kuwo.cn,mlyric.kuwo.cn,pay.kuwo.cn,vip1.kuwo.cn,h5s.kuwo.cn,*.kuwo.cn,ad.tencentmusic.com,tmeadcomm.y.qq.com,xs.gdt.qq.com,*.l.qq.com,ship.tencentmusic.com
*
*
*/

/************************* 可调配置 *************************/
const CONFIG = {
  // 会员到期时间（毫秒时间戳，默认 2999-01-01）
  expireDate: 32493834549000,
  // 个人资料伪装
  nickname: 'https://t.me/GieGie777',
  headImg: 'https://zhongdu.oss-cn-beijing.aliyuncs.com/app/20250723/17532551159065978.jpg',
  headOuterImg: 'https://bodiancdn.kuwo.cn/file/f72f9aa5b67a0310339714d8ebe9e590.gif',
  // 珍藏下载券 / 红花
  couponCount: 999,
  // 音质探测顺序（新版 baseMode 不给地址时逐个兜底，取实际码率最高者）
  qualityTiers: ['2000kflac', '320kmp3', '192kmp3', '128kmp3'],
  // 兜底音频接口 UA
  audioUA: 'okhttp/3.12.0',
  // 音频地址统一转 https（部分节点仅 http 可用时会自动回退）
  preferHttps: true,
};

const AUDIO_SOURCE = 'kwplayerhd_ar_4.3.0.8_tianbao_T1A_qirui.apk';

/************************* 基础工具 *************************/
const now = () => Date.now();

function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }

function randId(len) {
  const cs = 'abcdef0123456789';
  let s = '';
  for (let i = 0; i < (len || 32); i++) s += cs[randInt(0, cs.length - 1)];
  return s;
}

function safeParse(text) {
  if (typeof text !== 'string' || !text) return null;
  try { return JSON.parse(text); } catch (e) { return null; }
}

function clone(o) { try { return JSON.parse(JSON.stringify(o)); } catch (e) { return o; } }

function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

function mergeDeep(base, patch) {
  const out = isObj(base) ? base : {};
  for (const k of Object.keys(patch)) {
    const pv = patch[k];
    if (isObj(pv) && isObj(out[k])) out[k] = mergeDeep(out[k], pv);
    else out[k] = pv;
  }
  return out;
}

function getUrlParam(url, name) {
  if (!url) return null;
  try {
    const u = new URL(url);
    const v = u.searchParams.get(name);
    if (v) return v;
  } catch (e) { /* 非标准 URL */ }
  const m = String(url).match(new RegExp('[?&]' + name + '=([^&#]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}

function getMusicId(url) {
  return getUrlParam(url, 'musicId') || getUrlParam(url, 'musicid') ||
    getUrlParam(url, 'rid') || getUrlParam(url, 'id') || getUrlParam(url, 'songId');
}

function toHttps(url) {
  if (!CONFIG.preferHttps || typeof url !== 'string') return url;
  if (/^http:\/\/[a-z0-9\-]*\.kuwo\.cn\//i.test(url)) return url.replace(/^http:/i, 'https:');
  return url;
}

function httpGet(url, timeout) {
  return new Promise((resolve) => {
    const limit = timeout || 12000;
    let settled = false;
    const finish = (v) => { if (!settled) { settled = true; resolve(v); } };
    const timer = setTimeout(() => finish(null), limit);
    try {
      if (typeof $task !== 'undefined' && $task && typeof $task.fetch === 'function') {
        $task.fetch({ url: url, headers: { 'User-Agent': CONFIG.audioUA } })
          .then((r) => { clearTimeout(timer); finish(r && r.body); })
          .catch(() => { clearTimeout(timer); finish(null); });
      } else if (typeof $httpClient !== 'undefined' && $httpClient) {
        $httpClient.get({ url: url, headers: { 'User-Agent': CONFIG.audioUA } }, (err, resp, body) => {
          clearTimeout(timer);
          finish(err ? null : body);
        });
      } else {
        clearTimeout(timer);
        finish(null);
      }
    } catch (e) {
      clearTimeout(timer);
      finish(null);
    }
  });
}

function done(body) {
  const payload = typeof body === 'string' ? { body: body } : (body || {});
  if (typeof $done !== 'undefined' && $done) $done(payload);
}

function reply(obj) { done({ body: JSON.stringify(obj) }); }

function touchMeta(out) {
  if (!isObj(out)) return out;
  out.reqId = out.reqId || randId(32);
  if (!out.profileId) out.profileId = 'site';
  out.curTime = now();
  return out;
}

/************************* 会员数据模板 *************************/
const PAY_INFO = {
  // 新版字段
  isVip: 1,
  vipType: 1,
  payVipType: 1,
  authType: 1,
  expireDate: CONFIG.expireDate,
  ctExpireDate: CONFIG.expireDate,
  actExpireDate: CONFIG.expireDate,
  payExpireDate: CONFIG.expireDate,
  bigExpireDate: CONFIG.expireDate,
  // 老版布尔字段（旧客户端仍读取）
  isVipBoolean: true,
  isPayVipBoolean: true,
  isBigVipBoolean: true,
  isCtVipBoolean: true,
  isActVipBoolean: true,
  isSigned: 1,
  isSignedBoolean: true,
  signedCount: CONFIG.couponCount,
  redFlower: CONFIG.couponCount,
  lastOrderPrice: 0,
  lastOrderSigned: 0,
};

const MUSIC_PAY_INFO = {
  paytype: 3,
  payType: 3,
  payVipType: 1,
  vipType: 1,
  feeType: { vip: '1', bookvip: '0', song: '1', album: '1', bodianAlbum: '0' },
  download: '1111',
  ndown: '111111111111',
  listen_fragment: '1',
  cannotDownload: 0,
};

const RIGHTS = {
  vip: 1, bookVip: 1, download: 1, hq: 1, sq: 1, flac: 1, mv: 1, cloud: 1,
  soundEffect: 1, audition: 1, freeListen: 1, play: 1, try: 1, listen: 1,
};

const USER_INFO = { vipType: 1, authType: 1, isVip: 1, payVipType: 1 };

const FREE_INFO = { csIsFree: 0, csRemainSeconds: 0, csExpireDate: 0, csCanExtend: 1 };

/************************* 广告清洗 *************************/
const AD_KEYS = ['bannerList', 'adList', 'adInfo', 'promotionList', 'commercialList',
  'ads', 'advertisement', 'promotion', 'focusList', 'recommendAD', 'specialList'];

function stripAdKeys(data) {
  if (!isObj(data)) return data;
  for (const k of AD_KEYS) if (k in data) delete data[k];
  return data;
}

function isAdItem(item) {
  if (!isObj(item)) return false;
  const probe = [item.type, item.blockType, item.blockName, item.adType, item.extAdType,
    item.cardType, item.resType, item.name, item.id, item.template]
    .filter((v) => typeof v === 'string').join(' ').toLowerCase();
  return /(^|[^a-z])(ad|ads|advert|advertise|advertisement|promotion|commercial|splash|shop|earn)([^a-z]|$)/.test(probe);
}

function filterAdArray(arr) {
  if (!Array.isArray(arr)) return arr;
  return arr.filter((it) => !isAdItem(it));
}

function cleanBlocks(node, depth) {
  if (!isObj(node) || (depth || 0) > 4) return node;
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (Array.isArray(v)) node[key] = filterAdArray(v).map((it) => (isObj(it) ? cleanBlocks(it, (depth || 0) + 1) : it));
    else if (isObj(v)) cleanBlocks(v, (depth || 0) + 1);
  }
  return node;
}

function emptyLike(obj) {
  const out = isObj(obj) ? clone(obj) : {};
  if ('code' in out) out.code = 200;
  if ('ret' in out) out.ret = 0;
  if ('dc' in out) out.dc = 0;
  if ('rpt' in out) out.rpt = 0;
  if ('msg' in out) out.msg = 'success';
  const d = out.data;
  if (Array.isArray(d)) out.data = [];
  else if (isObj(d)) {
    const nd = {};
    for (const k of Object.keys(d)) {
      if (Array.isArray(d[k])) nd[k] = [];
      else if (isObj(d[k])) nd[k] = {};
      else nd[k] = d[k];
    }
    out.data = nd;
  } else out.data = {};
  return touchMeta(out);
}

/************************* 业务处理 *************************/
function handleUser(obj, isLogin) {
  const out = isObj(obj) ? obj : {};
  out.data = out.data || {};
  out.data.payInfo = mergeDeep(out.data.payInfo || {}, PAY_INFO);
  out.data.userInfo = mergeDeep(out.data.userInfo || {}, USER_INFO);
  if (isLogin) out.data.userFreeInfo = mergeDeep(out.data.userFreeInfo || {}, FREE_INFO);
  const ui = out.data.userInfo;
  if (ui) {
    if (CONFIG.nickname) ui.nickname = CONFIG.nickname;
    if (CONFIG.headImg) ui.headImg = CONFIG.headImg;
    if (CONFIG.headOuterImg) ui.headOuterImg = CONFIG.headOuterImg;
  }
  return out;
}

function handleMusicInfo(obj) {
  const out = isObj(obj) ? obj : {};
  out.data = out.data || {};
  const d = out.data;
  d.payInfo = mergeDeep(d.payInfo || {}, MUSIC_PAY_INFO);
  d.payRights = mergeDeep(d.payRights || {}, RIGHTS);
  if (isObj(d.rights)) d.rights = mergeDeep(d.rights, RIGHTS);
  if (isObj(d.privilege)) d.privilege = mergeDeep(d.privilege, RIGHTS);
  d.isPay = 0;
  d.isVip = 1;
  d.vipType = 1;
  d.payVipType = 1;
  d.isFree = true;
  d.canPlay = true;
  d.status = 7;
  if ('fee' in d) d.fee = 0;
  if ('isFee' in d) d.isFee = 0;
  if ('try' in d) d.try = 0;
  if ('audition' in d) d.audition = 0;
  if ('auditionConfig' in d) d.auditionConfig = {};
  if ('limitFree' in d) d.limitFree = 0;
  return out;
}

function handleCheckRight(obj) {
  const out = isObj(obj) ? obj : {};
  out.data = mergeDeep(out.data || {}, {
    status: 7,
    isVip: 1,
    vipType: 1,
    payVipType: 1,
    isFree: true,
    canPlay: true,
    isPay: 0,
    payRights: RIGHTS,
    audition: 0,
    try: 0,
  });
  if ('code' in out) out.code = 200;
  if ('msg' in out) out.msg = 'success';
  return out;
}

function handleDownloadConfig(obj) {
  const out = isObj(obj) ? obj : {};
  const bal = { total: CONFIG.couponCount, bgCount: 0, monthCount: CONFIG.couponCount };
  out.data = out.data || {};
  out.data.balance = out.data.balance || {};
  out.data.balance.zc = mergeDeep(out.data.balance.zc || {}, bal);
  out.data.balance.common = mergeDeep(out.data.balance.common || {}, bal);
  out.data.tips = out.data.tips || {
    zcTips: '高品质MP3格式，下载后永久拥有。波点大会员每月获赠999张珍藏下载券（当月有效，不可累积）',
  };
  if ('code' in out) out.code = 200;
  if ('msg' in out) out.msg = 'success';
  return touchMeta(out);
}

function handleHomeModule(obj) {
  const out = isObj(obj) ? obj : {};
  out.data = out.data || {};
  stripAdKeys(out.data);
  cleanBlocks(out.data, 0);
  return out;
}

function handleGlobalConfig(obj) {
  const out = isObj(obj) ? obj : {};
  out.data = out.data || {};
  out.data.showShopEntry = false;
  out.data.idolTabShow = true;
  return out;
}

function handleVipEnter(obj) {
  const out = isObj(obj) ? obj : {};
  out.data = mergeDeep(out.data || {}, {
    show: false, isShow: false, enable: false, popup: false, showPopup: false,
  });
  return out;
}

function handleFeed(obj) {
  const out = isObj(obj) ? obj : {};
  out.data = out.data || {};
  for (const key of Object.keys(out.data)) {
    const v = out.data[key];
    if (Array.isArray(v)) out.data[key] = filterAdArray(v);
    else if (isObj(v)) cleanBlocks(v, 1);
  }
  return out;
}

// 弹窗类：置空，避免开屏/挽留/新用户弹窗
function handlePopup(obj) {
  const out = isObj(obj) ? obj : {};
  const base = isObj(out.data) ? out.data : {};
  const nd = {};
  for (const k of Object.keys(base)) {
    if (Array.isArray(base[k])) nd[k] = [];
    else if (isObj(base[k])) nd[k] = {};
    else nd[k] = base[k];
  }
  nd.is_empty = 1;
  nd.isEmpty = 1;
  nd.show = false;
  nd.isShow = false;
  nd.popupSwitch = false;
  nd.list = [];
  out.data = nd;
  if ('code' in out) out.code = 200;
  if ('msg' in out) out.msg = 'success';
  return touchMeta(out);
}

// 广告配置类：清空开关与列表
function handleAdConfig(obj) {
  const out = emptyLike(obj);
  if (isObj(out.data)) {
    out.data.enable = false;
    out.data.isOpen = false;
    out.data.open = false;
    out.data.show = false;
    out.data.adSwitch = false;
    out.data.freeAd = 0;
    out.data.freeMode = 0;
    out.data.count = 0;
  }
  return out;
}

// 试听/片段限制解除
function handleAudition(obj) {
  const out = isObj(obj) ? obj : {};
  out.data = mergeDeep(out.data || {}, {
    audition: 0, auditionConfig: {}, isFree: true, canPlay: true, isPay: 0, try: 0, status: 7,
  });
  return out;
}

/************************* 音频地址兜底 *************************/
function parseAudioCandidate(json, tier) {
  const d = json && json.data;
  if (!isObj(d)) return null;
  const url = d.url;
  if (!url || url === 'None' || /^none$/i.test(url)) return null;
  const bitrate = parseInt(d.bitrate, 10) || 0;
  const format = d.format && d.format !== 'None' ? d.format : 'mp3';
  return {
    url: url,
    httpsUrl: toHttps(url),
    duration: d.duration || 0,
    bitrate: bitrate,
    format: format,
    sig: d.sig || '',
    p2p: d.p2p_audiosourceid || '',
    tier: tier,
  };
}

function scoreAudio(a) {
  if (!a) return -1;
  // 以接口真实返回的 format/bitrate 为准：请求 flac 时若服务端降级成 128k mp3，不能按 flac 记分
  let s = a.bitrate || 0;
  if (/flac/i.test(a.format)) s += 2000;
  if (a.duration && a.duration < 30) s -= 5000; // 试听片段降权
  return s;
}

// 同一次运行内按 musicId 缓存，避免一次播放多次请求
const AUDIO_CACHE = {};

async function fetchAudioFallback(musicId) {
  if (!musicId) return null;
  if (AUDIO_CACHE[musicId]) return AUDIO_CACHE[musicId];

  // 各音质并行探测，取实际码率最高的一条（整体 6s 上限，避免客户端超时）
  const tasks = CONFIG.qualityTiers.map((tier) => {
    const url = 'https://mobi.kuwo.cn/mobi.s?f=web&user=' + randInt(10000000, 99999999) +
      '&source=' + AUDIO_SOURCE + '&type=convert_url_with_sign&br=' + tier + '&rid=' + musicId;
    return httpGet(url, 6000).then((body) => parseAudioCandidate(safeParse(body), tier)).catch(() => null);
  });

  const cands = (await Promise.all(tasks)).filter(Boolean);
  if (!cands.length) return null;
  cands.sort((a, b) => scoreAudio(b) - scoreAudio(a));
  const best = cands[0];
  AUDIO_CACHE[musicId] = best;
  return best;
}

function buildAudioData(origin, audio) {
  const d = isObj(origin) ? origin : {};
  const url = d.audioUrl || d.url || audio.url;
  const https = d.audioHttpsUrl || audio.httpsUrl || toHttps(url);
  return mergeDeep(d, {
    audioUrl: url,
    url: url,
    audioHttpsUrl: https,
    bitrate: d.bitrate || audio.bitrate,
    format: d.format || audio.format,
    duration: d.duration || audio.duration,
    respCode: 200,
    level: d.level || 'p',
    isVip: 1,
    vipType: 1,
    payVipType: 1,
    isFree: true,
    canPlay: true,
    isPay: 0,
    sig: d.sig || audio.sig,
    p2pAudioSourceId: d.p2pAudioSourceId || d.p2p_audiosourceid || audio.p2p,
  });
}

async function handleAudioUrl(obj, musicId) {
  const out = isObj(obj) ? obj : {};
  const origin = isObj(out.data) ? out.data : {};
  const hasUrl = !!(origin.url || origin.audioUrl);
  const audio = hasUrl ? null : await fetchAudioFallback(musicId);

  if (audio) {
    out.data = buildAudioData(origin, audio);
    out.code = 200;
    out.msg = 'success';
  } else {
    out.data = mergeDeep(origin, {
      respCode: 200, isVip: 1, vipType: 1, payVipType: 1,
      isFree: true, canPlay: true, isPay: 0, level: origin.level || 'p',
    });
    if (hasUrl && 'code' in out && out.code !== 200) out.code = 200;
    if (out.data.url) out.data.audioHttpsUrl = out.data.audioHttpsUrl || toHttps(out.data.url);
    if (out.data.audioUrl) out.data.audioHttpsUrl = out.data.audioHttpsUrl || toHttps(out.data.audioUrl);
  }
  out.reqId = out.reqId || (out.data && out.data.sig) || randId(32);
  return touchMeta(out);
}

async function handleDownloadInfo(obj, musicId) {
  const out = isObj(obj) ? obj : {};
  const origin = isObj(out.data) ? out.data : {};
  const audio = origin.url ? null : await fetchAudioFallback(musicId);

  if (!origin.url && !audio) {
    out.data = mergeDeep(origin, {
      isVip: 1, isFree: true, canPlay: true, isPay: 0, respCode: 200, balance: CONFIG.couponCount,
    });
    return touchMeta(out);
  }

  const base = audio || {
    url: origin.url, httpsUrl: toHttps(origin.url), bitrate: origin.bitrate || 320,
    format: origin.format || 'mp3', duration: origin.duration || 0, sig: '', p2p: '',
  };
  const br = base.bitrate || 320;
  const size = br >= 1000 ? '25.6Mb' : (br >= 300 ? '8.5Mb' : '5.2Mb');
  const ai = isObj(origin.audioInfo) ? origin.audioInfo : {};

  out.data = mergeDeep(origin, {
    url: origin.url || base.url,
    duration: origin.duration || base.duration,
    audioInfo: {
      size: ai.size || size,
      p2pAudioSourceId: ai.p2pAudioSourceId || base.p2p || randId(16),
      level: ai.level || 'p',
      bitrate: ai.bitrate || String(br),
      format: ai.format || base.format || 'mp3',
    },
    respCode: 200,
    isVip: 1,
    isFree: true,
    canPlay: true,
    isPay: 0,
  });
  return touchMeta(out);
}

/************************* 路由表 *************************/
const ROUTES = [
  { p: 'ucenter/users/pub', h: (o) => handleUser(o, false) },
  { p: 'ucenter/users/login', h: (o) => handleUser(o, true) },
  { p: 'ucenter/vip/context', h: (o) => handleUser(o, false) },
  { p: 'bdmember/rights', h: (o) => { o.data = mergeDeep(o.data || {}, RIGHTS); return o; } },
  { p: 'service/music/info', h: handleMusicInfo },
  { p: 'play/music/v2/checkRight', h: handleCheckRight },
  { p: 'playbasic/music/v2/audioUrl/baseMode', audio: true },
  { p: 'play/music/v2/audioUrl', audio: true },
  { p: 'service/base/mode/music', audio: true },
  { p: 'service/music/download/info', download: true },
  { p: 'service/music/download/config', h: handleDownloadConfig },
  { p: 'service/music/download/callback/success', h: (o) => { o.code = 200; return o; } },
  { p: 'service/music/audition', h: handleAudition },
  { p: 'rec/config/audition', h: handleAudition },
  { p: 'service/home/module', h: handleHomeModule },
  { p: 'service/home/index', h: handleHomeModule },
  { p: 'service/finds/module', h: handleHomeModule },
  { p: 'service/global/config/scene', h: handleGlobalConfig },
  { p: 'service/global/config/vipEnter', h: handleVipEnter },
  { p: 'service/global/config/mvPlayConfig', h: (o) => { o.data = mergeDeep(o.data || {}, { isVip: 1, canPlay: true }); return o; } },
  { p: 'service/banner/positions', h: emptyLike },
  { p: 'search/topic/word/list', h: emptyLike },
  { p: 'play/advert/info', h: handleAdConfig },
  { p: 'service/advert/config', h: handleAdConfig },
  { p: 'service/advert/watch', h: handleAdConfig },
  { p: 'advert/free/', h: handleAdConfig },
  { p: 'advert/earning/', h: handleAdConfig },
  { p: 'advert/fmHome/', h: handleAdConfig },
  { p: 'advert/shield/', h: emptyLike },
  { p: 'advert/vip/', h: emptyLike },
  { p: 'service/custom/splash/', h: handleAdConfig },
  { p: 'activity/splash/', h: emptyLike },
  { p: 'activity/welfare/', h: emptyLike },
  { p: 'activity/month_card/', h: emptyLike },
  { p: 'service/version/popup', h: handlePopup },
  { p: 'popup/', h: handlePopup },
  { p: 'pay/', h: emptyLike },
  { p: 'abtest/ui/info', h: emptyLike },
  { p: 'rec/feed', h: handleFeed },
];

function pickRoute(url) {
  const u = String(url || '');
  for (const r of ROUTES) if (u.indexOf(r.p) !== -1) return r;
  return null;
}

/************************* 入口 *************************/
async function main() {
  const url = ($request && $request.url) || '';
  const rawBody = $response && $response.body;
  const obj = safeParse(rawBody);

  // 非 JSON（空包/图片）原样放行
  if (!obj) { done(rawBody === undefined ? {} : { body: rawBody }); return; }

  const route = pickRoute(url);
  if (!route) { reply(obj); return; }

  try {
    let out;
    if (route.audio) out = await handleAudioUrl(obj, getMusicId(url));
    else if (route.download) out = await handleDownloadInfo(obj, getMusicId(url));
    else out = route.h(obj);
    reply(touchMeta(out || obj));
  } catch (e) {
    reply(obj);
  }
}

if (typeof $response !== 'undefined' && $response) main();
else if (typeof $request !== 'undefined' && $request) done({});
else done({});
