// 產生藍圖：node tools/blueprints/generate.js 輸出資料夾
// 每座存一個 .litematic，並在旁邊的「材料清單.txt」列出尺寸、材料，以及 BOT 會放多少。
const fs = require('fs');
const path = require('path');
const { isBuildable } = require('../../src/build/blockNames');
const designs = require('./designs');

const outDir = process.argv[2];
if (!outDir) {
    console.log('用法：node tools/blueprints/generate.js 輸出資料夾');
    process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });
const report = [];
for (const { file, description, build } of designs) {
    const canvas = build().finish();
    const problems = canvas.problems();
    if (problems.length) {
        console.error(`❌ ${file} 有放不住的方塊：${problems.join('；')}`);
        process.exitCode = 1;
        continue;
    }
    canvas.save(path.join(outDir, `${file}.litematic`), file, description);
    const counts = {};
    let byBot = 0;
    for (const { name, props } of canvas.blocks.values()) {
        if (props.half === 'upper') continue; // 門的上半不用另外準備
        counts[name] = (counts[name] || 0) + 1;
        if (isBuildable(name)) byBot += 1;
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    report.push(`【${file}】${description}`,
        `大小（東西×高×南北）：${canvas.bounds().size.join('×')}，共 ${total} 個，BOT 會放 ${byBot} 個（${Math.round(byBot / total * 100)}%）`,
        ...Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([name, n]) => `  ${isBuildable(name) ? '[BOT]' : '[自己]'} ${name} × ${n}`), '');
}
fs.writeFileSync(path.join(outDir, '材料清單.txt'), report.join('\r\n'));
console.log(report.join('\n'));
