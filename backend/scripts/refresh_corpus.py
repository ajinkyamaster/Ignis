"""Run the offline, every-two-month corpus refresh outside the API process."""
import argparse
import fcntl
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
BUILDER = BACKEND / 'scripts' / 'build_corpus.py'
MAIN_SOURCE = 'xenosaac/alphahack-devpost'


def report_source_freshness() -> None:
    """Make a successful refresh distinguishable from genuinely new winner data."""
    try:
        from huggingface_hub import HfApi
        info = HfApi().dataset_info(MAIN_SOURCE)
        age_days = (datetime.now(timezone.utc) - info.last_modified).days
        print(f'Primary dataset {MAIN_SOURCE}: last updated {info.last_modified.date()} '
              f'({age_days} days ago), revision {info.sha}', flush=True)
        if age_days > 75:
            print('WARNING: the primary public dataset is older than the two-month refresh interval; '
                  'the run cannot add newer winners unless permitted manual imports are supplied.', flush=True)
    except Exception as exc:
        print(f'WARNING: could not verify upstream dataset age: {type(exc).__name__}', flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--max-rows', type=int, default=40000)
    parser.add_argument('--budget-mb', type=int, default=350)
    parser.add_argument('--manual-dir', type=Path, default=BACKEND / 'manual_imports')
    parser.add_argument('--skip-download', action='store_true')
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    if args.max_rows < 35000 or args.budget_mb < 1:
        parser.error('max-rows must be at least 35000 and budget-mb must be positive')

    full = BACKEND / 'corpus_full.jsonl'
    selected = BACKEND / 'corpus.jsonl'
    steps = []
    if not args.skip_download:
        steps.append(['download'])
    steps.extend([['build', '--out', str(full)],
                  ['select-budget', '--input', str(full), '--out', str(selected),
                   '--max-rows', str(args.max_rows)]])
    manual = sorted(args.manual_dir.glob('*.jsonl')) + sorted(args.manual_dir.glob('*.csv'))
    steps.extend([['import-manual', '--input', str(path), '--out', str(selected)] for path in manual])
    steps.extend([['load', '--corpus', str(selected)], ['embed', '--batch', '512'],
                  ['prune', '--budget-mb', str(args.budget_mb)],
                  ['stats', '--budget-mb', str(args.budget_mb)]])

    if args.dry_run:
        for step in steps:
            print(' '.join([sys.executable, str(BUILDER), *step]))
        return

    lock_path = BACKEND / '.refresh.lock'
    with lock_path.open('w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            parser.error('another corpus refresh is already running')
        report_source_freshness()
        for step in steps:
            print('Running', step[0], flush=True)
            subprocess.run([sys.executable, str(BUILDER), *step], cwd=BACKEND, check=True)


if __name__ == '__main__':
    main()
