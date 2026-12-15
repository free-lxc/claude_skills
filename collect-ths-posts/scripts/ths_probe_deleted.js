#!/usr/bin/env node
'use strict';
/**
 * 两次采集做 id 集合 diff，判定「旧库有、新库没有」的帖子是被博主删了，还是分页漏采。
 *
 * 做法：对每个缺失 id，用 pid = id+1 定点回捞一次 legacy 接口，看它是否在返回的 15 条里。
 *   - 命中   → 帖子还在，属于分页漏采（STILL_THERE_PAGINATION_GAP）
 *   - 未命中 → 已从服务器列表消失：删除 / 审核隐藏（GONE_FROM_LIST）
 * 同时对新库最新的 N 条做阳性对照（应当全部命中），证明回捞机制本身有效。
 *
 * 用法:
 *   NODE_PATH=$(npm root -g) node ths_probe_deleted.js --uid=<uid> --user_code=<code> \
 *       --old=history_enriched_<旧>.json --new=history_enriched.json \
 *       [--out=probe_deleted_result.json] [--archive=posts_deleted.json] [--control=12]
 *
 * --archive 文件已存在时会合并（按 id 去重），用于跨多次重抓累计删帖存档。
 */
const fs = require('fs');
const path = require('path');
const { openThsPage, evalAsync, parseArgs } = require('./ths_lib');

const A = parseArgs(process.argv.slice(2));
const UID = A.uid;
if (!UID || !A.old || !A.new) {
  console.error('用法: node ths_probe_deleted.js --uid=<uid> --user_code=<code> --old=<旧.json> --new=<新.json>');
  process.exit(1);
}
const USER_CODE = A.user_code || 'yyktkkw6cx88m6b2056ca';
const OUT = path.resolve(A.out || 'probe_deleted_result.json');
const ARCHIVE = path.resolve(A.archive || 'posts_deleted.json');
const CONTROL = parseInt(A.control || '12', 10);
const PORT = parseInt(A.port || '9362', 10);
const PAGE_URL = `https://t.10jqka.com.cn/lgt/user_page/?user_code=${USER_CODE}`;

const load = (f) => JSON.parse(fs.readFileSync(f, 'utf8')).posts || [];
const oldPosts = load(A.old);
const newPosts = load(A.new);
const newIds = new Set(newPosts.map(p => String(p.id)));
const oldIds = new Set(oldPosts.map(p => String(p.id)));
const missing = oldPosts.filter(p => !newIds.has(String(p.id)));
const added = newPosts.filter(p => !oldIds.has(String(p.id)));
const control = newPosts.slice().sort((a, b) => Number(b.id) - Number(a.id)).slice(0, CONTROL);

(async () => {
  console.error(`旧库 ${oldPosts.length} 条 / 新库 ${newPosts.length} 条 → 新增 ${added.length} 条，缺失 ${missing.length} 条`);
  if (!missing.length) {
    fs.writeFileSync(OUT, JSON.stringify({ probed_at: new Date().toISOString(), added: added.length, missing: [] }, null, 1));
    console.error('无缺失帖，不需要回捞');
    process.exit(0);
  }

  const { cdp, close } = await openThsPage(PAGE_URL, { port: PORT });
  try {
    const ids = missing.map(p => String(p.id)).concat(control.map(p => String(p.id)));
    const expr = `(async () => {
      const out = [];
      for (const id of ${JSON.stringify(ids)}) {
        const pid = String(Number(id) + 1);
        const url = '/lgt/post/open/api/user/post?callback=cb&uid=${UID}&fid=0&page=1&page_size=15&type=post&pid=' + pid;
        let arr = [], err = null;
        try {
          const j = JSON.parse(await (await fetch(url, { credentials: 'include' })).text());
          if (j.status_code !== 0) err = j.status_msg; else arr = j.data || [];
        } catch (e) { err = String(e); }
        out.push({ id, got: arr.length, err, hit: arr.some(x => String(x.id) === id) });
        await new Promise(r => setTimeout(r, 150));
      }
      return out;
    })()`;
    const res = await evalAsync(cdp, expr);
    const byId = Object.fromEntries(res.map(r => [r.id, r]));

    const ctl = control.map(p => byId[String(p.id)]);
    const ctlHit = ctl.filter(r => r.hit).length;
    const probed = missing.map(p => {
      const r = byId[String(p.id)];
      return {
        id: String(p.id), ctime: p.ctime, type: p.type,
        snippet: String(p.content || '').replace(/<[^>]+>/g, '').slice(0, 40),
        probe_got: r.got, probe_err: r.err, probe_hit: r.hit,
        status: r.err ? 'PROBE_ERROR' : (r.hit ? 'STILL_THERE_PAGINATION_GAP' : 'GONE_FROM_LIST'),
      };
    });
    fs.writeFileSync(OUT, JSON.stringify({
      probed_at: new Date().toISOString(), old: A.old, new: A.new,
      added: added.length, total_missing: missing.length,
      control: { total: ctl.length, hit: ctlHit, detail: ctl }, missing: probed,
    }, null, 1));

    // 已消失的帖子全文落存档（与已有存档按 id 合并）
    const goneIds = new Set(probed.filter(m => m.status === 'GONE_FROM_LIST').map(m => m.id));
    const now = new Date().toISOString();
    let archive = { note: '博主从服务器列表中删除/隐藏的帖子全文存档（原始接口响应）', deleted: [] };
    if (fs.existsSync(ARCHIVE)) archive = JSON.parse(fs.readFileSync(ARCHIVE, 'utf8'));
    const have = new Set(archive.deleted.map(p => String(p.id)));
    for (const p of missing) {
      if (goneIds.has(String(p.id)) && !have.has(String(p.id))) archive.deleted.push({ ...p, _detected_gone_at: now });
    }
    archive.deleted_count = archive.deleted.length;
    archive.updated_at = now;
    if (goneIds.size) fs.writeFileSync(ARCHIVE, JSON.stringify(archive, null, 1));

    const still = probed.filter(m => m.status === 'STILL_THERE_PAGINATION_GAP').length;
    const errs = probed.filter(m => m.status === 'PROBE_ERROR').length;
    console.log(`阳性对照：${ctl.length} 条现存帖 → 命中 ${ctlHit} 条${ctlHit < ctl.length ? '（未全中，回捞结论不可信）' : ''}`);
    console.log(`缺失 ${missing.length} 条 → 已消失 ${goneIds.size} 条 / 仍在(分页漏采) ${still} 条 / 回捞报错 ${errs} 条`);
    console.log(`详情 → ${OUT}`);
    if (goneIds.size) console.log(`删帖存档（累计 ${archive.deleted_count} 条）→ ${ARCHIVE}`);
  } finally {
    close();
  }
  process.exit(0);
})().catch(e => { console.error('[fatal]', e.message || e); process.exit(1); });
