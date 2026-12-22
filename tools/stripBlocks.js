// 產生「拿掉某些方塊」的藍圖副本，給主人在遊戲裡投影用（例如音階盒交給 BOT，Litematica 就不會去動它們）。
//
// 用法：node tools/stripBlocks.js <藍圖.litematic> [方塊名 ...]
//   沒寫方塊名就是 note_block。副本存在同一個資料夾：原檔名_no_note_block.litematic
//   例：node tools/stripBlocks.js "H:\...\schematics\tokimeki_comparator.litematic"
const path = require('path');
const { writeStrippedSchematic } = require('../src/build/litematicEdit');

async function main() {
    const [input, ...blocks] = process.argv.slice(2);
    if (!input) {
        console.log('用法：node tools/stripBlocks.js <藍圖.litematic> [方塊名 ...]（沒寫方塊名就是 note_block）');
        process.exit(1);
    }
    const names = blocks.length > 0 ? blocks : ['note_block'];
    const result = await writeStrippedSchematic(path.resolve(input), names);
    console.log(`✅ 拿掉 ${names.join('、')} 共 ${result.removed} 格（${result.regions} 個區域）`);
    console.log(`   副本：${result.output}`);
    console.log('   在遊戲裡用 Litematica 載入這份副本，擺在跟原本一樣的原點，再把原本的投影關掉或刪掉。');
}

main().catch((err) => {
    console.error('❌', err && err.message ? err.message : err);
    process.exit(1);
});
