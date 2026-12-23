const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, repo } = require('./helpers/app');

const example = fs.readFileSync(path.join(repo, 'gwasScripts', 'E_Coli_1', 'resistence.pheno'), 'utf8').trim();
const csvNoHeader = example.split('\n').slice(1).join('\n').replace(/\t/g, ',');

// Each test has its own server and directories, so they can run at the same time
describe('server', { concurrency: true }, () => {
    test('successful task: normalized input, archive kept, worker cleaned, mail escaped', async (t) => {
        const app = await startApp({ FAKE_SECONDS: '1' });
        t.after(app.stop);

        const { status, body } = await app.submit({ tableData: csvNoHeader, taskName: '<b>x</b>' });
        assert.equal(status, 200, body.message);
        const input = fs.readFileSync(path.join(app.uploads, `table_${body.taskId}.tsv`), 'utf8');
        assert.equal(input, `${example}\n`);

        const task = await app.finished(body.taskId);
        assert.equal(task.status, 'completed', task.message);
        assert.equal(task.rowCount, 277);

        const archive = await fetch(`${app.url}/api/download/${body.taskId}`);
        assert.equal(archive.status, 200);
        const listing = execFileSync('tar', ['-tzf', '-'], { input: Buffer.from(await archive.arrayBuffer()) }).toString();
        assert.match(listing, /report\/report\.html/);
        assert.deepEqual(fs.readdirSync(path.join(app.worker, 'data', 'output')), []);
        assert.deepEqual(fs.readdirSync(path.join(app.worker, 'data', 'input')), []);

        await app.until(() => app.mails.length === 2, 'two mails');
        for (const mail of app.mails) {
            assert.match(mail, /&lt;b&gt;x&lt;\/b&gt;/);
            assert.doesNotMatch(mail.split('\r\n\r\n').slice(1).join(), /<b>x/);
        }
    });

    test('failed analysis: task is failed with the reason, and the user is mailed', async (t) => {
        const app = await startApp({ FAKE_GWAS: 'fail' });
        t.after(app.stop);

        const { body } = await app.submit({ tableData: example });
        const task = await app.finished(body.taskId);
        assert.equal(task.status, 'failed');
        assert.equal(task.message, '❌ Task failed: kmersGWAS did not finish');
        assert.equal(task.archiveReady, false);
        await app.until(() => app.mails.length === 2, 'two mails');
        assert.match(app.mails[1], /Failed/);
        assert.match(app.mails[1], /kmersGWAS did not finish/);
        assert.ok(app.mails[1].includes(`http://gwas.test/task/${body.taskId}`));
    });

    test('queue overview has no email, task ID or task name', async (t) => {
        const app = await startApp({ FAKE_SECONDS: '2' });
        t.after(app.stop);

        const first = await app.submit({ tableData: example, taskName: 'secret-name' });
        const second = await app.submit({ tableData: example, taskName: 'secret-name' });
        const queue = await app.get('/api/queue');
        assert.equal(queue.runningTaskCount, 1);
        assert.equal(queue.queuedTaskCount, 1);
        const text = JSON.stringify(queue);
        for (const secret of ['user@example.com', 'secret-name', first.body.taskId, second.body.taskId]) {
            assert.ok(!text.includes(secret), secret);
        }
    });

    test('bad submissions are rejected and create no task', async (t) => {
        const app = await startApp();
        t.after(app.stop);

        const cases = [
            [{ tableData: example, email: 'a@example.com,b@example.com' }, /one valid email/],
            [{ tableData: example, email: { x: 1 } }, /one valid email/],
            [{ tableData: example, selectedGrain: 'ecoli2' }, /valid grain/],
            [{ tableData: example, targetPath: '/data/../etc' }, /cannot contain/],
            [{ tableData: example.split('\n').slice(0, 20).join('\n') }, /At least 30/],
            [{ tableData: `${example}\nnot_there\t1` }, /not_there/],
            [{ tableData: example.replace(/\t23\.52078771/, '\thigh') }, /must be numbers/]
        ];
        for (const [fields, pattern] of cases) {
            const { status, body } = await app.submit(fields);
            assert.equal(status, 400, JSON.stringify(body));
            assert.match(body.message, pattern);
        }
        assert.ok(!fs.existsSync(path.join(app.worker, 'calls')));
        assert.deepEqual(app.mails, []);
    });

    test('warnings reach the submit response, status page data and confirmation mail', async (t) => {
        const app = await startApp();
        t.after(app.stop);

        const { body } = await app.submit({ tableData: example.replace('\t23.52078771', '\tNA') });
        assert.match(body.warnings[0], /1 row\(s\) with a missing phenotype/);
        const task = await app.finished(body.taskId);
        assert.deepEqual(task.warnings, body.warnings);
        assert.match(app.mails[0], /1 row\(s\) with a missing phenotype/);
    });

    test('restart: interrupted task runs again; task with a lost input fails with a mail', async (t) => {
        const interrupted = '11111111-1111-4111-8111-111111111111';
        const lost = '22222222-2222-4222-8222-222222222222';
        const task = (id, status) => ({
            id, status, email: 'user@example.com', taskName: 'T', targetPath: '/data/input/', selectedGrain: 'ecoli1',
            rowCount: 277, createdAt: new Date(), filePath: `/old/place/table_${id}.tsv`
        });
        const app = await startApp({}, (uploads) => {
            fs.writeFileSync(path.join(uploads, `table_${interrupted}.tsv`), example);
            fs.writeFileSync(path.join(uploads, 'tasks.json'), JSON.stringify({
                version: 1, tasks: { [interrupted]: task(interrupted, 'running'), [lost]: task(lost, 'queued') }, queue: [lost]
            }));
        });
        t.after(app.stop);

        assert.equal((await app.finished(interrupted)).status, 'completed');
        assert.match(app.calls(), new RegExp(`pkill -f output_${interrupted}`));
        assert.equal((await app.finished(lost)).status, 'failed');
        await app.until(() => app.mails.some((m) => m.includes(lost) && /input file was lost/.test(m)), 'failure mail');
    });
});
