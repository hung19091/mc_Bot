// 把網頁裡 code("檔案", "函式", ["要標出的行", ...]) 用到的函式，從目前的原始碼抽出來嵌進網頁。
// 用法：node docs/程式/embed-code.mjs
// 程式改了之後跑一次，網頁上的程式碼和行號就會跟著更新；要標的行找不到（或不只一行）會報錯，不寫入。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const MARK = /\/\*CODE\*\/[\s\S]*?\/\*CODE\*\//;

/** 找出 code( ... ) 的參數（字串裡的括號不算），回傳 [file, fn, marks] 的清單。 */
function findCalls(html) {
    const calls = [];
    let at = 0;
    while ((at = html.indexOf('code("', at)) >= 0) {
        let i = at + 5, depth = 1, quote = null;
        for (; i < html.length && depth > 0; i++) {
            const c = html[i];
            if (quote) {
                if (c === '\\') i++;
                else if (c === quote) quote = null;
            } else if (c === '"' || c === "'" || c === '`') quote = c;
            else if (c === '(') depth++;
            else if (c === ')') depth--;
        }
        calls.push(JSON.parse(`[${html.slice(at + 5, i - 1)}]`));
        at = i;
    }
    return calls;
}

/** 從檔案抽出函式（連同上面的 /** 說明 *\/），回傳 { start（第幾行，從 1 開始）, lines }。 */
function extract(file, fn) {
    const lines = fs.readFileSync(path.join(root, file), 'utf8').replace(/\r/g, '').split('\n');
    const head = new RegExp(`^(async )?function ${fn}\\(|^const ${fn} = `);
    let start = lines.findIndex((l) => head.test(l));
    if (start < 0) throw new Error(`${file} 找不到函式 ${fn}`);
    let end = start;
    if (/^(async )?function/.test(lines[start])) {
        while (end < lines.length && lines[end] !== '}') end++;
    }
    if (start > 0 && lines[start - 1].trim().endsWith('*/')) {
        let s = start - 1;
        while (s > 0 && !lines[s].trim().startsWith('/**')) s--;
        start = s;
    }
    return { start: start + 1, lines: lines.slice(start, end + 1) };
}

let failed = false;
for (const name of fs.readdirSync(here).filter((f) => f.endsWith('.html'))) {
    const page = path.join(here, name);
    const html = fs.readFileSync(page, 'utf8');
    if (!MARK.test(html)) continue;
    const code = {};
    const problems = [];
    for (const [file, fn, marks] of findCalls(html)) {
        const key = `${file}#${fn}`;
        try {
            code[key] = code[key] || extract(file, fn);
        } catch (err) {
            problems.push(err.message);
            continue;
        }
        for (const m of marks) {
            const n = code[key].lines.filter((l) => l.includes(m)).length;
            if (n !== 1) problems.push(`${key}：「${m}」${n === 0 ? '找不到' : `出現 ${n} 行，請寫得更明確`}`);
        }
    }
    if (problems.length > 0) {
        failed = true;
        console.log(`❌ ${name}\n  ${problems.join('\n  ')}`);
        continue;
    }
    const json = JSON.stringify(code).replace(/<\//g, '<\\/');
    const next = html.replace(MARK, () => `/*CODE*/${json}/*CODE*/`);
    if (next !== html) fs.writeFileSync(page, next);
    console.log(`✅ ${name}：${Object.keys(code).length} 個函式${next === html ? '（沒有變）' : ''}`);
}
process.exitCode = failed ? 1 : 0;
