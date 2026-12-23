# GWAS Web Data Upload System

A complete web application for uploading two-column table data to a Docker environment for processing. The system supports file upload, asynchronous task processing, email notifications, and result download.

## Features

- CSV file upload or manual table input
- Automatic file copy into Docker container via `docker cp`
- Email notification when a task completes or fails
- Downloadable task result file
- Real-time task status polling
- Responsive browser UI

## Architecture

```text
┌─────────────────────┐
│ Frontend (HTML/JS)  │
│ - File upload       │
│ - Manual input      │
└──────────┬──────────┘
           │
┌──────────▼──────────┐
│ Express Server      │
│ - Accepts requests  │
│ - Docker copy/run   │
│ - Sends emails      │
└──────────┬──────────┘
           │
    ┌──────┴──────┐
    │             │
┌───▼────┐   ┌───▼──────┐
│ Docker │   │ SMTP     │
│ Worker │   │ Service  │
└────────┘   └──────────┘
```

## Quick Start

### Prerequisites

- Docker and Docker Compose
- Node.js 18+ (for local development)
- A modern browser

### Start with Docker Compose (recommended)

```bash
# 1) Copy environment template
cp .env.example .env

# Optional: configure SMTP in .env
# SMTP_USER=your-email@gmail.com
# SMTP_PASS=your-app-password
# SMTP_FROM=noreply@gwas.local

# 2) Build and start services
docker-compose up -d

# 3) Follow logs
docker-compose logs -f gwas-web

# 4) Open the app
# Web app:  http://localhost:3000
# MailHog:  http://localhost:8025
```

### Local Development (without Docker app container)

```bash
cp .env.example .env
npm install
npm start
```

### Build and run app image manually

```bash
docker build -t gwas-web:latest .

docker run -p 3000:3000 \
  -e DOCKER_CONTAINER=gwas-worker \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v $(pwd)/uploads:/app/uploads \
  gwas-web:latest
```

## Configuration

### Environment variables

| Variable | Description | Default |
|---|---|---|
| `PORT` | Server port | `3000` |
| `DOCKER_CONTAINER` | Target Docker container name | `gwas-worker` |
| `SMTP_HOST` | SMTP host | `localhost` |
| `SMTP_PORT` | SMTP port | `587` |
| `SMTP_SECURE` | Use TLS/SSL | `false` |
| `SMTP_USER` | SMTP username | empty |
| `SMTP_PASS` | SMTP password | empty |
| `SMTP_FROM` | Sender address | `noreply@gwas.local` |
| `MAX_CONCURRENT_TASKS` | Max tasks running in parallel | `2` |
| `GWAS_THREADS` | Threads per GWAS task (parallel GEMMA runs) | `4` |
| `PROCESSING_DELAY_MS` | Demo delay (ms) | `3000` |
| `BASE_URL` | Public base URL in emails | `http://localhost:3000` |
| `GWAS_RUNNER_IMAGE` | Runner image tag | `gwas-worker:latest` |

### Docker Compose services

- `gwas-web`: Node.js API + frontend (`3000`)
- `gwas-worker`: processing container and shared volumes
- `mailserver`: MailHog SMTP (`1025`) + UI (`8025`)

## API Endpoints

### Upload table data

Request:

```http
POST /api/upload
Content-Type: application/json
```

```json
{
  "email": "user@example.com",
  "targetPath": "/data/input/",
  "taskName": "My Task",
  "selectedGrain": "ecoli1",
  "tableData": "accession_id\tphenotype_value\nERR9353534\t23.52\nERR9353535\t23.61\n..."
}
```

Required fields: `email` (one address), `targetPath`, `tableData`, `selectedGrain`.

Typical response:

```json
{
  "success": true,
  "taskId": "550e8400-e29b-41d4-a716-446655440000",
  "message": "Task received and queued for processing..."
}
```

### Query task status

```http
GET /api/status/{taskId}
```

The status payload includes queue position, progress/stage, and archive metadata such as `archiveReady`, `archiveExpiresAt`, and `archiveRetentionDays`.

### Query queue overview

```http
GET /api/queue
```

Counts only. It does not list task IDs, because a task ID gives access to that task's log and results.

### Download result

```http
GET /api/download/{taskId}
```

### Query task logs

```http
GET /api/logs/{taskId}
```

### List and download example phenotype files

```http
GET /api/examples
GET /api/examples/{grain}/pheno
GET /api/examples/{grain}/download
```

### Health check

```http
GET /health
```

## Table Format

Two columns per line, `accession_id` and a numeric phenotype value, separated by tab or comma. A header line is
optional, and any line ending works: the server converts the table to the tab-separated format with a header that
kmersGWAS needs (`lib/phenotype.js`).

A submission is rejected if a value is not a number, fewer than 30 accessions have a value (the kmersGWAS minimum), or
all values are the same. Accepted with a warning on the task page and in the confirmation email:

- missing values (`NA`, `NaN`, or `-9`, which GEMMA reads as missing): the row is left out
- accessions listed more than once: kmersGWAS averages their values

When uploading, `selectedGrain` must be one of the configured datasets (`ecoli1` or `athaliana`).
The first column values are validated against the dataset's accession list (`kmers_table.names` for
`athaliana`) or, if none is configured, against the selected example phenotype file.

## Deploying on a server (Docker Compose)

1. Put the large dataset files in place on the server (`gwasScripts/<dataset>/kmers_table.table`, `.kinship`,
   optional `reference/genome.*.ebwt`; see "A. thaliana dataset"). They must be real files or hard links inside
   `gwasScripts/`: the worker sees that directory through a bind mount, and symlinks to outside it do not resolve.
   They are excluded from git and from the web image (`.dockerignore`).
2. In `.env`: `BASE_URL` = the address users open (used for links in emails, e.g. `https://gwas.example.org`),
   `GWAS_THREADS`, `MAX_CONCURRENT_TASKS`, and real SMTP settings instead of MailHog.
3. Memory: an A. thaliana task with 32 threads needs up to ~90 GB RAM; choose `GWAS_THREADS` and
   `MAX_CONCURRENT_TASKS` so concurrent tasks fit.
4. `docker compose up -d --build`. For public access put a reverse proxy with HTTPS (e.g. nginx, Caddy) in front of
   port 3000.

Task state survives restarts. It is saved to `uploads/tasks.json` (and each task's log to `uploads/logs/`)
every few seconds and when the app stops. On startup:

- finished tasks come back as they were, so their status pages and download links keep working;
- queued tasks go back into the queue in the same order;
- tasks that were running when the app stopped are queued again and run from the start (any leftover run of
  them in the worker is stopped first);
- a queued or running task whose uploaded input file is gone is marked failed with a request to resubmit.

Archives are deleted after `ARCHIVE_RETENTION_DAYS`; finished task records and their logs are removed after twice
that. Keep `uploads/` on the host (the compose file already mounts `./uploads`) so this survives container rebuilds.

Anyone who can open the page can submit tasks.

After a task's archive is saved to `uploads/`, its raw output and input copy are deleted from the worker. The raw output
of a failed task stays in the worker (`/data/output/output_<taskId>`) for troubleshooting.

## Result report

After kmersGWAS, `gwasScripts/07_report.py` (python3 + matplotlib; bowtie for positions) writes `report/` into the
result folder, so it is part of the downloaded archive:

- `report.html`: summary (accessions uploaded/analysed, thresholds, k-mers passing), warnings, figures, top k-mers
- `fig_ranked_kmers.png`, `fig_permutation_null.png`, `fig_phenotype.png`
- `fig_manhattan.png` and k-mer positions, only if the dataset has `reference/genome.*.ebwt`
- `significant_kmers.tsv` (k-mers passing the 10% threshold, with positions) and `significant_kmers.fa` (for BLAST)

The Manhattan plot shows only the k-mers tested exactly in step 2 (`--kmers_number`), and k-mers that do not map
uniquely are listed but not plotted. A failed report does not fail the task. An optional `about.txt` in the dataset
directory (description, citation) is shown in the report.

## Datasets

Each dataset is a directory `gwasScripts/<dir>/` holding `kmers_table.table`, `kmers_table.names` and
`kmers_table.kinship`, plus an example phenotype. Datasets are configured in `EXAMPLE_GRAINS` in `server.js`
(directory, example, accession list, `--kmers_number`). The server passes the selected dataset to
`06_run_gwas.sh` as `GWAS_DATASET_DIR` and `GWAS_KMERS_NUMBER`.

| Key | Directory | Accessions | `--kmers_number` | Kinship |
|---|---|---|---|---|
| `ecoli1` | `E_Coli_1` | as in example | 100000 | — |
| `athaliana` | `A_thaliana_1001G` | 1,008 (1001 Genomes IDs) | 10001 | SNP-based |

### A. thaliana dataset

The k-mer table of Voichek & Weigel 2020 (Nat Genet 52:534), 1,008 accessions of the 1001 Genomes, from
[Zenodo 3596255](https://zenodo.org/record/3596255). Settings follow the paper (program defaults, `--kmers_number 10001`,
100 permutations); with them the FT10 example reproduces the paper's k-mer P values exactly. Please cite the
paper when using this dataset.

`kmers_table.names` and the example `FT10.pheno` (flowering time at 10 °C, the 876 accessions used in the paper) are in
the repository. The table (59.7 GB) and kinship are not; download and place them once:

```bash
wget -O A_thaliana_1001G_kmers_table.tar.gz https://zenodo.org/api/records/3596255/files/A_thaliana_1001G_kmers_table.tar.gz/content
md5sum A_thaliana_1001G_kmers_table.tar.gz        # 3e5eb108831f1b0939314241ecb261c6
tar -xzf A_thaliana_1001G_kmers_table.tar.gz
# copy, or hard-link if on the same filesystem, into the dataset directory:
ln A_thaliana_1001G_kmers_table/kmers_table.table   gwasScripts/A_thaliana_1001G/
ln A_thaliana_1001G_kmers_table/kmers_table.kinship gwasScripts/A_thaliana_1001G/
```

For positions and a Manhattan plot in the report, also add a bowtie (v1) index of TAIR10 as
`gwasScripts/A_thaliana_1001G/reference/genome.*.ebwt` (e.g. `bowtie-build TAIR10.fa genome`; not in git).

Symbolic links do not work here: the worker container only sees `gwasScripts/`. `kmers_table.kinship` in that
archive is the authors' SNP-based kinship (used by the paper); `kinship_based_on_kmers_table` is not needed.

Resources: one A. thaliana task with 32 threads took ~18 min and up to ~90 GB RAM. Set `GWAS_THREADS` and
`MAX_CONCURRENT_TASKS` so that concurrent tasks fit in the server's memory.

CSV example:

```csv
accession_id,phenotype_value
ERR9353534,23.52
ERR9353535,23.61
```

Tab-separated example:

```text
accession_id	phenotype_value
ERR9353534	23.52
ERR9353535	23.61
```

## Workflow

1. User submits email + table data.
2. Server validates and stores a temporary input file.
3. Task enters queue and is processed asynchronously.
4. Input file is copied into worker container.
5. GWAS script is executed in container.
6. User gets completion/failure email and can download results.

## Tests

```bash
npm install
npm test
```

The tests need Node.js 18+ but no Docker or mail server: they start the app with a stand-in `docker` command
(`test/helpers/bin/docker`) and a local SMTP server. They do not run a real GWAS.

## SMTP Examples

### Gmail

```env
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=your-email@gmail.com
SMTP_PASS=your-app-password
SMTP_FROM=your-email@gmail.com
```

### Company SMTP

```env
SMTP_HOST=mail.company.com
SMTP_PORT=587
SMTP_SECURE=true
SMTP_USER=username
SMTP_PASS=password
SMTP_FROM=noreply@company.com
```

### Local test with MailHog

MailHog is preconfigured in Docker Compose. Open http://localhost:8025.

## FAQ

### How do I change the Docker container name?

Set `DOCKER_CONTAINER` in `.env`, or update `container_name` in `docker-compose.yml`.

### What if docker copy fails?

- Verify target container is running: `docker ps`
- Verify target path exists in the container
- Check app logs: `docker-compose logs gwas-web`

### Why did I not receive any email?

- Verify SMTP configuration
- For Gmail, use an app password
- Check MailHog inbox at http://localhost:8025

### Where are uploaded files stored?

Temporary input files are written under `./uploads` and removed after processing.
Result archives are also written under `./uploads` and retained for 7 days by default, then cleaned automatically.

## Project Structure

```text
gwas-web-test/
├── public/
│   └── index.html
├── server.js
├── package.json
├── Dockerfile
├── docker-compose.yml
├── .env.example
└── README.md
```

## Production Notes

1. Use a real SMTP provider (Gmail/SendGrid/etc).
2. Add HTTPS through a reverse proxy (Nginx/Caddy).
3. Replace in-memory task storage with a database.
4. Add authentication and request rate limits.
5. Add log retention and monitoring.
6. Add periodic cleanup and backups for volumes.
7. Externalize task state to durable storage (current queue/task data is in-memory).

## License

MIT

## Support

Open an issue or pull request for bugs, suggestions, or improvements.
