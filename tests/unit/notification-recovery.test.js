// A crash while notifications are hidden must not leave them hidden: the user's own
// value is written to disk first and put back at the next start.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNotificationGuard, createFileBackup, KEY } = require('../../desktop/system/notifications');

function fakeReg(initial) {
    const state = { value: initial };
    state.run = async (args) => {
        if (args[0] === 'query') {
            if (state.value === null) throw new Error('not found');
            return `\n${KEY}\n    ToastEnabled    REG_DWORD    0x${state.value.toString(16)}\n`;
        }
        if (args[0] === 'add') state.value = Number(args[args.indexOf('/d') + 1]);
        if (args[0] === 'delete') state.value = null;
        return '';
    };
    return state;
}

function tempBackup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'labshow-notif-'));
    return { dir, file: path.join(dir, 'notification-backup.json') };
}

test('recovery: after a crash while hidden, the next start restores the user\'s value', async () => {
    const { file } = tempBackup();
    const reg = fakeReg(1);
    const before = createNotificationGuard({ platform: 'win32', run: reg.run, backup: createFileBackup(file) });
    await before.suppress();
    assert.equal(reg.value, 0, 'hidden');
    assert.ok(fs.existsSync(file), 'the way back is on disk');
    // ...the app is killed here: no restore() is ever called...

    const after = createNotificationGuard({ platform: 'win32', run: reg.run, backup: createFileBackup(file) });
    assert.deepEqual(await after.recover(), { ok: true, active: false, recovered: true });
    assert.equal(reg.value, 1, 'notifications are back');
    assert.equal(fs.existsSync(file), false, 'the backup is removed once used');
});

test('recovery: a user who had them OFF, or no value at all, gets exactly that back', async () => {
    for (const original of [0, null]) {
        const { file } = tempBackup();
        const reg = fakeReg(original);
        await createNotificationGuard({ platform: 'win32', run: reg.run, backup: createFileBackup(file) }).suppress();
        await createNotificationGuard({ platform: 'win32', run: reg.run, backup: createFileBackup(file) }).recover();
        assert.equal(reg.value, original);
    }
});

test('recovery: nothing to recover means nothing is touched, and a normal restore clears the backup', async () => {
    const { file } = tempBackup();
    const reg = fakeReg(1);
    const guard = createNotificationGuard({ platform: 'win32', run: reg.run, backup: createFileBackup(file) });
    assert.deepEqual(await guard.recover(), { ok: true, recovered: false });
    assert.equal(reg.value, 1);
    await guard.suppress();
    await guard.restore();
    assert.equal(reg.value, 1);
    assert.equal(fs.existsSync(file), false, 'a clean restore leaves no backup behind');
});

test('recovery: a damaged or foreign backup file is ignored, never applied', async () => {
    const { file } = tempBackup();
    fs.writeFileSync(file, '{"value": "rm -rf"}');
    const reg = fakeReg(1);
    const guard = createNotificationGuard({ platform: 'win32', run: reg.run, backup: createFileBackup(file) });
    assert.deepEqual(await guard.recover(), { ok: true, recovered: false });
    assert.equal(reg.value, 1);
    fs.writeFileSync(file, 'not json');
    assert.deepEqual(await guard.recover(), { ok: true, recovered: false });
});

test('recovery: other systems never read or write the backup', async () => {
    const { file } = tempBackup();
    fs.writeFileSync(file, '{"value":1}');
    const guard = createNotificationGuard({ platform: 'linux', run: async () => { throw new Error('must not run'); }, backup: createFileBackup(file) });
    assert.deepEqual(await guard.recover(), { ok: true, recovered: false });
    assert.equal(fs.existsSync(file), true);
});
