// Parsing and validation of uploaded phenotype tables.
// Whatever the user uploads (comma or tab, any line ending, header or not) is normalized to the only
// format kmers_gwas.py reads correctly: tab-separated with an "accession_id<TAB>phenotype_value" header.

// kmers_gwas.py stops below this many accessions (--min_data_points default)
const MIN_ACCESSIONS = 30;
const HEADER = 'accession_id\tphenotype_value';
const NUMBER_PATTERN = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const MISSING_PATTERN = /^(na|nan|n\/a|null)$/i;

function isNumber(value) {
    return NUMBER_PATTERN.test(value) && Number.isFinite(Number(value));
}

// GEMMA reads -9 in a .fam file as a missing phenotype, so it cannot be used as a real value
function isMissing(value) {
    return MISSING_PATTERN.test(value) || (isNumber(value) && Number(value) === -9);
}

function listPreview(items, max = 10) {
    const more = items.length > max ? ` (and ${items.length - max} more)` : '';
    return items.slice(0, max).join(', ') + more;
}

function fail(message) {
    return { ok: false, message };
}

/**
 * Split a two-column table into rows: { line, id, value }. Blank lines are ignored.
 */
function parseTwoColumnTable(text) {
    if (!text || typeof text !== 'string') {
        return fail('Table content cannot be empty');
    }

    const rows = [];
    const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
    for (let i = 0; i < lines.length; i++) {
        if (!lines[i].trim()) {
            continue;
        }
        const columns = lines[i].trim().split(/\t|,/).map((col) => col.trim());
        if (columns.length !== 2) {
            return fail(`Line ${i + 1} does not have exactly two columns`);
        }
        if (!columns[0] || !columns[1]) {
            return fail(`Line ${i + 1} contains empty values`);
        }
        rows.push({ line: i + 1, id: columns[0], value: columns[1] });
    }

    return rows.length > 0 ? { ok: true, rows } : fail('Table content cannot be empty');
}

/**
 * Accession IDs of an example phenotype file (header optional)
 */
function accessionsFromTable(text) {
    const parsed = parseTwoColumnTable(text);
    if (!parsed.ok) {
        return parsed;
    }
    const ids = parsed.rows.map((row) => row.id);
    if (ids[0].toLowerCase() === 'accession_id') {
        ids.shift();
    }
    return { ok: true, accessions: new Set(ids) };
}

/**
 * Validate an uploaded phenotype table against the accessions of a dataset.
 * Returns { ok, message } on failure, or
 * { ok, table, rowCount, accessionCount, warnings } with the normalized table text.
 */
function preparePhenotype(text, allowedAccessions, datasetLabel) {
    const parsed = parseTwoColumnTable(text);
    if (!parsed.ok) {
        return parsed;
    }

    let rows = parsed.rows;
    const first = rows[0];
    // Header: named accession_id, or a first line that is neither a known accession nor a phenotype value
    const hasHeader = first.id.toLowerCase() === 'accession_id'
        || (!allowedAccessions.has(first.id) && !isNumber(first.value) && !isMissing(first.value));
    if (hasHeader) {
        rows = rows.slice(1);
    }
    if (rows.length === 0) {
        return fail('Input table must contain at least one accession_id row');
    }

    const unknown = [...new Set(rows.map((row) => row.id).filter((id) => !allowedAccessions.has(id)))];
    if (unknown.length > 0) {
        return fail(`accession_id check failed for ${datasetLabel}. Missing accession_id values: ${listPreview(unknown)}`);
    }

    const notNumeric = rows.filter((row) => !isMissing(row.value) && !isNumber(row.value));
    if (notNumeric.length > 0) {
        return fail('Phenotype values must be numbers (use NA for missing). Not numeric: '
            + listPreview(notNumeric.map((row) => `line ${row.line} "${row.value.slice(0, 40)}"`), 5));
    }

    const warnings = [];
    const used = rows.filter((row) => !isMissing(row.value));
    if (used.length < rows.length) {
        warnings.push(`${rows.length - used.length} row(s) with a missing phenotype (NA or -9) were left out.`);
    }

    const counts = new Map();
    used.forEach((row) => counts.set(row.id, (counts.get(row.id) || 0) + 1));
    if (counts.size < MIN_ACCESSIONS) {
        return fail(`At least ${MIN_ACCESSIONS} accessions with a phenotype value are needed; this table has ${counts.size}`);
    }
    if (new Set(used.map((row) => Number(row.value))).size < 2) {
        return fail('All phenotype values are identical; there is no variation to associate');
    }

    const repeated = [...counts.keys()].filter((id) => counts.get(id) > 1);
    if (repeated.length > 0) {
        warnings.push(`${repeated.length} accession(s) appear more than once; their values will be averaged: ${listPreview(repeated)}`);
    }

    return {
        ok: true,
        table: `${HEADER}\n${used.map((row) => `${row.id}\t${row.value}`).join('\n')}\n`,
        rowCount: used.length,
        accessionCount: counts.size,
        warnings
    };
}

module.exports = { MIN_ACCESSIONS, parseTwoColumnTable, accessionsFromTable, preparePhenotype };
