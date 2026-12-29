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

const { Vec3 } = require('vec3');
const { applyWild, breakDanger, touchesLava } = require('./safeMovements');

/** 假世界：blocks 給的格子是那個方塊，其他是空氣。 */
function world(blocks) {
    return {
        registry,
        blockAt: (p) => {
            const name = blocks[`${p.x},${p.y},${p.z}`];
            if (name === undefined) return { name: 'air', boundingBox: 'empty', position: p };
            return { name, boundingBox: name === 'lava' ? 'empty' : 'block', position: p };
        }
    };
}

test('breakDanger：底下有地板可以挖；底下 8 格都是空的（虛空）、底下有岩漿、區塊沒載入都不挖', () => {
    const pos = new Vec3(0, 64, 0);
    assert.strictEqual(breakDanger(world({ '0,60,0': 'stone' }), pos), null);
    assert.match(breakDanger(world({}), pos), /虛空/);
    assert.match(breakDanger(world({ '0,63,0': 'lava', '0,62,0': 'stone' }), pos), /岩漿/);
    assert.match(breakDanger({ blockAt: () => null }, pos), /沒載入/);
});

test('touchesLava：上下四周貼著岩漿才算', () => {
    const pos = new Vec3(0, 64, 0);
    assert.ok(touchesLava(world({ '1,64,0': 'lava' }), pos));
    assert.ok(touchesLava(world({ '0,65,0': 'lava' }), pos));
    assert.ok(!touchesLava(world({ '2,64,0': 'lava', '1,65,0': 'lava' }), pos)); // 斜的、隔一格不算
});

test('applyWild：荒野可以挖、墊、疊柱子，不跑酷；會開出虛空洞的方塊挖的代價設成走不過去', () => {
    const bot = { ...world({}), version: '1.20.4', supportFeature: () => false };
    const movements = applyWild(safeMovements(bot), bot);
    assert.strictEqual(movements.canDig, true);
    assert.strictEqual(movements.allow1by1towers, true);
    assert.strictEqual(movements.allowParkour, false);
    assert.ok(movements.scafoldingBlocks.includes(registry.itemsByName.netherrack.id));
    assert.ok(movements.exclusionBreak({ position: new Vec3(0, 64, 0) }) >= 100);           // 底下是虛空
    const floored = { ...world({ '0,62,0': 'stone' }), version: '1.20.4', supportFeature: () => false };
    const ok = applyWild(safeMovements(floored), floored);
    assert.strictEqual(ok.exclusionBreak({ position: new Vec3(0, 64, 0) }), 0);
});
