// The pages must also work below a path prefix, e.g. https://host/proxy/3000/ (VS Code / Open OnDemand proxy).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const page = (name) => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8');

test('pages use no absolute paths to the app', () => {
    for (const name of ['index.html', 'task.html']) {
        assert.doesNotMatch(page(name), /['"`]\/(api|task|health)\b|(href|src|action)="\/"/, name);
    }
});

test('page links resolve inside the prefix', () => {
    const resolve = (name, base) => [...page(name).matchAll(/['"`]((?:\.\.\/)?(?:api|task)\/[^'"`$]*)/g)]
        .map((m) => new URL(m[1], base).pathname);
    const fromIndex = resolve('index.html', 'https://host/proxy/3000/');
    const fromTask = resolve('task.html', 'https://host/proxy/3000/task/some-id');
    assert.ok(fromIndex.length >= 5 && fromTask.length >= 4);
    for (const link of [...fromIndex, ...fromTask]) {
        assert.match(link, /^\/proxy\/3000\/(api|task)\//);
    }
});
