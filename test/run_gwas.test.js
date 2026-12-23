// 06_run_gwas.sh must fail when kmers_gwas.py exits 0 without complete results.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const scripts = path.join(__dirname, '..', 'gwasScripts');

// Run the script with a stub kmers_gwas.py whose effect in $OUT is given as shell commands
function run(t, effect) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-gwas-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(root, 'lib'));
    fs.writeFileSync(path.join(root, 'lib', 'libgfortran.so.3'), '');
    const out = path.join(root, 'out');
    fs.writeFileSync(path.join(bin, 'python2.7'), `#!/bin/bash\nOUT=${out}\nmkdir -p $OUT/kmers/output\n${effect}\nexit 0\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'python3'), '#!/bin/bash\nexit 1\n', { mode: 0o755 });
    return spawnSync('bash', ['06_run_gwas.sh', '31', 'E_Coli_1/resistence.pheno', '1', out], {
        cwd: scripts, encoding: 'utf8',
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CONDA_PREFIX: root }
    });
}

const COMPLETE = 'echo 5 > $OUT/kmers/threshold_5per; echo 4 > $OUT/kmers/threshold_10per; '
    + 'echo x > $OUT/kmers/output/phenotype_value.assoc.txt.gz';

test('complete results succeed, even if only the report fails', (t) => {
    const result = run(t, COMPLETE);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /WARNING: report generation failed/);
});

test('too few accessions is a failure', (t) => {
    const result = run(t, 'touch $OUT/NOT_ENOUGH_DATA');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^Error: too few accessions/m);
});

test('missing or empty results are a failure', (t) => {
    for (const [effect, file] of [
        ['true', 'threshold_5per'],
        [`${COMPLETE}; : > $OUT/kmers/threshold_10per`, 'threshold_10per'],
        [`${COMPLETE}; rm $OUT/kmers/output/*`, 'phenotype_value.assoc.txt.gz']
    ]) {
        const result = run(t, effect);
        assert.equal(result.status, 1, file);
        assert.match(result.stderr, new RegExp(`^Error: .*${file} is missing`, 'm'));
    }
});
