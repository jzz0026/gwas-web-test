#!/usr/bin/env python3
"""Summary report for one kmersGWAS run: summary, plots, significant k-mers, Manhattan plot.

Usage: python3 07_report.py --outdir <kmers_gwas outdir> --dataset <dataset dir> --pheno <uploaded phenotype>
                            [--threads N] [--label "dataset name"]

Writes <outdir>/report/: report.html, significant_kmers.tsv, significant_kmers.fa and PNG figures.
Optional dataset files:
  <dataset>/reference/genome.*.ebwt   bowtie (v1) index of a reference genome -> k-mer positions, Manhattan plot
  <dataset>/about.txt                 description and citation shown in the report
Written for python 3.6 / matplotlib 2.1 (Ubuntu 18.04 worker image).
"""
import argparse
import collections
import gzip
import html
import math
import os
import shutil
import subprocess
import sys

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

BLUE, ORANGE, AQUA = "#257de0", "#f47230", "#00b894"
INK, INK2, GRID, LIGHT, DARK = "#191919", "#666666", "#e6e6e6", "#b3b3b3", "#4d4d4d"
plt.rcParams.update({
    "font.size": 10, "axes.edgecolor": INK2, "axes.labelcolor": INK, "xtick.color": INK2,
    "ytick.color": INK2, "axes.spines.top": False, "axes.spines.right": False,
    "axes.grid": True, "grid.color": GRID, "grid.linewidth": 0.8, "axes.axisbelow": True,
    "legend.frameon": False, "savefig.dpi": 150, "figure.facecolor": "white",
})


def kmer_seq(rs):
    return rs.split("_")[0]


def read_gemma(lines):
    """GEMMA assoc rows -> list of (k-mer, -log10 P, af)."""
    rows = []
    for line in lines:
        c = line.split()
        if not c or c[0] == "chr":
            continue
        rows.append((kmer_seq(c[1]), -math.log10(max(float(c[-1]), 1e-300)), float(c[6])))
    return rows


def read_table(path):
    """Two-column table (tab or comma), optional header -> list of (id, value string)."""
    rows = []
    with open(path) as f:
        for line in f:
            c = [x.strip() for x in line.replace(",", "\t").split("\t")]
            if len(c) >= 2 and c[0] and c[0].lower() != "accession_id":
                rows.append((c[0], c[1]))
    return rows


def save(fig, path):
    fig.savefig(path, bbox_inches="tight")
    plt.close(fig)


def map_kmers(kmers, index, threads, workdir):
    """Map k-mers with bowtie -a --best --strata (as in Voichek & Weigel 2020).
    Returns ({k-mer: [(chrom, centre position)]}, [(chrom, length)] in reference order)."""
    fa = os.path.join(workdir, "tested_kmers.fa")
    sam = os.path.join(workdir, "tested_kmers.sam")
    with open(fa, "w") as f:
        for i, k in enumerate(kmers):
            f.write(">%s\n%s\n" % (k, k))
    with open(sam, "w") as out:
        subprocess.check_call(["bowtie", "-f", "-a", "--best", "--strata", "-S", "--no-unal",
                               "-p", str(threads), index, fa], stdout=out, stderr=subprocess.DEVNULL)
    hits, chroms = collections.defaultdict(list), []
    with open(sam) as f:
        for line in f:
            if line.startswith("@SQ"):
                tags = dict(t.split(":", 1) for t in line.rstrip("\n").split("\t")[1:])
                chroms.append((tags["SN"], int(tags["LN"])))
            elif not line.startswith("@"):
                c = line.split("\t")
                if c[2] != "*":
                    hits[c[0]].append((c[2], int(c[3]) + len(c[9]) // 2))
    os.remove(fa)
    os.remove(sam)      # intermediate: positions of the significant k-mers are in significant_kmers.tsv
    return hits, chroms


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--outdir", required=True)
    ap.add_argument("--dataset", required=True)
    ap.add_argument("--pheno", required=True)
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--label", default="")
    a = ap.parse_args()

    kdir = os.path.join(a.outdir, "kmers")
    rdir = os.path.join(a.outdir, "report")
    os.makedirs(rdir, exist_ok=True)
    label = a.label or os.path.basename(os.path.normpath(a.dataset))

    # ---------- inputs ----------
    thr5 = float(open(os.path.join(kdir, "threshold_5per")).read())
    thr10 = float(open(os.path.join(kdir, "threshold_10per")).read())
    with gzip.open(os.path.join(kdir, "output", "phenotype_value.assoc.txt.gz"), "rt") as f:
        tested = read_gemma(f)
    tested.sort(key=lambda r: -r[1])
    perm, real_top = [], None
    for line in open(os.path.join(kdir, "best_pvals")):
        c = line.split()
        if len(c) == 2:
            if c[0].startswith("P"):
                perm.append(float(c[1]))
            elif c[0] == "phenotype_value":
                real_top = float(c[1])
    perm.sort(reverse=True)
    uploaded = read_table(a.pheno)
    used = read_table(os.path.join(a.outdir, "pheno.phenotypes"))
    used_values = [float(v) for _, v in used]
    names = set(l.strip() for l in open(os.path.join(a.dataset, "kmers_table.names")) if l.strip())
    not_in_table = [i for i, _ in uploaded if i not in names]
    about = open(os.path.join(a.dataset, "about.txt")).read().strip() \
        if os.path.exists(os.path.join(a.dataset, "about.txt")) else ""

    sig = [r for r in tested if r[1] >= thr10]
    n5 = sum(1 for r in tested if r[1] >= thr5)

    # ---------- optional mapping ----------
    index = os.path.join(a.dataset, "reference", "genome")
    hits, chroms, map_note = {}, [], "No reference genome configured for this dataset: no positions or Manhattan plot."
    if os.path.exists(index + ".1.ebwt"):
        if shutil.which("bowtie"):
            hits, chroms = map_kmers([r[0] for r in tested], index, a.threads, rdir)
            map_note = ""
        else:
            map_note = "bowtie not installed in the worker: no positions or Manhattan plot."

    # ---------- figures ----------
    figs = []
    # ranked P values
    n = min(300, len(tested))
    fig, ax = plt.subplots(figsize=(7.5, 4))
    ax.scatter(range(1, n + 1), [r[1] for r in tested[:n]], s=10, color=INK2, linewidths=0,
               label="Tested k-mers (top %d of %s)" % (n, format(len(tested), ",")))
    ax.axhline(thr5, color=BLUE, lw=2, label="5%% threshold (%.2f): %d k-mers" % (thr5, n5))
    ax.axhline(thr10, color=BLUE, lw=2, ls="--", label="10%% threshold (%.2f): %d k-mers" % (thr10, len(sig)))
    ax.set_xlim(0, n)
    ax.set_xlabel("k-mer rank by P value")
    ax.set_ylabel("-log10 P")
    ax.set_title("Most associated k-mers and permutation thresholds", loc="left", color=INK)
    ax.legend(loc="upper right", fontsize=8.5)
    save(fig, os.path.join(rdir, "fig_ranked_kmers.png"))
    figs.append(("fig_ranked_kmers.png", "Most associated k-mers, ranked by P value. Lines: permutation-based "
                 "family-wise thresholds (5% solid, 10% dashed); k-mers above a line pass it."))

    # permutation null
    if perm:
        fig, ax = plt.subplots(figsize=(6.5, 3.6))
        ax.hist(perm, bins=20, color=LIGHT, edgecolor="white", linewidth=1,
                label="Top -log10 P per permutation (n=%d)" % len(perm))
        ax.axvline(thr5, color=BLUE, lw=2, label="5%% threshold (%.2f)" % thr5)
        ax.axvline(thr10, color=BLUE, lw=2, ls="--", label="10%% threshold (%.2f)" % thr10)
        if real_top is not None:
            ax.axvline(real_top, color=ORANGE, lw=2, label="Top k-mer, real phenotype (%.2f)" % real_top)
        ax.set_xlabel("-log10 P")
        ax.set_ylabel("Permutations")
        ax.set_title("Permutation null distribution", loc="left", color=INK)
        ax.legend(loc="upper left", fontsize=8.5, bbox_to_anchor=(1.01, 1.0))   # right of the axes
        save(fig, os.path.join(rdir, "fig_permutation_null.png"))
        figs.append(("fig_permutation_null.png", "Best P value of each phenotype permutation. The 5% (10%) "
                     "threshold is the 5th (10th) highest of 100 permutations, so it varies between runs."))

    # phenotype distribution
    fig, ax = plt.subplots(figsize=(7.5, 3.4))
    ax.hist(used_values, bins=30, color=AQUA, edgecolor="white", linewidth=1)
    ax.set_xlabel("Phenotype value")
    ax.set_ylabel("Accessions")
    ax.set_title("Phenotype of the %d accessions analysed" % len(used_values), loc="left", color=INK)
    save(fig, os.path.join(rdir, "fig_phenotype.png"))
    figs.append(("fig_phenotype.png", "Distribution of the phenotype values used (accessions present in the "
                 "k-mer table). Check for outliers or strong skew."))

    # Manhattan
    n_unmapped_sig = n_multi_sig = 0
    if chroms:
        total = sum(l for _, l in chroms)
        shown = [(c, l) for c, l in chroms if l >= 0.01 * total] or chroms
        offset, start = {}, 0
        for c, l in shown:
            offset[c] = start
            start += l
        pts = [(offset[h[0][0]] + h[0][1], r[1], h[0][0]) for r in tested
               for h in [hits.get(r[0], [])] if len(h) == 1 and h[0][0] in offset]
        n_unmapped_sig = sum(1 for r in sig if r[0] not in hits)
        n_multi_sig = sum(1 for r in sig if len(hits.get(r[0], [])) > 1)
        fig, ax = plt.subplots(figsize=(9, 4))
        for i, (c, _) in enumerate(shown):
            ax.scatter([p[0] for p in pts if p[2] == c], [p[1] for p in pts if p[2] == c], s=6, linewidths=0,
                       color=LIGHT if i % 2 == 0 else DARK, zorder=2)
        s5 = [p for p in pts if p[1] >= thr5]
        ax.scatter([p[0] for p in s5], [p[1] for p in s5], s=26, facecolors="none", edgecolors=INK,
                   linewidths=1, zorder=3, label="Pass 5%% threshold, uniquely mapped (n=%d)" % len(s5))
        ax.axhline(thr5, color=BLUE, lw=2, label="5%% threshold (%.2f)" % thr5)
        ax.axhline(thr10, color=BLUE, lw=1.5, ls="--", label="10%% threshold (%.2f)" % thr10)
        ax.set_xticks([offset[c] + l / 2 for c, l in shown])
        ax.set_xticklabels([c for c, _ in shown])
        ax.set_xlabel("Chromosome / sequence")
        ax.grid(axis="x", visible=False)
        ax.set_xlim(0, start)
        ax.set_ylabel("-log10 P")
        ax.set_title("Tested k-mers mapped uniquely to the reference (%s of %s)"
                     % (format(len(pts), ","), format(len(tested), ",")), loc="left", color=INK)
        ax.legend(loc="lower left", fontsize=8.5, ncol=3, bbox_to_anchor=(0, 1.08))
        save(fig, os.path.join(rdir, "fig_manhattan.png"))
        figs.append(("fig_manhattan.png", "Only the %s k-mers tested exactly in step 2 are shown, not all "
                     "k-mers in the table. k-mers that map to several places or to no place in the reference are "
                     "not shown; among those passing the 10%% threshold: %d multi-mapped, %d unmapped (listed in "
                     "the table below). Unmapped k-mers can be real variants absent from the reference."
                     % (format(len(tested), ","), n_multi_sig, n_unmapped_sig)))

    # ---------- significant k-mers: TSV + FASTA ----------
    def position(k):
        h = hits.get(k, [])
        if not chroms:
            return ("", "", "")
        if not h:
            return ("unmapped", "", "0")
        if len(h) > 1:
            return ("multi", "", str(len(h)))
        return (h[0][0], str(h[0][1]), "1")

    with open(os.path.join(rdir, "significant_kmers.tsv"), "w") as f:
        f.write("rank\tkmer\tneg_log10_p\tpasses\tgemma_af\tchrom\tposition\tn_hits\n")
        for i, r in enumerate(sig, 1):
            chrom, pos, nh = position(r[0])
            f.write("%d\t%s\t%.4f\t%s\t%.3f\t%s\t%s\t%s\n"
                    % (i, r[0], r[1], "5%" if r[1] >= thr5 else "10%", r[2], chrom, pos, nh))
    with open(os.path.join(rdir, "significant_kmers.fa"), "w") as f:
        for i, r in enumerate(sig, 1):
            f.write(">kmer%d_p%.2f\n%s\n" % (i, r[1], r[0]))

    # ---------- HTML ----------
    e = html.escape
    warn = []
    if len(used) < len(uploaded):
        warn.append("%d of %d uploaded accessions were not used (not in the k-mer table or missing values)."
                    % (len(uploaded) - len(used), len(uploaded)))
    if not_in_table:
        warn.append("Not in the k-mer table: %s%s" % (", ".join(e(x) for x in not_in_table[:20]),
                                                     " ..." if len(not_in_table) > 20 else ""))
    if not sig:
        warn.append("No k-mer passed the 10% threshold.")
    if map_note:
        warn.append(e(map_note))
    rows_html = "".join(
        "<tr><td>%d</td><td class='seq'>%s</td><td>%.2f</td><td>%s</td><td>%.3f</td><td>%s</td><td>%s</td></tr>"
        % ((i, r[0], r[1], "5%" if r[1] >= thr5 else "10%", r[2]) + position(r[0])[:2])
        for i, r in enumerate(sig[:100], 1))
    figs_html = "".join("<figure><img src='%s' alt='%s'><figcaption>%s</figcaption></figure>"
                        % (f, f, e(cap)) for f, cap in figs)
    summary = [
        ("Dataset", e(label)),
        ("Accessions uploaded / analysed", "%d / %d" % (len(uploaded), len(used))),
        ("k-mers tested exactly (step 2)", format(len(tested), ",")),
        ("Best k-mer -log10 P", "%.2f" % tested[0][1] if tested else "-"),
        ("5% threshold (-log10 P) / k-mers passing", "%.2f / %d" % (thr5, n5)),
        ("10% threshold (-log10 P) / k-mers passing", "%.2f / %d" % (thr10, len(sig))),
        ("Permutations", str(len(perm))),
    ]
    page = """<!DOCTYPE html><html><head><meta charset="utf-8"><title>k-mer GWAS report</title>
<style>
body{font-family:Helvetica,Arial,sans-serif;color:#191919;max-width:980px;margin:24px auto;padding:0 16px;line-height:1.45}
h1{font-size:22px}h2{font-size:17px;margin-top:28px;border-bottom:1px solid #e6e6e6;padding-bottom:4px}
table{border-collapse:collapse;font-size:13px}td,th{border-bottom:1px solid #e6e6e6;padding:4px 10px;text-align:left}
th{color:#666}.seq{font-family:monospace}.warn{background:#fff6e5;border-left:3px solid #f47230;padding:6px 10px;margin:6px 0}
figure{margin:18px 0}img{max-width:100%%}figcaption{font-size:13px;color:#666}.note{font-size:13px;color:#444}
</style></head><body>
<h1>k-mer GWAS report</h1>
<table>%s</table>
%s
<h2>Figures</h2>%s
<h2>K-mers passing the 10%% threshold</h2>
<p class="note">Top 100 shown; all are in <code>significant_kmers.tsv</code> (with positions) and
<code>significant_kmers.fa</code> (for BLAST). "passes" is the strictest threshold passed.
gemma_af is the allele frequency reported by GEMMA.</p>
<table><tr><th>#</th><th>k-mer</th><th>-log10 P</th><th>passes</th><th>gemma_af</th><th>chrom</th><th>position</th></tr>%s</table>
<h2>How to read this</h2>
<ul class="note">
<li>Method: kmersGWAS (Voichek &amp; Weigel 2020, Nat Genet 52:534). Step 1 scores all k-mers with an approximate
linear mixed model and keeps the top %s; step 2 computes exact P values for them with GEMMA, using the kinship
matrix of the dataset.</li>
<li>Thresholds are family-wise, from phenotype permutations. With 100 permutations the 5%% threshold is the 5th highest
permutation value, so repeating a run gives a somewhat different threshold; the P values themselves do not change.</li>
<li>Several neighbouring k-mers usually tag the same variant: count loci, not k-mers.</li>
</ul>
%s
<p class="note">Raw outputs: <code>kmers/pass_threshold_5per</code>, <code>kmers/pass_threshold_10per</code>,
<code>kmers/output/phenotype_value.assoc.txt.gz</code> (all tested k-mers), <code>log_file</code>.</p>
</body></html>""" % (
        "".join("<tr><th>%s</th><td>%s</td></tr>" % (k, v) for k, v in summary),
        "".join("<div class='warn'>%s</div>" % w for w in warn),
        figs_html, rows_html, format(len(tested), ","),
        ("<h2>Dataset</h2><p class='note'>%s</p>" % e(about).replace("\n", "<br>")) if about else "")
    with open(os.path.join(rdir, "report.html"), "w") as f:
        f.write(page)
    print("Report: %s (%d k-mers pass 10%%, %d pass 5%%)" % (os.path.join(rdir, "report.html"), len(sig), n5))


if __name__ == "__main__":
    sys.exit(main())
