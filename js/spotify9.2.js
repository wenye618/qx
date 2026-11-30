#!name=Spotify 解锁 Premium（2026.11 版 / 适配 Spotify 9.2.x）
#!desc=QX 用。解账户属性(nebula) + 远程配置(remote-config) + 去搜索/滚动/首页广告。音质不能设为"超高"；建议先登录再开脚本
#!author=Amlabort（脚本）+ app2smile（header 脚本）
#!homepage=https://github.com/Amlabort/MY_clash
#!icon=https://raw.githubusercontent.com/Koolson/Qure/master/IconSet/Color/Spotify.png
#############################################
# 为什么换这一版：Spotify 9.2 起播放器判定的产品状态来自 nebula/v1/configuration/attributes(GET)，
# 老的 bootstrap+customize(POST) 改写只改 UI 不改播放器，且 nebula 请求默认 304 无 body 可改。
# 本配置额外做了：nebula / remote-config 请求头删 If-None-Match（拿 200 完整包）+ 对应响应体改写。
#############################################

hostname = spclient.wg.spotify.com, *spclient.spotify.com

# ---- 1) 让 nebula / remote-config 返回 200 完整包体（关键，不删就 304 空包）----
^https:\/\/(spclient\.wg\.spotify\.com|.*-spclient\.spotify\.com(:443)?)\/nebula\/v.\/configuration\/attributes url script-request-header https://raw.githubusercontent.com/app2smile/rules/master/js/spotify-qx-header.js
^https:\/\/(spclient\.wg\.spotify\.com|.*-spclient\.spotify\.com(:443)?)\/remote-config-resolver\/v.\/configuration url script-request-header https://raw.githubusercontent.com/app2smile/rules/master/js/spotify-qx-header.js

# ---- 2) 核心：账户属性改写（type/catalogue/player-license=premium, ads=false, offline=true ...）----
^https:\/\/(spclient\.wg\.spotify\.com|.*-spclient\.spotify\.com(:443)?)\/(bootstrap\/v1\/bootstrap|nebula\/v1\/configuration\/attributes) url script-response-body https://raw.githubusercontent.com/Amlabort/MY_clash/refs/heads/main/files/lpx/js/261110-spot.js

# ---- 3) 远程配置改写（播放能力/广告频率等开关）----
^https:\/\/(spclient\.wg\.spotify\.com|.*-spclient\.spotify\.com(:443)?)\/remote-config-resolver\/v.\/configuration url script-response-body https://raw.githubusercontent.com/Amlabort/MY_clash/refs/heads/main/files/lpx/js/spot-remote.js

# ---- 4) 去广告（搜索 / 首页滚动 / 首页默认）----
^https:\/\/(spclient\.wg\.spotify\.com|.*-spclient\.spotify\.com(:443)?)\/browsita\/v.\/browse url script-response-body https://raw.githubusercontent.com/Amlabort/MY_clash/refs/heads/main/files/lpx/js/spot-NoSearchAd.js
^https:\/\/(spclient\.wg\.spotify\.com|.*-spclient\.spotify\.com(:443)?)\/scrollsita\/v.\/scroll\/spotify url script-response-body https://raw.githubusercontent.com/Amlabort/MY_clash/refs/heads/main/files/lpx/js/spot-NoScrollAd.js
# 首页 default 去广告（可选，按需打开）
# ^https:\/\/(spclient\.wg\.spotify\.com|.*-spclient\.spotify\.com(:443)?)\/casita\/v.\/home\/default url script-response-body https://raw.githubusercontent.com/Amlabort/MY_clash/refs/heads/main/files/lpx/js/spot-NoHomeAd.js

# ---- 5) 歌手页 / 专辑页展示修正（platform=iphone → ipad，可选）----
# ^https:\/\/(spclient\.wg\.spotify\.com|.*-spclient\.spotify\.com(:443)?)\/(artistview\/v1\/artist|album-entity-view\/v2\/album)\/ url script-request-header https://raw.githubusercontent.com/app2smile/rules/master/js/spotify-json.js
