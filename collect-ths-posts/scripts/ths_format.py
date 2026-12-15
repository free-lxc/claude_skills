#!/usr/bin/env python3
"""
把 ths_collect.js 采集到的原始数据整理成交付件：
  posts.json / posts.csv / posts.md / posts_by_year/*.md / README.md

用法:
  python3 ths_format.py <history_enriched.json> <输出目录> \
      --author=小辉哥打首板 --user_code=xxx --uid=123 --fid=0 [--platform_posts=326] [--like_from=<p1_raw.json>]

正文清洗规则：hx_stock / data-hx-tag=stock → [名称(代码)]；hx_topic → 【话题：xxx】；
hx_at → @昵称；img → [表情:xx]；<br> → 换行；其余标签剥离。
"""
import json, re, html, csv, os, sys, datetime, collections

TYPE_NAME = {
    0: "转发", 1: "论股堂讨论", 2: "图片帖", 3: "投顾短观点(带图)",
    4: "问答", 5: "公告", 6: "同顺号长文",
}

TAG_RE = re.compile(r'<span[^>]*data-hx-tag="stock"[^>]*data-code="([^"]*)"[^>]*data-name="([^"]*)"[^>]*data-market="([^"]*)"[^>]*>.*?</span>', re.S)
HX_STOCK_RE = re.compile(r'<hx_stock>stockName:([^,]*),stockCode:([^,]*),market:(\d+)</hx_stock>')
HX_TOPIC_RE = re.compile(r'<hx_topic>topicName:([^,]*),topicCode:([^<]*)</hx_topic>')
HX_AT_RE = re.compile(r'<hx_at>[^<]*userName:([^,}]*)[^<]*</hx_at>')
IMG_RE = re.compile(r'<img[^>]*title="([^"]*)"[^>]*/?>')
BR_RE = re.compile(r'<br\s*/?>', re.I)
ANY_TAG_RE = re.compile(r'<[^>]+>')


def extract_tags(content):
    tags, seen = [], set()
    for code, name, market in HX_STOCK_RE.findall(content) + TAG_RE.findall(content):
        if (code, name) in seen:
            continue
        seen.add((code, name))
        tags.append({"code": code, "name": name, "market": int(market) if market.isdigit() else market})
    return tags


def extract_topics(content):
    return [{"name": n.strip(), "code": c.strip()} for n, c in HX_TOPIC_RE.findall(content)]


def clean(content):
    if not content:
        return ""
    t = HX_STOCK_RE.sub(lambda m: f"[{m.group(1)}({m.group(2)})]", content)
    t = TAG_RE.sub(lambda m: f"[{m.group(2)}({m.group(1)})]", t)
    t = HX_TOPIC_RE.sub(lambda m: f"【话题：{m.group(1)}】", t)
    t = HX_AT_RE.sub(lambda m: f"@{m.group(1)}", t)
    t = IMG_RE.sub(lambda m: f"[表情:{m.group(1)}]" if m.group(1) else "[图片]", t)
    t = BR_RE.sub("\n", t)
    t = ANY_TAG_RE.sub("", t)
    t = html.unescape(t)
    t = re.sub(r"[ \t\u3000]+", " ", t)
    t = re.sub(r"\n{3,}", "\n\n", t)
    return t.strip()


def load_likes(paths):
    likes = {}
    for f in paths:
        if not f or not os.path.exists(f):
            continue
        d = json.load(open(f, encoding="utf-8"))
        data = d.get("data") or d
        for c in (data.get("contents") or []):
            i = c.get("info") or {}
            st = c.get("stat") or {}
            likes[str(i.get("id"))] = {"like": st.get("like_num")}
    return likes


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    IN, OUT = sys.argv[1], sys.argv[2]
    opt = {}
    like_files = []
    for a in sys.argv[3:]:
        if a.startswith("--like_from="):
            like_files.append(a.split("=", 1)[1])
        elif a.startswith("--"):
            k, _, v = a[2:].partition("=")
            opt[k] = v
    author = opt.get("author", "未知博主")
    user_code = opt.get("user_code", "")
    uid = int(opt.get("uid", 0))
    fid = opt.get("fid", "0")
    platform_posts = int(opt.get("platform_posts", 0)) or None

    raw = json.load(open(IN, encoding="utf-8"))
    posts = raw.get("posts") or []
    likes = load_likes(like_files)

    rows = []
    for p in posts:
        content = p.get("content") or ""
        ext = p.get("ext") or {}
        stat = p.get("stat") or {}
        board = p.get("forum") or {}
        fl = (ext.get("att_forum") or {}).get("forum_list") or []
        if not board and fl:
            board = fl[0]
        ts = p.get("ctime")
        rows.append({
            "id": str(p.get("id")),
            "time": datetime.datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M:%S") if ts else "",
            "ts": ts,
            "type": p.get("type"),
            "type_name": TYPE_NAME.get(p.get("type"), "未知"),
            "text": clean(content),
            "tags": extract_tags(content),
            "topics": extract_topics(content),
            "board": {"code": board.get("code"), "name": board.get("name"), "url": board.get("url")} if board.get("code") else None,
            "images": (ext.get("att_img") or {}).get("img_urls") or [],
            "comment_count": stat.get("reply"),
            "forward_count": p.get("forward_count"),
            "like_count": likes.get(str(p.get("id")), {}).get("like"),
            "content_id": p.get("content_id"),
            "url": p.get("pc_jump_url"),
            "mobile_url": p.get("jump_url"),
        })
    rows.sort(key=lambda r: r.get("ts") or 0, reverse=True)

    cts = [r["ts"] for r in rows if r["ts"]]
    coverage = (f"{datetime.datetime.fromtimestamp(min(cts)).strftime('%Y-%m-%d')} ~ "
                f"{datetime.datetime.fromtimestamp(max(cts)).strftime('%Y-%m-%d')}") if cts else ""
    profile = f"https://t.10jqka.com.cn/lgt/user_page/?user_code={user_code}"
    meta = {
        "author": author,
        "platform": "同花顺 投顾社区 (t.10jqka.com.cn)",
        "user_code": user_code,
        "uid": uid,
        "fid": fid,
        "profile_url": profile,
        "collected_at": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "text_post_count": len(rows),
        "platform_post_count": platform_posts,
        "coverage": coverage,
        "type_breakdown": dict(collections.Counter(r["type_name"] for r in rows)),
        "sources": {
            "主接口": "GET /lgt/post/open/api/user/post?uid=<uid>&fid=<fid>&page=1&page_size=15&type=post&pid=<游标>（pid 严格小于翻页，每页 15 条）",
            "转发数": "GET //community.touzime.com/lgt/count/open/api/v1/list?app=community&field=forward&key=group_post_<pid>,...",
            "点赞数": "仅最近 10 条来自 POST /user_center/open/api/content/v2/get_by_uid（stat.like_num）；历史帖点赞数 web 端无可批量获取的接口",
        },
        "notes": [
            "平台「动态」总数含视频/长文等其它内容类型；本次只取文本帖。",
            "legacy 接口 type 数值：1=论股堂讨论，3=投顾短观点(带图)，6=同顺号长文，2=纯图片帖，0=转发。",
        ],
    }

    os.makedirs(OUT, exist_ok=True)
    json.dump({"meta": meta, "posts": rows},
              open(os.path.join(OUT, "posts.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)

    with open(os.path.join(OUT, "posts.csv"), "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["id", "time", "type", "type_name", "like", "comment", "forward", "board", "tags", "text", "url"])
        for r in rows:
            w.writerow([
                r["id"], r["time"], r["type"], r["type_name"], r["like_count"], r["comment_count"], r["forward_count"],
                (r["board"] or {}).get("name", ""),
                "、".join(f"{t['name']}({t['code']})" for t in r["tags"]),
                r["text"].replace("\n", " "), r["url"],
            ])

    def head(sub, n):
        return [
            f"# {author} · 同花顺文本帖（{sub}）", "",
            f"- 共 {n} 条 · 平台：同花顺投顾社区 · 博主：{author}",
            f"- 主页：{profile}",
            f"- 采集时间：{meta['collected_at']}", "", "---", "",
        ]

    def render(lst):
        md = []
        for i, r in enumerate(lst, 1):
            md.append(f"## {i}. {r['time']}　`{r['id']}`　_{r['type_name']}_")
            if r["tags"]:
                md.append("标签：" + "、".join(f"{t['name']}({t['code']})" for t in r["tags"]))
                md.append("")
            if r["board"]:
                b = r["board"]
                md.append(f"板块：{b['name']}({b['code']})" + (f"　[股吧]({b['url']})" if b.get("url") else ""))
                md.append("")
            md.append(r["text"])
            if r["images"]:
                md.append("")
                for im in r["images"]:
                    md.append(f"![图]({im})")
            md.append("")
            like = r["like_count"] if r["like_count"] is not None else "—"
            md.append(f"> 👍 {like}　💬 {r['comment_count']}　🔁 {r['forward_count']}　|　[原帖]({r['url']})")
            md += ["", "---", ""]
        return md

    by_year = collections.defaultdict(list)
    for r in rows:
        by_year[r["time"][:4]].append(r)
    ydir = os.path.join(OUT, "posts_by_year")
    os.makedirs(ydir, exist_ok=True)
    for y, lst in by_year.items():
        open(os.path.join(ydir, f"{y}.md"), "w", encoding="utf-8").write("\n".join(head(y, len(lst)) + render(lst)))
    open(os.path.join(OUT, "posts.md"), "w", encoding="utf-8").write("\n".join(head("全部", len(rows)) + render(rows)))

    # 数据集 README（交付给用户的说明）
    readme = [
        f"# 同花顺「{author}」文本帖数据集", "",
        f"| 项 | 值 |", "|---|---|",
        f"| 博主 | {author} |",
        f"| 平台 | 同花顺 投顾社区 `t.10jqka.com.cn` |",
        f"| 主页 | {profile} |",
        f"| user_code / uid | `{user_code}` / `{uid}` |",
        f"| **文本帖条数** | **{len(rows)} 条** |",
        f"| **时间跨度** | **{coverage}** |",
    ]
    if platform_posts:
        readme.append(f"| 平台显示「动态」 | {platform_posts} 条（含视频/长文等其它类型，未纳入） |")
    readme += ["", "## 文件", "",
               "| 文件 | 说明 |", "|---|---|",
               "| `posts.json` | 全量结构化数据（正文/标签/股吧/评论数/转发数/图片/链接） |",
               "| `posts.csv` | 扁平表格，Excel 直接打开 |",
               "| `posts.md` | 全量可读版，按时间倒序 |",
               "| `posts_by_year/` | 按年拆分 |",
               "| `history_enriched.json` | 接口原始响应 |", "",
               "## 采集方法", "",
               "1. 定位博主：已知 user_code 时直接查 `GET /user_center/open/api/user/v1/get_info?is_audit=true&user_code=<code>`；",
               "   只有昵称时，从搜索引擎索引到的同花顺话题页 `?code=<话题码>` 里读 `items[].author.id` / `author.jump_url` 反查。",
               "2. 全量采集：`GET /lgt/post/open/api/user/post?callback=cb&uid=<uid>&fid=<fid>&page=1&page_size=15&type=post`",
               "   带 `pid=<上一页最小 id>` 持续往前翻（每页 15 条，服务端忽略 page/page_size/type）。",
               "3. 转发数：`GET //community.touzime.com/lgt/count/open/api/v1/list?app=community&field=forward&key=group_post_<pid>,...`",
               "", "## 已知限制", "",
               "- 点赞数只有最近 10 条有（批量计数接口仅支持 `field=forward`），其余为 null。",
               "- 视频帖在 `705xxxxxx` 另一套 id 空间，不属于文本帖，未纳入。",
               "- 裸 curl 打 `t.10jqka.com.cn` 一律 403，必须用无头 Chrome 在同源页面里 fetch。", ""]
    open(os.path.join(OUT, "README.md"), "w", encoding="utf-8").write("\n".join(readme))

    print(json.dumps({"count": len(rows), "coverage": coverage, "types": meta["type_breakdown"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
