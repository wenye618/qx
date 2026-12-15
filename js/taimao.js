/*
金桥太茂 每日签到 · Quantumult X 修复精简版（2026-12-15）
来源改写：https://github.com/wenye618/qx/raw/refs/heads/main/js/taimao.js

修复点：
1. 只抓签到接口（/User/Checkin*）的请求体，不再把任意 /api/ 请求存成签到凭证。
2. 明确区分「已签到 / 成功 / 无效的签到规则 / 其它提示」，不再把 m=2000 当未知状态。
3. 去掉 Node、Surge、Loon、BoxJs 等 QX 用不到的分支，只保留 QX 原生接口。

[rewrite_local]
^https:\/\/m\.mallcoo\.cn\/api\/user\/User\/Checkin.* url script-request-body https://raw.githubusercontent.com/wenye618/qx/refs/heads/main/js/taimao.js

[task_local]
45 9 * * * https://raw.githubusercontent.com/wenye618/qx/refs/heads/main/js/taimao.js, tag=金桥太茂签到, img-url=https://raw.githubusercontent.com/Koolson/Qure/master/IconSet/mini/Shopping.png

[mitm]
hostname = m.mallcoo.cn
*/

const NAME = "金桥太茂";
const KEY = "taimao_body";
const API = "https://m.mallcoo.cn/api/user/User/CheckinV2";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_7_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.71(0x18004730) NetType/WIFI Language/zh_CN";

if (typeof $request !== "undefined") {
    capture();
} else {
    checkIn();
}

function parse(text) {
    try {
        return JSON.parse(text);
    } catch (e) {
        return null;
    }
}

function notify(subtitle, body) {
    $notify(NAME, subtitle, body || "");
    console.log("[ " + NAME + " ] " + subtitle + "\n" + (body || ""));
}

function capture() {
    const url = $request.url || "";
    const body = $request.body || "";
    const obj = parse(body);

    if (/\/api\/user\/User\/Checkin/i.test(url) && obj && obj.Header && obj.Header.Token) {
        if ($prefs.valueForKey(KEY) !== body) {
            $prefs.setValueForKey(body, KEY);
            notify("凭证已更新", "已抓到签到请求，可手动运行任务测试。");
        }
    }
    $done();
}

function checkIn() {
    const body = $prefs.valueForKey(KEY);

    if (!body) {
        notify("签到失败", "未找到凭证：请打开金桥太茂小程序，在签到页点一次签到后再运行任务。");
        $done();
        return;
    }

    $task.fetch({
        url: API,
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "User-Agent": UA
        },
        body: body
    }).then(function (res) {
        const data = res.body || "";
        const obj = parse(data);

        if (!obj) {
            notify("解析失败", "服务器返回异常：" + data.slice(0, 120));
            $done();
            return;
        }

        const d = obj.d || {};
        const msg = d.Msg || obj.e || "";
        const title = d.Title || "";

        if (obj.m === 1 || msg.indexOf("成功") > -1) {
            notify("签到成功", title ? msg + "\n" + title : msg);
        } else if (obj.m === 2054 || msg.indexOf("已签到") > -1 || msg.indexOf("已经签到") > -1) {
            notify("今日已签到", msg);
        } else if (msg.indexOf("无效的签到规则") > -1) {
            notify("签到被拒：无效的签到规则", "请在小程序签到页重新点一次签到让脚本重抓凭证；若仍报此错，说明太茂当前没有生效的签到活动。");
            console.log(data);
        } else {
            notify("签到提示", msg || "状态未知，请查看日志");
            console.log(data);
        }
        $done();
    }, function (err) {
        notify("请求失败", err && err.message ? err.message : String(err));
        $done();
    });
}
