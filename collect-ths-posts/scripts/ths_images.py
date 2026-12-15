#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
下载 posts.json 里帖子的配图到本地（图床 u.thsi.cn 可直接 GET，无需浏览器）。

文件名：<YYYY-MM-DD>_<帖子id>_<序号>_<md5(url)前8位>.jpg，已存在则跳过（可反复跑做增量）。

用法:
  python3 ths_images.py <posts.json> <输出目录> [--since=2026-01-01] [--until=2026-12-31] [--workers=8]
"""
import concurrent.futures
import hashlib
import json
import os
import sys
import urllib.request

UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36"


def fetch(url, dest):
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return "skip"
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": "https://t.10jqka.com.cn/"})
    with urllib.request.urlopen(req, timeout=30) as r:
        data = r.read()
    tmp = dest + ".part"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, dest)
    return "ok"


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if len(args) < 2:
        print(__doc__)
        sys.exit(1)
    opt = dict(a[2:].split("=", 1) for a in sys.argv[1:] if a.startswith("--") and "=" in a)
    since, until = opt.get("since", ""), opt.get("until", "9999")
    workers = int(opt.get("workers", "8"))
    posts_file, out = args

    posts = json.load(open(posts_file, encoding="utf-8"))["posts"]
    jobs = []
    for p in posts:
        day = (p.get("time") or "")[:10]
        if not day or day < since or day > until:
            continue
        for i, url in enumerate(p.get("images") or []):
            name = f"{day}_{p['id']}_{i}_{hashlib.md5(url.encode()).hexdigest()[:8]}.jpg"
            jobs.append((url, os.path.join(out, name)))

    os.makedirs(out, exist_ok=True)
    stat = {"ok": 0, "skip": 0, "fail": 0}
    fails = []
    with concurrent.futures.ThreadPoolExecutor(workers) as ex:
        futs = {ex.submit(fetch, u, d): (u, d) for u, d in jobs}
        for fu in concurrent.futures.as_completed(futs):
            try:
                stat[fu.result()] += 1
            except Exception as e:  # 单张失败不影响其余
                stat["fail"] += 1
                fails.append({"url": futs[fu][0], "err": str(e)})
    if fails:
        json.dump(fails, open(os.path.join(out, "_failed.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(json.dumps({"images": len(jobs), **stat, "out": out}, ensure_ascii=False))


if __name__ == "__main__":
    main()
