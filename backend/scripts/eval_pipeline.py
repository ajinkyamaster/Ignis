#!/usr/bin/env python3
"""Phase 1: benchmark 50 held-out workflow/project pairs and calibrate a loose gate.

Input JSONL rows: {"workflow": "input → processing → output", "positive_text": "..."}.
Real human-labeled pairs are required; this script never derives labels from titles.
"""
import argparse
import json
import math
from pathlib import Path

MODELS = ('BAAI/bge-small-en-v1.5', 'Snowflake/snowflake-arctic-embed-s')

def percentile(values, fraction):
    ordered = sorted(values)
    if not ordered:
        raise ValueError('No true-positive scores')
    return ordered[max(0, math.ceil(len(ordered) * fraction) - 1)]

def evaluate(rows, model_name):
    from sentence_transformers import SentenceTransformer
    # Arctic's published ONNX export is incompatible with the current Optimum loader;
    # use its CPU PyTorch weights for the offline quality comparison.
    backend = 'onnx' if model_name == 'BAAI/bge-small-en-v1.5' else 'torch'
    model = SentenceTransformer(model_name, backend=backend)
    vectors = model.encode([r['positive_text'] for r in rows], normalize_embeddings=True)
    queries = model.encode([r['workflow'] for r in rows], normalize_embeddings=True)
    scores = queries @ vectors.T
    ranks = [int((-row).argsort().tolist().index(i)) + 1 for i, row in enumerate(scores)]
    positives = [float(scores[i, i]) for i in range(len(rows))]
    return {'model': model_name, 'pairs': len(rows), 'recall_at_5': sum(r <= 5 for r in ranks)/len(rows),
            'recall_at_12': sum(r <= 12 for r in ranks)/len(rows),
            'positive_score_p05': percentile(positives, .05), 'median_positive_score': percentile(positives, .5)}

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('pairs', help='human-labeled workflow/positive_text JSONL')
    parser.add_argument('--model', action='append', choices=MODELS)
    args = parser.parse_args()
    rows = [json.loads(s) for s in Path(args.pairs).read_text().splitlines() if s.strip()]
    if len(rows) < 50:
        raise SystemExit('At least 50 labeled pairs are required for threshold calibration')
    for name in args.model or MODELS:
        print(json.dumps(evaluate(rows, name), indent=2))

if __name__ == '__main__':
    main()
