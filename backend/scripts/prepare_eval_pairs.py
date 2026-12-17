#!/usr/bin/env python3
"""Prepare a provisional 50-pair retrieval evaluation from public corpus descriptions.

Generated workflows are a calibration aid. Human review is required before treating
recall/cutoff numbers as a production quality gate.
"""
import argparse
import json
import os
import random
from pathlib import Path
import httpx
from dotenv import dotenv_values

SCHEMA = {'type':'object','properties':{'items':{'type':'array','items':{'type':'object','properties':{
    'id':{'type':'integer'},'workflow':{'type':'string'}},'required':['id','workflow'],'additionalProperties':False}}},
    'required':['items'],'additionalProperties':False}

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--corpus',default='corpus.jsonl')
    ap.add_argument('--out',default='eval_pairs_provisional.jsonl')
    ap.add_argument('--count',type=int,default=50)
    args=ap.parse_args()
    rows=[json.loads(line) for line in Path(args.corpus).read_text().splitlines() if line.strip()]
    eligible=[r for r in rows if len(r.get('overview',''))>=130 and r.get('tagline')]
    random.seed(1701)
    selected=random.sample(eligible,args.count)
    credentials=dotenv_values(Path(__file__).resolve().parents[2]/'.env')
    key=credentials.get('GEMINI_API_KEY') or os.getenv('GEMINI_API_KEY')
    model=credentials.get('REVIEWER_MODEL') or 'gemini-2.5-flash'
    if not key: raise SystemExit('GEMINI_API_KEY required')
    workflows={}
    with httpx.Client(timeout=90) as client:
        for start in range(0,len(selected),10):
            chunk=selected[start:start+10]
            payload=[{'id':start+i,'overview':r['overview'][:500]} for i,r in enumerate(chunk)]
            response=client.post(f'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent',params={'key':key},json={
                'systemInstruction':{'parts':[{'text':'For each public software project overview, write one short outsider-style input → processing → output workflow query. Paraphrase the overview. Do not use project or brand names. Do not copy five consecutive words. Return exactly one item per ID.'}]},
                'contents':[{'parts':[{'text':json.dumps(payload)}]}],
                'generationConfig':{'temperature':0,'responseMimeType':'application/json','responseJsonSchema':SCHEMA}})
            response.raise_for_status()
            parsed=json.loads(response.json()['candidates'][0]['content']['parts'][0]['text'])
            for item in parsed['items']:
                workflows[item['id']]=item['workflow']
            print('prepared',len(workflows),'workflows')
    if set(workflows)!=set(range(len(selected))):
        raise RuntimeError('Workflow IDs do not match selected projects')
    with Path(args.out).open('w') as f:
        for i,r in enumerate(selected):
            f.write(json.dumps({'workflow':workflows[i],
                'positive_text':'\n'.join(x for x in (r.get('title'),r.get('tagline'),r.get('overview'),r.get('gap_highlights')) if x),
                'source_url':r['submission_url'],'title':r['title'],'label_source':'model_paraphrase_review_required'},ensure_ascii=False)+'\n')
    print('wrote',args.out)

if __name__=='__main__':main()
