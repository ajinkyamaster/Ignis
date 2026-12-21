#!/usr/bin/env python3
"""Phase 1/3 live JSON-contract and documentation-confidence smoke benchmark."""
import asyncio
import argparse
import json
import sys
from pathlib import Path
from dotenv import load_dotenv
load_dotenv(Path(__file__).resolve().parents[2] / '.env')
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.llm.roles.analyzer import analyze
from app.llm.roles.reviewer import review
from app.llm.roles.synthesizer import synthesize
from app.llm.roles.explainer import explain
from app.llm.router import ModelUnavailable
from app.pipeline.matrix_math import build_coverage_matrix

IDEAS = [
    'A service that turns lecture videos into transcripts, key concepts, flashcards, and spaced repetition reminders.',
    'A dashboard that tracks food waste in restaurants from inventory scans and suggests donation pickups.',
    'An app that reads household electricity meter images and predicts upcoming bills.',
    'A developer tool that maps API logs to user journeys and highlights failed transactions.',
    'A website that matches local volunteers to nearby accessibility improvement requests.',
    'A mobile app that scans medication labels and schedules reminders for older adults.',
    'A tool that converts meeting audio into decisions, owners, and due-date tasks.',
    'A platform that takes satellite images and flags potential flood damage for responders.',
    'A browser extension that reads online receipts and categorizes household spending.',
    'An open-source service that compares code changes with accessibility rules and suggests fixes.',
]

async def one(idea):
    profile = await analyze(idea, 'normal')
    candidate = {'candidate_id':'gh_1','title':'Sample candidate','source':'GitHub API',
                 'text':'This README documents a tool that accepts the same input and produces a related output, with clear processing stages and optional reports.',
                 'documentation_depth':130}
    review_result = await review(profile, [candidate])
    judgments = [j for j in review_result.judgments if j.candidate_id=='gh_1']
    matrix = build_coverage_matrix(profile.features, judgments, {'gh_1':{'title':'Sample candidate','similarity':.7}}, 'normal')
    verdict = await synthesize({'mode':'normal','profile':profile.model_dump(),'coverage_counts':matrix['counts'],
                                'uncovered_features':matrix['uncovered_features'], 'candidates':matrix['cards']})
    explanation = await explain({'repo_url':'https://github.com/example/sample','trimmed_readme':candidate['text'],
                                 'folder_tree':['src/','src/main.py','docs/','tests/']})
    return {'idea':idea,'features':len(profile.features),'judgments':len(judgments),
            'confidence':judgments[0].confidence if judgments else None,
            'verdict':verdict.verdict_direction,'folder_roles':len(explanation.folder_roles)}

async def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--out', default='backend/role_validation.jsonl')
    args=ap.parse_args()
    out=Path(args.out)
    completed={json.loads(line)['idea'] for line in out.read_text().splitlines()} if out.exists() else set()
    for idea in IDEAS:
        if idea in completed:
            continue
        for attempt in range(6):
            try:
                result=await one(idea)
                with out.open('a') as f:
                    f.write(json.dumps(result)+'\n')
                print(json.dumps(result),flush=True)
                break
            except ModelUnavailable as exc:
                if 'HTTP 429' not in str(exc) or attempt == 5:
                    raise
                print('rate limit; waiting before retry',flush=True)
                await asyncio.sleep(65)
        await asyncio.sleep(12)

if __name__=='__main__':
    asyncio.run(main())
