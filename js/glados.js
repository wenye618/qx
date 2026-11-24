/**
 * Quantumult X GLaDOS 每日剩余天数查询与签到提醒脚本
 * 仓库路径: https://github.com/wenye618/qx/tree/main/js
 *
 * [rewrite_local]
 * ^https:\/\/glados\.cloud\/api\/user\/(status|checkin) url script-request-header https://raw.githubusercontent.com/wenye618/qx/main/js/glados.js
 *
 * [task_local]
 * 0 6 * * * https://raw.githubusercontent.com/wenye618/qx/main/js/glados.js, tag=GLaDOS每日状态提醒, enabled=true
 *
 * [mitm]
 * hostname = glados.cloud
 */

const SCRIPT_NAME = "GLaDOS 状态提醒";
const COOKIE_KEY = "glados_cookie";
const UA_KEY = "glados_ua";
const CHECKIN_URL = "https://glados.cloud/console/checkin";

const isGetCookie = typeof $request !== "undefined";

if (isGetCookie) {
  getCookie();
} else {
  checkStatus();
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
      $notify(SCRIPT_NAME, "Cookie 更新成功", "已保存最新登录凭证，每天上午 6 点将推送剩余天数。");
      console.log(`[${SCRIPT_NAME}] Cookie 保存成功: ${cookie}`);
    } else {
      $notify(SCRIPT_NAME, "Cookie 保存失败", "写入本地存储异常，请检查 QX 权限。");
    }
  } catch (err) {
    console.log(`[${SCRIPT_NAME}] 获取 Cookie 异常: ${err}`);
  }
  $done({});
}

async function checkStatus() {
  const cookie = $prefs.valueForKey(COOKIE_KEY);
  if (!cookie) {
    $notify(
      SCRIPT_NAME,
      "未找到 Cookie",
      "请先开启重写与 MITM，点击此通知登录网页获取凭证。",
      { "open-url": CHECKIN_URL }
    );
    $done();
    return;
  }

  const ua =
    $prefs.valueForKey(UA_KEY) ||
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

  const statusRequest = {
    url: "https://glados.cloud/api/user/status",
    method: "GET",
    headers: {
      "Cookie": cookie,
      "User-Agent": ua,
      "Origin": "https://glados.cloud",
      "Referer": CHECKIN_URL
    }
  };

  try {
    const resp = await $task.fetch(statusRequest);
    const data = JSON.parse(resp.body || "{}");

    if (data.code === -2 || resp.statusCode === 401 || resp.statusCode === 403) {
      $notify(
        SCRIPT_NAME,
        "登录凭证已失效",
        "点击此通知打开网页重新登录，以刷新 Cookie。",
        { "open-url": CHECKIN_URL }
      );
      console.log(`[${SCRIPT_NAME}] Cookie 已失效，状态码: ${resp.statusCode}`);
      $done();
      return;
    }

    if (data && data.data && data.data.leftDays !== undefined) {
      const leftDays = Math.floor(Number(data.data.leftDays));
      const detail = `当前账号剩余 ${leftDays} 天，点击此通知可直接跳转网页手动签到。`;
      $notify(
        SCRIPT_NAME,
        `剩余 ${leftDays} 天`,
        detail,
        { "open-url": CHECKIN_URL }
      );
      console.log(`[${SCRIPT_NAME}] 查询成功，当前剩余 ${leftDays} 天`);
    } else {
      $notify(
        SCRIPT_NAME,
        "状态解析异常",
        `接口返回未包含天数信息，请检查网络或网页状态。`,
        { "open-url": CHECKIN_URL }
      );
      console.log(`[${SCRIPT_NAME}] 异常响应: ${resp.body}`);
    }
  } catch (err) {
    const errMsg = err && err.error ? err.error : String(err);
    $notify(SCRIPT_NAME, "状态查询出错", errMsg);
    console.log(`[${SCRIPT_NAME}] 请求异常: ${errMsg}`);
  }

  $done();
}
