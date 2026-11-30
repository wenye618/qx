#!name=Spotify 解锁 Premium
#!desc=2026.11 可用：解锁 Premium 标识/离线/高品质开关、去播放广告、歌手&专辑页正常、去随机播放。限制：音质不能设为"超高"，建议先登录再开脚本
#!author=app2smile（脚本）+ fmz200（广告 reject 补充）
#!homepage=https://github.com/app2smile/rules
#!icon=https://raw.githubusercontent.com/Koolson/Qure/master/IconSet/Color/Spotify.png
#############################################
# 用法：Quantumult X → 设置 → 重写 → 引用 → 添加本文件 raw 链接，或直接把下面内容贴进本地重写
# 需要 iOS 15+；全程开启 QX；装好后杀掉 Spotify 重进（必要时重装 App 清缓存）
# MITM 证书必须已安装并在"证书信任设置"里信任，否则脚本不生效
#############################################

hostname = spclient.wg.spotify.com, *spclient.spotify.com

# 1) 删除 If-None-Match，让 customize 接口返回 200 完整包体，脚本才能改写
^https:\/\/(spclient\.wg\.spotify\.com|.*-spclient\.spotify\.com(:443)?)\/user-customization-service\/v1\/customize$ url script-request-header https://raw.githubusercontent.com/app2smile/rules/master/js/spotify-qx-header.js

# 2) 核心：protobuf 改写 accountAttributes（type=premium / ads=false / offline=true / high-bitrate=true ...）
^https:\/\/(spclient\.wg\.spotify\.com|.*-spclient\.spotify\.com(:443)?)\/(bootstrap\/v1\/bootstrap|user-customization-service\/v1\/customize)$ url script-response-body https://raw.githubusercontent.com/app2smile/rules/master/js/spotify-proto.js

# 3) 歌手页 / 专辑页：platform=iphone 改成 ipad，修正列表展示与曲目可点
^https:\/\/(spclient\.wg\.spotify\.com|.*-spclient\.spotify\.com(:443)?)\/(artistview\/v1\/artist|album-entity-view\/v2\/album)\/ url script-request-header https://raw.githubusercontent.com/app2smile/rules/master/js/spotify-json.js

# 4) 兜底：直接 reject 广告请求（可选，删掉也不影响解锁）
^https:\/\/gae2-spclient\.spotify\.com:443\/ad url reject
