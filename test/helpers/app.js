// Start server.js as a child process with a fake docker CLI and a local SMTP server that keeps the mail.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const repo = path.join(__dirname, '..', '..');

function listen(server) {
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function mailSink(mails) {
    return net.createServer((socket) => {
        let buffer = '';
        let data = null;
        socket.on('error', () => {});
        socket.write('220 test\r\n');
        socket.on('data', (chunk) => {
            buffer += chunk;
            let end;
            while ((end = buffer.indexOf('\r\n')) !== -1) {
                const line = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                if (data !== null) {
                    if (line === '.') {
                        // undo quoted-printable line breaks and "="
                        mails.push(data.join('\r\n').replace(/=\r\n/g, '').replace(/=3D/g, '='));
                        data = null;
                        socket.write('250 ok\r\n');
                    } else {
                        data.push(line);
                    }
                } else if (/^DATA/i.test(line)) {
                    data = [];
                    socket.write('354 go\r\n');
                } else if (/^QUIT/i.test(line)) {
                    socket.end('221 bye\r\n');
                } else {
                    socket.write('250 ok\r\n');
                }
            }
        });
    });
}

async function until(check, what, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await check();
        if (value) {
            return value;
        }
        if (Date.now() > deadline) {
            throw new Error(`Timed out waiting for ${what}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}

async function startApp(env = {}, prepareUploads = () => {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gwas-web-test-'));
    const worker = path.join(root, 'worker');
    const uploads = path.join(root, 'uploads');
    fs.mkdirSync(path.join(worker, 'data', 'output'), { recursive: true });
    fs.mkdirSync(uploads);
    prepareUploads(uploads);

    const mails = [];
    const smtp = mailSink(mails);
    const smtpPort = await listen(smtp);
    const probe = net.createServer();
    const port = await listen(probe);
    await new Promise((resolve) => probe.close(resolve));

    let output = '';
    const child = spawn(process.execPath, ['server.js'], {
        cwd: repo,
        env: {
            ...process.env,
            PATH: `${path.join(__dirname, 'bin')}:${process.env.PATH}`,
            PORT: String(port),
            BASE_URL: 'http://gwas.test',
            UPLOADS_DIR: uploads,
            DOCKER_CONTAINER: 'gwas-worker',
            SMTP_HOST: '127.0.0.1',
            SMTP_PORT: String(smtpPort),
            SMTP_SECURE: 'false',
            SMTP_USER: '',
            SMTP_PASS: '',
            SMTP_FROM: 'noreply@gwas.test',
            MAX_CONCURRENT_TASKS: '1',
            PROCESSING_DELAY_MS: '0',
            FAKE_WORKER: worker,
            FAKE_SCRIPTS: path.join(repo, 'gwasScripts'),
            FAKE_GWAS: 'ok',
            ...env
        }
    });
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });

    const url = `http://127.0.0.1:${port}`;
    const app = {
        url, uploads, worker, mails, until,
        calls: () => fs.readFileSync(path.join(worker, 'calls'), 'utf8'),
        get: async (route) => (await fetch(url + route)).json(),
        submit: async (fields) => {
            const response = await fetch(`${url}/api/upload`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: 'user@example.com', targetPath: '/data/input/', selectedGrain: 'ecoli1', ...fields })
            });
            return { status: response.status, body: await response.json() };
        },
        finished: (taskId, timeoutMs) => until(async () => {
            const { task } = await app.get(`/api/status/${taskId}`);
            return ['completed', 'failed'].includes(task.status) && task;
        }, `task ${taskId}`, timeoutMs),
        stop: async () => {
            if (child.exitCode === null) {
                const exited = new Promise((resolve) => child.once('exit', resolve));
                child.kill('SIGTERM');
                await exited;
            }
            smtp.close();
            fs.rmSync(root, { recursive: true, force: true });
        }
    };

    try {
        await until(async () => {
            if (child.exitCode !== null) {
                throw new Error(`server exited:\n${output}`);
            }
            return fetch(`${url}/health`).then((r) => r.ok, () => false);
        }, 'server start');
    } catch (error) {
        await app.stop();
        throw error;
    }
    return app;
}

module.exports = { startApp, repo };
