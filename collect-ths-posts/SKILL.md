---
name: collect-ths-posts
description: |
  采集同花顺投顾社区（t.10jqka.com.cn）某个博主的历史文本帖，产出结构化数据集（posts.json / posts.csv / posts.md / 按年拆分 / README），
  支持定期重抓 + 删帖判定（id diff + 定点回捞 + 阳性对照，被删帖全文存档）和配图批量下载。
  覆盖「网页版主页只显示 10 条、无法翻页」的限制——主页接口 get_by_uid 每页硬上限 10 条且 end_time 游标在服务端恒返回空，
  真正能回溯全量历史的是 legacy 接口 /lgt/post/open/api/user/post（用 pid 游标严格小于翻页，每页 15 条）。

  触发条件：
  - 用户给出同花顺投顾/社区博主主页链接（t.10jqka.com.cn/lgt/user_page/?user_code=...）要求"把帖子都抓下来/抓全历史"
  - 用户发同花顺 App 博主主页截图（昵称+粉丝数+动态条数）要求采集该博主帖子
  - 用户要求采集某投顾博主的历史动态/复盘帖/短观点
  - 用户问同花顺社区帖子怎么批量抓、为什么只能看到 10 条、能不能翻页
  - 用户要求"再抓一次/更新一下某博主的帖子"、问博主是不是删帖了、要把帖子配图（复盘图/持仓截图）下载下来

  不适用：抖音/雪球/东方财富/淘股吧等其他平台的同名博主（ID 体系与接口完全不同）。
---

# 采集同花顺投顾博主历史帖

## 工作流

### 第 1 步：定位博主（拿到 user_code / uid）

**已知 user_code**（主页链接里有）：

```bash
NODE_PATH=$(npm root -g) node scripts/ths_locate.js --user_code=<user_code>
```

输出 uid、昵称、粉丝数、动态数、简介、置顶帖 id。

**只有昵称 / 只有 App 截图**：从**同花顺话题页**反查。搜索引擎能索引到话题页，而话题 feed 的作者字段带 uid 和 user_code：

1. 用 web_search 搜 `"<昵称>" 同花顺 投顾`，或 `site:t.10jqka.com.cn "<昵称>"`
2. 命中形如 `https://t.10jqka.com.cn/lgt/main/frontend-main-service/topic/index.html?code=T57ifdl` 的链接 → 记下 `code`
3. 跑：

```bash
NODE_PATH=$(npm root -g) node scripts/ths_locate.js --nickname=<昵称> --codes=<code1>,<code2>
```

话题流里 `items[].author = { id, name, jump_url }`，`id` 即 uid，`jump_url` 里带 `user_code`。

话题码还有第二个来源：帖子正文里的 `<hx_topic>topicName:xxx,topicCode:Txxxxxx</hx_topic>`，以及正文里 `#话题名#` 形式（话题名可再拿去搜 code）。

> 若话题页搜不到，可退而求其次：拿到 user_code 后先用 `get_by_uid` 拿最新 10 条，从正文的 `<hx_topic>` 反解话题码，再回来定位。

### 第 2 步：全量采集

```bash
NODE_PATH=$(npm root -g) node scripts/ths_collect.js \
  --uid=<uid> --user_code=<user_code> --fid=0 --maxpages=400 --out=history_enriched.json
```

- `fid` 传 `0` 即可（该用户的 fid 用任意值都返回同一批数据）
- 脚本内部自动按 `pid` 游标翻页直到取空，并批量补齐转发数
- 每页 15 条，300~2000 条的博主大约 20~140 页、1~4 分钟

### 第 3 步：格式化交付

```bash
python3 scripts/ths_format.py history_enriched.json <输出目录> \
  --author=<昵称> --user_code=<user_code> --uid=<uid> --fid=0 --platform_posts=<平台显示的动态数>
```

产出 `posts.json` / `posts.csv` / `posts.md` / `posts_by_year/*.md` / `README.md`。

想额外补**最近 10 条的点赞数**，先抓一次主页接口再传 `--like_from=`：

```
POST /user_center/open/api/content/v2/get_by_uid  {"user_code":"<code>","content_types":["post"]}
```

（该响应的 `data.contents[].stat.like_num` 只有最近 10 条有；历史帖点赞数 web 端无接口可批量取，别承诺全量点赞数。）

### 第 4 步（可选）：完整性交叉校验

用「话题页」这条独立链路复核，确认 legacy 翻页没漏帖：

```bash
NODE_PATH=$(npm root -g) node scripts/ths_verify.js --uid=<uid> --codes=<code,...> --data=history_enriched.json
```

输出 `missing_from_dataset`，为空即无遗漏。

### 第 5 步（重抓时必做）：删帖判定 + 存档

博主会删帖（小辉哥打首板实测：10-23→10-27 累计删 35 条，10-30→12-15 又删 5 条）。重抓时**新文件另起名，不覆盖旧的** `history_enriched_<日期>.json`，然后：

```bash
NODE_PATH=$(npm root -g) node scripts/ths_probe_deleted.js --uid=<uid> --user_code=<user_code> \
  --old=history_enriched_<上次>.json --new=history_enriched_<本次>.json --archive=posts_deleted.json
```

- 对每条「旧有新无」的 id 用 `pid=id+1` 定点回捞：不在返回里 → `GONE_FROM_LIST`（已删/隐藏）；在 → 分页漏采
- 同时对新库最新 12 条做阳性对照，**对照没全中就不能下"已删"结论**
- 已消失帖的原始响应全文合并进 `posts_deleted.json`（跨多次累计，按 id 去重）。汇报时说明删了哪些，别当"从未存在"
- 平台显示的「动态」数有滞后和口径差，不能拿来判断增删，只认 id 集合 diff

### 第 6 步（可选）：下载配图

```bash
python3 scripts/ths_images.py <输出目录>/posts.json <输出目录>/images [--since=2026-01-01] [--until=...]
```

图床 `u.thsi.cn` 可直接 GET（不用浏览器）。文件名 `<日期>_<帖子id>_<序号>_<md5(url)前8位>.jpg`，已存在跳过，可反复跑做增量；失败清单写 `images/_failed.json`。图里多是复盘表、持仓截图，要读内容再用看图工具。

## 硬性环境要求

- **必须用无头 Chrome 在同源页面里 fetch**。裸 `curl` 打 `t.10jqka.com.cn` 一律 403（Nginx forbidden），GET 会跳 chameleon 验证页。脚本已用 CDP 解决，无需逆向 chameleon。
- **需要全局 npm 包 `ws`**，运行时加 `NODE_PATH=$(npm root -g)`；没有就 `npm i -g ws`。
- Chrome 路径自动探测（Google Chrome / Chromium / Edge），可用 `THS_CHROME=/path/to/chrome` 覆盖。
- 全程只读、不登录、不需要任何用户凭据。

## 必须知道的约束（别再重复踩）

| 现象 | 结论 |
|---|---|
| 主页 `get_by_uid` 只回 10 条 | 服务端硬上限，正常 |
| 主页 `end_time` 游标传什么都返回空 | **服务端缺陷**，各种格式（数字/日期串/秒/毫秒/驼峰 `endTime`）+ 一堆替代游标名（`ctime`/`last_id`/`cursor`/`offset`/`page`/`start_time`…）全试过，均无效或被忽略 |
| legacy 接口 `page=2` 返回空 | 正常，**必须用 `pid` 游标**而不是 page |
| legacy 接口 `page_size=100` 仍只回 15 条 | 每页硬上限 15 |
| legacy 接口 `type` 参数 | 被忽略，传什么都返回同一批 |
| legacy 接口缺参数 | 报 `param error`，`uid`+`fid`+`page`+`page_size`+`type` 缺一不可 |
| 参数驼峰（`userCode`/`userId`） | 返回空，只有 `user_code` / `user_id` 有效 |
| `content_types` 组合 | 服务端总上限 10 条，不是每类型 10 条；`short`/`notice`/`answer`/`live`/`report`/`news` 单独查通常为 0 |
| 移动端模拟（iPhone UA + 390×844 + 触摸） | **完全无效**，接口集合与返回条数与桌面一致 |
| 视频帖 | 在 `705xxxxxx` 另一套 id 空间，`content_types=["article"]` 才暴露；legacy 接口不返回视频帖 |
| 话题 feed | 用 `recommend_list` 才有量（`feed_list` 常常只回 5 条），分页 `page`+`page_size=15` |

## 输出交付规范

采集完成后向用户交付：`posts.json`（结构化）、`posts.csv`（表格）、`posts.md`（可读）、`posts_by_year/`（分年），并用 `<deliver-assets>` 附上文件。

汇报时必须如实说明：

- 实得条数与覆盖区间
- **点赞数只有最近 10 条**（若用户关注热度）
- 平台显示的「动态」数与文本帖条数的差额来自其它内容类型（视频/长文等）或已删除动态
- 若做过话题页校验，明确给出结论（无遗漏 / 缺失清单）

## 更详细的接口清单

见 `references/api-notes.md`：全部接口路径、参数规则、返回字段、type 数值映射、以及已证伪的死路清单。
