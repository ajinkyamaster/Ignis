"""Export human-verified retrieval pairs from the review spreadsheet."""
import argparse
import csv
import json
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('review_csv', type=Path)
    parser.add_argument('out_jsonl', type=Path)
    parser.add_argument('--minimum', type=int, default=50)
    args = parser.parse_args()
    with args.review_csv.open(newline='', encoding='utf-8') as handle:
        rows = list(csv.DictReader(handle))
    pending = [i + 2 for i, row in enumerate(rows) if row['human_valid'].strip().lower() not in {'yes', 'no'}]
    if pending:
        parser.error(f"Set human_valid to yes or no on CSV lines: {', '.join(map(str, pending[:20]))}")
    accepted = [row for row in rows if row['human_valid'].strip().lower() == 'yes']
    if len(accepted) < args.minimum:
        parser.error(f'Only {len(accepted)} verified pairs; at least {args.minimum} are required')
    with args.out_jsonl.open('w', encoding='utf-8') as handle:
        for row in accepted:
            handle.write(json.dumps({key: row[key] for key in ('workflow', 'positive_text', 'source_url', 'title')},
                                    ensure_ascii=False) + '\n')
    print(f'exported {len(accepted)} verified pairs to {args.out_jsonl}')


if __name__ == '__main__':
    main()
