#!/usr/bin/env node
'use strict';
/**
 * 采集同花顺投顾博主的历史文本帖（全量）。
 *
 * 核心接口（唯一能回溯历史的路径）：
 *   GET /lgt/post/open/api/user/post
 *       ?callback=cb&uid=<uid>&fid=<fid>&page=1&page_size=15&type=post[&pid=<游标>]
 *   - pid = 上一页的最小 id，服务端按 pid 严格小于继续往前翻
 *   - page / page_size / type 均被服务端忽略（page=2 返回空，page_size=100 仍只回 15 条）
 *   - 参数必须齐全（uid+fid+page+page_size+type），缺一个直接 param error
 *   - 只返回文本类帖子，不含视频帖
 *   - fid 传 0 也能拿到该用户全部帖子
 *
 * 用法:
 *   NODE_PATH=$(npm root -g) node ths_collect.js --uid=323698125 --user_code=uqanij8hjevgte6b52dfa \
 *       --out=history_enriched.json [--fid=0] [--maxpages=400]
 */
const fs = require('fs');
const path = require('path');
const { openThsPage, evalAsync, parseArgs } = require('./ths_lib');

const A = parseArgs(process.argv.slice(2));
const UID = A.uid || A._[0];
if (!UID) {
  console.error('用法: node ths_collect.js --uid=<uid> [--user_code=<code>] [--fid=0] [--out=file.json]');
  process.exit(1);
}
const FID = A.fid || '0';
const MAXPAGES = parseInt(A.maxpages || '400', 10);
const OUT = path.resolve(A.out || path.join(process.cwd(), 'history_enriched.json'));
const USER_CODE = A.user_code || '';
const PORT = parseInt(A.port || '9361', 10);
const PAGE_URL = USER_CODE
  ? `https://t.10jqka.com.cn/lgt/user_page/?user_code=${USER_CODE}`
  : 'https://t.10jqka.com.cn/lgt/user_page/?user_code=yyktkkw6cx88m6b2056ca';

(async () => {
  const { cdp, close } = await openThsPage(PAGE_URL, { port: PORT });
  try {
    const expr = `(async () => {
      const all = [], seen = new Set(), log = [];
      let cursor = 0, pages = 0;
      while (pages < ${MAXPAGES}) {
        const url = '/lgt/post/open/api/user/post?callback=cb&uid=${UID}&fid=${FID}&page=1&page_size=15&type=post'
          + (cursor ? '&pid=' + cursor : '');
        let arr = [];
        try {
          const res = await fetch(url, { credentials: 'include' });
          const j = JSON.parse(await res.text());
          if (j.status_code !== 0) { log.push({ pages, cursor, err: j.status_msg }); break; }
          arr = j.data || [];
        } catch (e) { log.push({ pages, cursor, err: String(e) }); break; }
        pages++;
        if (!arr.length) { log.push({ pages, cursor, err: 'empty' }); break; }
        let fresh = 0;
        for (const it of arr) if (!seen.has(it.id)) { seen.add(it.id); all.push(it); fresh++; }
        const next = Math.min(...arr.map(x => Number(x.id)));
        log.push({ pages, got: arr.length, fresh, cursor, next, ctime: arr[0].ctime });
        if (fresh === 0 || (pages > 1 && next >= cursor)) break;
        cursor = next;
        await new Promise(r => setTimeout(r, 120));
      }

      // 转发数批量补齐（只有 field=forward 被支持）
      const counts = {};
      const keys = all.map(p => 'group_post_' + p.id);
      for (let i = 0; i < keys.length; i += 100) {
        const part = keys.slice(i, i + 100);
        try {
          const res = await fetch('/lgt/count/open/api/v1/list?app=community&field=forward&key=' + part.join(','), { credentials: 'include' });
          const j = await res.json();
          if (j.status_code === 0) Object.assign(counts, j.data || {});
        } catch (e) {}
        await new Promise(r => setTimeout(r, 100));
      }
      for (const p of all) {
        const c = counts['group_post_' + p.id];
        p.forward_count = (c === undefined) ? null : c;
      }
      return { all, log, counts: Object.keys(counts).length };
    })()`;

    const val = await evalAsync(cdp, expr);
    fs.writeFileSync(OUT, JSON.stringify({
      meta: { uid: UID, fid: FID, pages: val.log.length, forward_counts: val.counts, collected_at: new Date().toISOString() },
      posts: val.all,
    }, null, 1));
    const head = val.log.slice(0, 2).concat(val.log.slice(-3));
    console.error(JSON.stringify(head, null, 1));
    console.error(`共采集 ${val.all.length} 条 -> ${OUT}`);
  } finally {
    close();
  }
  process.exit(0);
})().catch((e) => { console.error('[fatal]', e.message || e); process.exit(1); });
