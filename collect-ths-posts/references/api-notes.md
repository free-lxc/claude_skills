# 同花顺投顾社区接口速查

所有请求都必须在**同花顺页面同源上下文**里发起（无头 Chrome + CDP `fetch`），裸 curl 会被 Nginx 403。
参数名一律 **snake_case**（驼峰返回空）。

## 目录

- [A. 可用接口](#a-可用接口)
- [B. 已证伪 / 无用的路径](#b-已证伪--无用的路径)
- [C. 返回字段与 type 映射](#c-返回字段与-type-映射)
- [D. 反爬机制](#d-反爬机制)
- [E. 定位博主的几种途径](#e-定位博主的几种途径)

---

## A. 可用接口

### A1. 主采集接口（唯一能回溯全量历史）

```
GET https://t.10jqka.com.cn/lgt/post/open/api/user/post
    ?callback=cb&uid=<uid>&fid=<fid>&page=1&page_size=15&type=post[&pid=<游标>]
```

| 参数 | 说明 |
|---|---|
| `uid` | 用户 uid（必需） |
| `fid` | 任意值（传 `0` 亦可），必需但不被真正使用 |
| `page` / `page_size` | 必需但被服务端忽略（每页硬上限 15） |
| `type` | 必需但被服务端忽略 |
| `pid` | **真游标** = 上一页最小 id，服务端按 `pid` 严格小于继续往前翻 |
| `callback` | JSONP 回调名，可省 |

响应：`{ status_code: 0, data: [ { id, pid, uid, fid, type, biz_type, content, ctime, mtime, ext, forum, stat, content_id, jump_url, pc_jump_url, user, ... } ] }`

- `ctime` / `mtime` 是**秒**级时间戳（主页接口那个是毫秒，注意区分）
- `ext.att_img.img_urls` 图片列表、`ext.att_forum.forum_list` 关联股吧、`ext.att_share` 认证信息
- `forum` = 发帖所在股吧（`code` 股票代码、`name` 名称、`url`）
- `stat.reply` = 评论数；`stat.like` 恒为 0
- 只返回**文本类**帖子（讨论 / 投顾短观点 / 同顺号长文 / 转发 / 图片帖），不含视频帖

### A2. 账号信息

```
GET https://t.10jqka.com.cn/user_center/open/api/user/v1/get_info?is_audit=true&user_code=<code>
-> data.user_id, data.fid, data.nickname, data.fans_count, data.post_count,
   data.description, data.identity, data.sex, data.ip_location,
   data.contents[0] = 置顶帖
```

### A3. 主页最新 10 条（带点赞数）

```
POST https://t.10jqka.com.cn/user_center/open/api/content/v2/get_by_uid
{"user_code":"<code>","content_types":["post"]}
-> data.contents[10] + data.end_time
```

- 每页硬上限 10 条
- `data.contents[].stat.like_num / comment_num / forward_num` —— **点赞数只有这一路能拿到，且仅最近 10 条**
- `data.end_time` 是本页最旧帖 ctime − 1000ms，但服务端对任何 `end_time` 都返回空列表（见 B 节）

### A4. 转发数（批量）

```
GET https://community.touzime.com/lgt/count/open/api/v1/list
    ?app=community&field=forward&key=group_post_<pid>,group_post_<pid>,...
-> data["group_post_<pid>"] = 转发数
```

- `field` **只支持 `forward`**；`like` / `like_num` / `fav` / `reply` 均返回「应用属性不支持」
- `key` 可逗号分隔批量，建议每批 100 个

### A5. 话题页（定位博主 + 交叉校验两用）

```
GET https://t.10jqka.com.cn/lgt/topic/open/api/topic_info/v3/recommend_list
    ?code=<话题码>&page=N&page_size=15&query_type=feed
GET https://t.10jqka.com.cn/lgt/topic/open/api/topic_info/v3/feed_list
    ?code=<话题码>&page=N&page_size=15&query_type=feed
```

- **`recommend_list` 才有量**，`feed_list` 常常只回 5 条；`query_type` 取 `feed` 与 `recommend` 都要试
- `data.list_feed[]` / `data.list_recommend[]`，`data.has_next` 控制翻页
- 条目含 `info.id` / `info.time` / `author.id` / `author.name` / `author.jump_url`（带 user_code）/ `stat.like_num` / `abstract.content`

```
GET https://t.10jqka.com.cn/lgt/topic/open/api/topic_info/v1/topic?code=<话题码>
-> data.fid, data.code, data.title, data.ctime, data.mtime, data.talk_num, data.user_id
GET https://t.10jqka.com.cn/lgt/topic/open/api/topic_info/v1/topic?fid=<fid>
-> 可由 fid 反查 code
```

### A6. 帖子详情

```
GET https://c.10jqka.com.cn/lgt/post/open/api/post/info/get?content_id=<contentId>
-> data.post（正文/forum/user/relationCode.ztUrl）
   data.relate_forum（所属股吧）
```

### A7. 股吧 feed（仅最近约 3 天，做不了历史）

```
GET https://t.10jqka.com.cn/lgt/post/open/api/forum/content/v1/hot_feed
    ?page=N&page_size=15&code=<股票代码>&market_id=<33深|17沪>[&last_score=<游标>]
```

`page_size` 上限 15。`/lgt/post/open/api/forum/content/v1/recent` 恒返回空 feed。

### A8. 其它

```
GET https://c.10jqka.com.cn/lgt/cache/open/api/forum/v2/index?code=<股票>&source=stock&market_id=<33|17>
-> data.forum.fid（股票股吧 fid）、data.function_configs.related_scenes（scene_code）

GET https://t.10jqka.com.cn/m/channel/getChannelFeedList/?fid=<fid>&id=<游标>&limit=20&sort=up|down
-> 多数用户为空（"没有更多了"）
```

---

## B. 已证伪 / 无用的路径

**别再重试**：

| 尝试 | 结果 |
|---|---|
| 裸 `curl -X POST` 打 `t.10jqka.com.cn` | 403 `Nginx forbidden`（IPv4/IPv6、完整浏览器头、sec-* 头均无效）；GET 返回 chameleon 跳转页 |
| `end_time` 游标（任意格式） | 恒返回空列表 —— 服务端缺陷，非调用姿势问题 |
| `ctime`/`mtime`/`time`/`last_ctime`/`from_ctime`/`last_id`/`end_id`/`cursor`/`offset`/`page`/`page_index`/`page_size`/`limit`/`count`/`size`/`num`/`start_time`/`begin_time`/`from_time`/`max_time`/`min_time`/`date_start`/`date_end` 当游标 | 全部被忽略，仍返回第 1 页 |
| `content_types` 取 `short`/`notice`/`answer`/`live`/`report`/`news` 单独查 | 基本为 0 条 |
| `content_types` 组合（如 `["post","short"]`） | 服务端总上限 10 条，不是每类型 10 条 |
| 驼峰参数 `userCode`/`userId`/`contentTypes`/`endTime` | 返回空 |
| 移动端模拟（`Emulation.setUserAgentOverride` iPhone + `setDeviceMetricsOverride` 390×844 + `setTouchEmulationEnabled`） | 接口集合与返回条数与桌面**完全一致**，无额外接口 |
| `/user_center/open/api/content/v1/get_by_uid`（GET/POST） | 404，v1 已下线 |
| `/lgt/post/open/api/user/post` 只传 `user_code` | `param error`；必须 `uid`+`fid`+`page`+`page_size`+`type` |
| `/m/channel/getChannelFeedList/` 换 code/fid/uid | 忽略入参，返回默认频道流或空 |
| `/lgt/post/open/api/forum/content/v1/recent` | 需 `code`+`market_id`+`page`+`page_size` 才不报错，但 feed 恒空 |
| `/lgt/topic/open/api/topic_info/v1\|3/topic_list` | 404 |
| `/lgt/topic/open/api/topic_info/v1/topic?fid=<用户fid>` | data 为空 |
| `/m/channel/serviceSearchNew/?type=1..4` | errorCode 101（是投顾**服务**搜索，不是用户/帖子搜索） |
| `/lgt/hotmodules/auth/api/recommend/v1/aggregate` | unauthorized |
| `https://t.10jqka.com.cn/002580/` | 实为「同顺号创作平台」，不是股吧 |
| `sitemap.xml` | 875KB 但全是 2023 年的旧 pid 页，与目标用户无关 |
| `personal-homepage.html?userid=<uid>` | 302 回 `/lgt/user_page/` |
| `community_home.html` / `/lgt/community/` 直接 fetch | 403 |

---

## C. 返回字段与 type 映射

legacy 接口的 `type` 是数字：

| type | 含义 | 特征 |
|---|---|---|
| 1 | 论股堂讨论 | 纯文本为主，`ext.att_img` 少量 |
| 3 | 投顾短观点 | 多带图（`ext.att_img.img_urls` 非空） |
| 6 | 同顺号长文 | `ext.att_share` 有认证信息 |
| 2 | 图片帖 | 正文空，仅图片 |
| 0 | 转发 | `ext.att_forward_detail` |

正文标签：

| 标签 | 含义 | 清洗为 |
|---|---|---|
| `<hx_stock>stockName:X,stockCode:Y,market:Z</hx_stock>` | 个股 | `[X(Y)]` |
| `<span data-hx-tag="stock" data-code= data-name= data-market=>$X(Y)$</span>` | 个股 | `[X(Y)]` |
| `<hx_topic>topicName:X,topicCode:Txxxxxx</hx_topic>` | 话题 | `【话题：X】`（**话题码线索**） |
| `<hx_at>userId:..,userName:..</hx_at>` | @提及 | `@昵称` |
| `<img class="emojiface" title="[送花]" src="..">` | 表情 | `[表情:送花]` |

正文里还有 `#话题名#` 形式的纯文本话题标记，可用来搜对应的话题码。

---

## D. 反爬机制

- 站点 `t.10jqka.com.cn` 由 chameleon 做设备指纹校验：裸请求 403 / 跳验证页
- 绕过方式（本 skill 采用）：本机无头 Chrome 加载任意同花顺页面，在**同源上下文**里 `fetch`，浏览器自动带 `v` cookie
- 不需要逆向 chameleon.js（`chameleon.min.js` 体积大且易变）
- 全程只读，不需要登录态

---

## E. 定位博主的几种途径

1. **已知 user_code** → `ths_locate.js --user_code=`
2. **搜索引擎索引到同花顺话题页** → 话题 feed 的 `author.id` / `author.jump_url`
   - 搜索式样：`"<昵称>" 同花顺 投顾`、`site:t.10jqka.com.cn "<昵称>"`
   - 话题页 URL 两种形态：
     - `https://t.10jqka.com.cn/m/topic/index.html?code=Txxxxxx`
     - `https://t.10jqka.com.cn/lgt/main/frontend-main-service/topic/index.html?code=Txxxxxx`
3. **帖子正文里的 `<hx_topic>`** → 拿到话题码后回到途径 2
4. **正文里的 `#话题名#`** → 用话题名去搜对应话题码
5. 话题码是 7 位随机串（如 `T57ifdl`），**无法暴力枚举**，只能靠上面几条获得

---

## F. 已验证样本

| 博主 | user_code | uid | 实得文本帖 | 跨度 |
|---|---|---|---|---|
| 全能的野人 | `yyktkkw6cx88m6b2056ca` | 639669238 | 2162 | 2022-10-21 ~ 2026-10-22 |
| 小辉哥打首板 | `uqanij8hjevgte6b52dfa` | 323698125 | 310 | 2022-07-20 ~ 2026-10-23 |

两者均通过话题页链路交叉校验，`missing_from_dataset` 为空。
