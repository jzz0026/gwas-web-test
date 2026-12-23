#!/bin/bash
#SBATCH --account=small_grains
#SBATCH --partition=kgwasflow_test_elly
#SBATCH --job-name="S5"
#SBATCH -N1
#SBATCH -n1
#SBATCH --mem=200GB
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=48
#SBATCH -t 2-00:00:00
#SBATCH -o "./log/stdout.%j.%N"
#SBATCH -e "./log/stderr.%j.%N"

set -e

# Usage: bash 06_run_gwas.sh <KMER_LENGTH> <PHENO_FILE> <THREADS> [OUTDIR] [--dont_remove_intermediates]
# Example: bash 06_run_gwas.sh 31 disease.pheno 8 /data/output/output_task_1
#
# If you see "libgfortran.so.3: cannot open shared object file", install it:
#   conda install -c conda-forge libgfortran=3.0.0
# (On older Ubuntu/Debian you can use: sudo apt install libgfortran3)

#
# Per-dataset settings come from the environment (server.js sets them for the selected dataset):
#   GWAS_DATASET_DIR    directory holding kmers_table.{table,names,kinship}   (default ./E_Coli_1)
#   GWAS_KMERS_NUMBER   k-mers kept from step 1 for exact GEMMA tests          (default 100000)
#                       Voichek & Weigel 2020: ~10,000 for A. thaliana, 100,000 for maize/tomato

KMER_LENGTH="$1"
DATASET_DIR="${GWAS_DATASET_DIR:-./E_Coli_1}"
KMERS_NUMBER="${GWAS_KMERS_NUMBER:-100000}"
PHENO_FILE="${2:-$DATASET_DIR/resistence.pheno}"   # default E. coli phenotype file
THREADS="${3:-8}"
OUTDIR="${4:-output_dir}"

if [[ ! -f "$PHENO_FILE" ]]; then
  echo "Error: phenotype file not found: $PHENO_FILE" >&2
  exit 1
fi

# GEMMA needs libgfortran.so.3 (not .so.5). Find it and set LD_LIBRARY_PATH.
GEMMA_LIB=""
for dir in "${CONDA_PREFIX:-}/lib" /usr/lib/x86_64-linux-gnu /usr/lib external_programs/lib; do
  [[ -z "$dir" || ! -d "$dir" ]] && continue
  if [[ -f "$dir/libgfortran.so.3" || -f "$dir/libgfortran.so.3.0.0" ]]; then
    GEMMA_LIB="$dir"
    break
  fi
done
if [[ -n "$GEMMA_LIB" ]]; then
  export LD_LIBRARY_PATH="${GEMMA_LIB}${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
else
  echo "Error: libgfortran.so.3 not found (required by GEMMA). Install with:" >&2
  echo "  conda install -c conda-forge libgfortran=3.0.0" >&2
  echo "Then run this script again with your conda env activated." >&2
  exit 1
fi

# Run k-mers-based GWAS with permutation-based threshold
rm -rf "$OUTDIR"
EXTRA_ARGS=()
[[ "$5" == "--dont_remove_intermediates" ]] && EXTRA_ARGS+=(--dont_remove_intermediates)
echo "Dataset: $DATASET_DIR   kmers_number: $KMERS_NUMBER   threads: $THREADS"
python2.7 ./kmers_gwas.py --pheno "$PHENO_FILE" --kmers_number "$KMERS_NUMBER" --kmers_table "$DATASET_DIR/kmers_table" -l "$KMER_LENGTH" -p "$THREADS" --outdir "$OUTDIR" --gemma_path ./external_programs/gemma_0_96 "${EXTRA_ARGS[@]}"

# kmers_gwas.py exits 0 even when it stops early or one of its steps fails, so check its outputs.
if [[ -f "$OUTDIR/NOT_ENOUGH_DATA" ]]; then
  echo "Error: too few accessions with a phenotype value (kmersGWAS needs at least 30)" >&2
  exit 1
fi
for f in threshold_5per threshold_10per; do
  if [[ ! -s "$OUTDIR/kmers/$f" ]]; then
    echo "Error: kmersGWAS did not finish: kmers/$f is missing" >&2
    exit 1
  fi
done
ASSOC="$OUTDIR/kmers/output/phenotype_value.assoc.txt"   # gzipped unless intermediates are kept
if [[ ! -s "$ASSOC.gz" && ! -s "$ASSOC" ]]; then
  echo "Error: kmersGWAS did not finish: kmers/output/phenotype_value.assoc.txt.gz is missing" >&2
  exit 1
fi

# Summary report (figures, significant k-mers, Manhattan plot if the dataset has reference/genome.*.ebwt).
# A failed report does not fail the run: the kmersGWAS results above are complete.
if python3 ./07_report.py --outdir "$OUTDIR" --dataset "$DATASET_DIR" --pheno "$PHENO_FILE" --threads "$THREADS" \
     --label "${GWAS_DATASET_LABEL:-}"; then
  echo "Report: $OUTDIR/report/report.html"
else
  echo "WARNING: report generation failed; kmersGWAS results are in $OUTDIR" >&2
fi

echo "GWAS run complete. See $OUTDIR for results."