#!/usr/bin/env python3
"""Compare Reviewer confidence for the same real READMEs at full vs thin depth."""
import asyncio
import sys
from pathlib import Path
from dotenv import load_dotenv
load_dotenv(Path(__file__).resolve().parents[2]/'.env')
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app.db.session import database
from app.llm.contracts import AnalyzerOutput, NumberedFeature
from app.llm.roles.reviewer import review

async def main():
    async with database() as conn:
        async with conn.cursor() as cur:
            await cur.execute('SELECT repo_url, trimmed_readme FROM repo_cache WHERE readme_present AND length(trimmed_readme)>=800 ORDER BY length(trimmed_readme) DESC LIMIT 10')
            rows=await cur.fetchall()
    if len(rows)<10:
        raise SystemExit(f'Need 10 detailed cached READMEs, have {len(rows)}')
    profile=AnalyzerOutput(problem='People need software that helps them study and organize information',target_users='students and educators',
        core_workflow='source material → process and organize content → useful study output',
        features=[NumberedFeature(id=1,name='Input ingestion',description='Accept source materials'),
                  NumberedFeature(id=2,name='Content processing',description='Extract and organize information'),
                  NumberedFeature(id=3,name='Output',description='Produce an actionable study artifact')],
        synonyms=['study','learning'],github_queries=['lecture study tool','flashcards learning','education content','student notes'])
    candidates=[]
    for i,row in enumerate(rows,1):
        text=row['trimmed_readme']
        candidates.append({'candidate_id':f'full_{i}','title':row['repo_url'].split('/')[-1], 'source':'GitHub API','text':text,'documentation_depth':len(text)})
        candidates.append({'candidate_id':f'thin_{i}','title':row['repo_url'].split('/')[-1], 'source':'GitHub API','text':text[:100],'documentation_depth':100})
    output=await review(profile,candidates)
    found={j.candidate_id:j for j in output.judgments}
    full=[found[f'full_{i}'].confidence for i in range(1,11) if f'full_{i}' in found]
    thin=[found[f'thin_{i}'].confidence for i in range(1,11) if f'thin_{i}' in found]
    print('full_confidence',full)
    print('thin_confidence',thin)
    print('thin_low_rate',sum(x=='Low' for x in thin),'/',len(thin))

if __name__=='__main__':asyncio.run(main())
