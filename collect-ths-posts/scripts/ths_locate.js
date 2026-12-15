#!/usr/bin/env node
'use strict';
/**
 * 定位同花顺投顾博主 -> uid / user_code / fid。
 *
 * 两种方式：
 * 1) --user_code=<code>  直接拉账号信息（已知 code 时用）
 * 2) --nickname=<昵称> --codes=<话题码,...>  在话题流里按昵称反查作者
 *    话题页的 items[].author = { id, name, jump_url(带 user_code) }
 *    话题码来源：搜索引擎索引到的同花顺话题页 URL，或帖子正文里的 <hx_topic> 标签
 *
 * 用法:
 *   node ths_locate.js --user_code=uqanij8hjevgte6b52dfa
 *   node ths_locate.js --nickname=小辉哥打首板 --codes=T57ifdl
 */
const fs = require('fs');
const path = require('path');
const { openThsPage, evalAsync, parseArgs } = require('./ths_lib');

const A = parseArgs(process.argv.slice(2));
const NICK = A.nickname || '';
const CODES = String(A.codes || '').split(',').map(s => s.trim()).filter(Boolean);
const USER_CODE = A.user_code || '';
const PORT = parseInt(A.port || '9362', 10);
const PAGE_URL = 'https://t.10jqka.com.cn/lgt/user_page/?user_code=' + (USER_CODE || 'yyktkkw6cx88m6b2056ca');

(async () => {
  if (!USER_CODE && !NICK) {
    console.error('用法: node ths_locate.js --user_code=<code> | --nickname=<昵称> --codes=<code,...>');
    process.exit(1);
  }
  const { cdp, close } = await openThsPage(PAGE_URL, { port: PORT });
  try {
    if (USER_CODE) {
      const expr = `(async () => {
        const r = await fetch('/user_center/open/api/user/v1/get_info?is_audit=true&user_code=${USER_CODE}', { credentials: 'include' });
        return await r.json();
      })()`;
      const info = await evalAsync(cdp, expr);
      const d = info.data || {};
      const top = (d.contents || [])[0];
      console.log(JSON.stringify({
        user_code: USER_CODE,
        uid: d.user_id,
        nickname: d.nickname,
        fans_count: d.fans_count,
        follows_count: d.follows_count,
        post_count: d.post_count,
        identity: d.identity,
        sex: d.sex,
        ip_location: d.ip_location && d.ip_location.province_name,
        description: d.description,
        avatar: d.avatar,
        top_post: top ? { id: top.info && top.info.id, ctime: top.info && top.info.ctime } : null,
        profile_url: 'https://t.10jqka.com.cn/lgt/user_page/?user_code=' + USER_CODE,
      }, null, 1));
    } else {
      const expr = `(async () => {
        const nick = ${JSON.stringify(NICK)};
        const codes = ${JSON.stringify(CODES)};
        const hits = [], authors = {};
        for (const code of codes) {
          for (const ep of ['recommend_list', 'feed_list']) {
            for (const qt of ['feed', 'recommend']) {
              for (let page = 1; page <= 80; page++) {
                const url = '/lgt/topic/open/api/topic_info/v3/' + ep + '?code=' + code + '&page=' + page + '&page_size=15&query_type=' + qt;
                let d = null;
                try { d = (await (await fetch(url, { credentials: 'include' })).json()).data || {}; } catch (e) { break; }
                const arr = d.list_feed || d.list_recommend || [];
                for (const it of arr) {
                  const a = it.author || {};
                  if (a.id) authors[a.id] = { name: a.name, jump: a.jump_url };
                  if ((a.name || '').includes(nick)) {
                    hits.push({ code, ep, qt, page, id: String(it.info.id), time: it.info.time,
                      uid: String(a.id), name: a.name, jump: a.jump_url,
                      content: ((it.abstract || {}).content || '').slice(0, 100) });
                  }
                }
                if (!d.has_next || !arr.length) break;
                await new Promise(r => setTimeout(r, 120));
              }
            }
          }
        }
        return { hits, distinctAuthors: Object.keys(authors).length };
      })()`;
      const val = await evalAsync(cdp, expr);
      console.log(JSON.stringify(val, null, 1));
    }
  } finally {
    close();
  }
  process.exit(0);
})().catch((e) => { console.error('[fatal]', e.message || e); process.exit(1); });
