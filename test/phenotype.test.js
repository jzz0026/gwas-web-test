const test = require('node:test');
const assert = require('node:assert/strict');
const { accessionsFromTable, preparePhenotype } = require('../lib/phenotype');

const ids = Array.from({ length: 40 }, (_, i) => `acc${i + 1}`);
const allowed = new Set(ids);
const lines = (n = 40, sep = '\t') => ids.slice(0, n).map((id, i) => `${id}${sep}${i + 0.5}`);
const prepare = (rows, eol = '\n') => preparePhenotype(rows.join(eol), allowed, 'Test set');
const EXPECTED = `accession_id\tphenotype_value\n${lines().join('\n')}\n`;

function rejects(result, pattern) {
    assert.equal(result.ok, false);
    assert.match(result.message, pattern);
}

test('every accepted input style gives the same tab-separated table with a header', () => {
    const header = 'accession_id\tphenotype_value';
    const styles = {
        'tab, header': prepare([header, ...lines()]),
        'comma, header': prepare(['accession_id,phenotype_value', ...lines(40, ',')]),
        'no header': prepare(lines()),
        'comma, no header': prepare(lines(40, ',')),
        'other header names': prepare(['sample\tFT10', ...lines()]),
        'Windows line endings': prepare([header, ...lines()], '\r\n'),
        'old Mac line endings': prepare([header, ...lines()], '\r'),
        'BOM, blank lines, spaces': prepare([`\uFEFF${header}`, '', ...lines(40, ' , '), '  ', ''])
    };
    for (const [name, result] of Object.entries(styles)) {
        assert.equal(result.ok, true, `${name}: ${result.message}`);
        assert.equal(result.table, EXPECTED, name);
        assert.equal(result.rowCount, 40, name);
        assert.deepEqual(result.warnings, [], name);
    }
});

test('a first data row with a bad value is an error, not a header', () => {
    rejects(prepare(['acc1\ttall', ...lines().slice(1)]), /line 1 "tall"/);
});

test('an unknown accession in the first row is not mistaken for a header', () => {
    rejects(prepare(['typo1\t5', ...lines()]), /Missing accession_id values: typo1$/);
});

test('number formats', () => {
    const good = ['1', '-2.5', '+3', '.5', '4.', '1e3', '1.2E-4'];
    const result = prepare([...good.map((v, i) => `acc${i + 1}\t${v}`), ...lines().slice(good.length)]);
    assert.equal(result.ok, true, result.message);
    for (const bad of ['abc', '1.2.3', '0x10', 'Infinity', '1e999', '5 cm']) {
        rejects(prepare([...lines().slice(0, 39), `acc40\t${bad}`]), /must be numbers.*line 40/);
    }
});

test('missing values are left out with a warning', () => {
    const result = prepare(['acc1\tNA', 'acc2\tnan', 'acc3\t-9', 'acc4\t-9.0', ...lines().slice(4)]);
    assert.equal(result.ok, true, result.message);
    assert.equal(result.rowCount, 36);
    assert.doesNotMatch(result.table, /NA|nan|-9/);
    assert.match(result.warnings[0], /^4 row\(s\) with a missing phenotype/);
});

test('at least 30 distinct accessions with a value', () => {
    assert.equal(prepare(lines(30)).ok, true);
    rejects(prepare(lines(29)), /At least 30 accessions.*has 29/);
    rejects(prepare([...lines(29), 'acc30\tNA']), /has 29/);
    rejects(prepare([...lines(29), 'acc1\t7']), /has 29/);
});

test('repeated accessions are kept for averaging, with a warning', () => {
    const result = prepare([...lines(), 'acc1\t9.5']);
    assert.equal(result.ok, true);
    assert.equal(result.rowCount, 41);
    assert.equal(result.accessionCount, 40);
    assert.match(result.warnings[0], /^1 accession\(s\) appear more than once.*acc1$/);
});

test('malformed tables', () => {
    rejects(preparePhenotype('', allowed, 'x'), /empty/);
    rejects(preparePhenotype(['a'], allowed, 'x'), /empty/);
    rejects(prepare(['accession_id\tphenotype_value']), /at least one/);
    rejects(prepare(['acc1\t1\t2']), /Line 1 does not have exactly two columns/);
    rejects(prepare(['acc1\t1', 'acc2,']), /Line 2 contains empty values/);
    rejects(prepare(ids.map((id) => `${id}\t5`)), /identical/);
});

test('accessions of an example table, with or without header', () => {
    assert.deepEqual([...accessionsFromTable('accession_id\tv\na\t1\nb\t2\n').accessions], ['a', 'b']);
    assert.deepEqual([...accessionsFromTable('a\t1\nb\t2\n').accessions], ['a', 'b']);
});
