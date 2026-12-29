const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { safeMovements, isSafe } = require('./safeMovements');

const registry = require('prismarine-registry')('1.20.4');

test('safeMovements：不挖、不墊方塊、不疊柱子', () => {
    const movements = safeMovements({ registry, version: '1.20.4', supportFeature: () => false });
    assert.strictEqual(movements.canDig, false);
    assert.strictEqual(movements.allow1by1towers, false);
    assert.deepStrictEqual(movements.scafoldingBlocks, []);
    assert.ok(isSafe(movements));
});

test('平常走路的程式不再用原廠走法（會亂挖亂放）：new Movements(bot) 只准出現在挖礦模式', () => {
    const root = path.resolve(__dirname, '../..');
    const files = ['index.js'];
    const walk = (dir) => {
        for (const name of fs.readdirSync(dir)) {
            const full = path.join(dir, name);
            if (fs.statSync(full).isDirectory()) walk(full);
            else if (name.endsWith('.js') && !name.endsWith('.test.js')) files.push(path.relative(root, full));
        }
    };
    walk(path.join(root, 'src'));
    const offenders = files.filter((file) => {
        const text = fs.readFileSync(path.join(root, file), 'utf8');
        return /setMovements\(new Movements\(bot\)\)/.test(text) && !/mining[\\/]mining\.js$/.test(file);
    });
    assert.deepStrictEqual(offenders, []);
});
