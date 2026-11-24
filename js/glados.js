/**
 * Quantumult X GLaDOS 自动签到与 Cookie 获取单文件脚本
 * 仓库路径: https://github.com/wenye618/qx/tree/main/js
 *
 * [rewrite_local]
 * ^https:\/\/glados\.cloud\/api\/user\/(status|checkin) url script-request-header https://raw.githubusercontent.com/wenye618/qx/main/js/glados.js
 *
 * [task_local]
 * 0 6 * * * https://raw.githubusercontent.com/wenye618/qx/main/js/glados.js, tag=GLaDOS每日签到, enabled=true
 *
 * [mitm]
 * hostname = glados.cloud
 */

const SCRIPT_NAME = "GLaDOS 签到";
const COOKIE_KEY = "glados_cookie";
const UA_KEY = "glados_ua";

const isGetCookie = typeof $request !== "undefined";

if (isGetCookie) {
  getCookie();
} else {
  checkIn();
}

function getCookie() {
  try {
    const headers = $request.headers || {};
    const cookie = headers["Cookie"] || headers["cookie"];
    const ua = headers["User-Agent"] || headers["user-agent"] || "";

    if (!cookie) {
      $done({});
      return;
    }

    const oldCookie = $prefs.valueForKey(COOKIE_KEY);
    if (oldCookie === cookie) {
      $done({});
      return;
    }

    const savedCookie = $prefs.setValueForKey(cookie, COOKIE_KEY);
    if (ua) {
      $prefs.setValueForKey(ua, UA_KEY);
    }

    if (savedCookie) {
      $notify(SCRIPT_NAME, "Cookie 获取成功", "已保存登录凭证，后续将每天自动签到。");
      console.log(`[${SCRIPT_NAME}] Cookie 保存成功: ${cookie}`);
    } else {
      $notify(SCRIPT_NAME, "Cookie 保存失败", "写入本地存储异常，请检查 QX 权限。");
    }
  } catch (err) {
    console.log(`[${SCRIPT_NAME}] 获取 Cookie 异常: ${err}`);
  }
  $done({});
}

async function checkIn() {
  const cookie = $prefs.valueForKey(COOKIE_KEY);
  if (!cookie) {
    $notify(SCRIPT_NAME, "未找到 Cookie", "请先开启重写与 MITM，在浏览器登录 glados.cloud 获取凭证。");
    $done();
    return;
  }

  const ua =
    $prefs.valueForKey(UA_KEY) ||
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

  const baseHeaders = {
    "Cookie": cookie,
    "User-Agent": ua,
    "Origin": "https://glados.cloud",
    "Referer": "https://glados.cloud/console/checkin"
  };

  const checkinRequest = {
    url: "https://glados.cloud/api/user/checkin",
    method: "POST",
    headers: Object.assign({}, baseHeaders, {
      "Content-Type": "application/json;charset=UTF-8"
    }),
    body: JSON.stringify({ token: "glados.cloud" })
  };

  try {
    const checkinResp = await $task.fetch(checkinRequest);
    const checkinData = JSON.parse(checkinResp.body || "{}");

    if (checkinData.code === -2 || checkinResp.statusCode === 401 || checkinResp.statusCode === 403) {
      $notify(SCRIPT_NAME, "签到失败：Cookie 已失效", "请重新打开 glados.cloud 刷新登录凭证。");
      $done();
      return;
    }

    let msg = checkinData.message || "未知状态";
    if (msg.includes("Checkin! Got")) {
      msg = `签到成功（${msg}）`;
    } else if (msg.includes("Repeats")) {
      msg = "今日已签到，无需重复操作";
    }

    const leftDays = await fetchLeftDays(baseHeaders);
    const detail = leftDays !== null ? `${msg}，当前剩余 ${leftDays} 天` : msg;

    $notify(SCRIPT_NAME, "执行完成", detail);
    console.log(`[${SCRIPT_NAME}] ${detail}`);
  } catch (err) {
    const errMsg = err && err.error ? err.error : String(err);
    $notify(SCRIPT_NAME, "签到请求出错", errMsg);
    console.log(`[${SCRIPT_NAME}] 请求异常: ${errMsg}`);
  }

  $done();
}

async function fetchLeftDays(baseHeaders) {
  const statusRequest = {
    url: "https://glados.cloud/api/user/status",
    method: "GET",
    headers: baseHeaders
  };

  try {
    const statusResp = await $task.fetch(statusRequest);
    const statusData = JSON.parse(statusResp.body || "{}");
    if (statusData && statusData.data && statusData.data.leftDays !== undefined) {
      return Math.floor(Number(statusData.data.leftDays));
    }
  } catch (err) {
    console.log(`[${SCRIPT_NAME}] 查询剩余天数失败: ${err}`);
  }
  return null;
}