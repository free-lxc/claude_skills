#!/usr/bin/env node
'use strict';
/**
 * 完整性交叉校验：用「话题页」这条与主采集器完全独立的链路，检查是否有漏掉的帖子。
 *
 * 用法:
 *   node ths_verify.js --uid=323698125 --codes=T57ifdl,Tgife9b [--data=history_enriched.json]
 */
const fs = require('fs');
const path = require('path');
const { openThsPage, evalAsync, parseArgs } = require('./ths_lib');

const A = parseArgs(process.argv.slice(2));
const UID = A.uid || A._[0];
const CODES = String(A.codes || '').split(',').map(s => s.trim()).filter(Boolean);
const DATA = path.resolve(A.data || path.join(process.cwd(), 'history_enriched.json'));
const PORT = parseInt(A.port || '9363', 10);

if (!UID || !CODES.length) {
  console.error('用法: node ths_verify.js --uid=<uid> --codes=<code,...> [--data=history_enriched.json]');
  process.exit(1);
}

(async () => {
  const have = new Set(
    (JSON.parse(fs.readFileSync(DATA, 'utf8')).posts || []).map(p => String(p.id))
  );
  const { cdp, close } = await openThsPage(
    'https://t.10jqka.com.cn/lgt/user_page/?user_code=yyktkkw6cx88m6b2056ca', { port: PORT });
  try {
    const expr = `(async () => {
      const codes = ${JSON.stringify(CODES)};
      const out = { scanned: {}, mine: [] };
      for (const code of codes) {
        let n = 0, mine = 0;
        for (const ep of ['recommend_list', 'feed_list']) {
          for (const qt of ['feed', 'recommend']) {
            for (let page = 1; page <= 80; page++) {
              const url = '/lgt/topic/open/api/topic_info/v3/' + ep + '?code=' + code + '&page=' + page + '&page_size=15&query_type=' + qt;
              let d = null;
              try { d = (await (await fetch(url, { credentials: 'include' })).json()).data || {}; } catch (e) { break; }
              const arr = d.list_feed || d.list_recommend || [];
              n += arr.length;
              for (const it of arr) {
                if (String((it.author || {}).id) === ${JSON.stringify(String(UID))}) {
                  mine++;
                  out.mine.push({ code, id: String(it.info.id), time: it.info.time });
                }
              }
              if (!d.has_next || !arr.length) break;
              await new Promise(r => setTimeout(r, 120));
            }
          }
        }
        out.scanned[code] = { total: n, mine };
      }
      return out;
    })()`;
    const val = await evalAsync(cdp, expr);
    const missing = val.mine.filter(m => !have.has(m.id));
    console.log(JSON.stringify({ scanned: val.scanned, topic_posts_found: val.mine.length, missing_from_dataset: missing }, null, 1));
    if (missing.length) process.exitCode = 2;
  } finally {
    close();
  }
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error('[fatal]', e.message || e); process.exit(1); });
