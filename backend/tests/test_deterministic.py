import sys
import json
import tempfile
import unittest
from argparse import Namespace
from pathlib import Path
from unittest.mock import AsyncMock, patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.llm.contracts import NumberedFeature, CandidateJudgment
from app.pipeline.matrix_math import build_coverage_matrix, compound_feature_supported, evidence_supports_feature, scope_reason, minimum_strong_coverage
from app.pipeline.text_cleaner import strip_readme
from app.pipeline.repo_url import norm_repo
from app.pipeline.github_search import base_queries, named_framework_query
from app.pipeline.corpus_search import lexical_query, distinct_projects
import app.pipeline.github_search as github_search
from scripts.build_corpus import make_fields, cmd_select_budget, trunc, add_record, finalize
from app.llm.contracts import AnalyzerOutput
from app.llm.router import strict_schema, compact_reviewer_payload
import app.pipeline.orchestrator as orchestrator
from app.llm.router import ModelUnavailable
import app.llm.roles.explainer as explainer_role
import app.llm.roles.analyzer as analyzer_role
import app.llm.roles.synthesizer as synthesizer_role
from app.llm.contracts import ExplainerOutput
from app.llm.contracts import SynthesizerOutput, AddonCluster
from app.pipeline.readme_prep import fetch_tree

class DeterministicTests(unittest.TestCase):
    def test_adjacent_features_do_not_prove_transcript_search_or_concept_extraction(self):
        study = ('StudyAI converts recorded lectures into interactive, searchable study materials. '
                 'It transcribes and summarizes lectures, and creates flashcards.')
        notes = ('The video and timestamped transcript appear beside a curated summary. '
                 'Clicking a timestamp seeks the video.')
        recall = ('Select text and get instant flashcards with FSRS scheduling.')
        lectura = ('Upload lecture recordings and get accurate transcripts. '
                   'Interactive Flashcards: Extract key concepts as Q&A pairs.')
        searchable = ('Search within timestamped lecture transcripts and find matching passages.')
        self.assertFalse(evidence_supports_feature('Transcript Search', study))
        self.assertFalse(evidence_supports_feature('Searchable Transcripts', notes))
        self.assertFalse(evidence_supports_feature('Concept Extraction', recall))
        self.assertFalse(evidence_supports_feature('Concept Extraction', study))
        self.assertTrue(evidence_supports_feature('Concept Extraction', lectura))
        self.assertFalse(evidence_supports_feature(
            'Transcript Creation', 'Search existing YouTube captions. No whisper or audio processing.',
            'Convert video audio into a full-text transcript.'))
        self.assertFalse(evidence_supports_feature(
            'Video Transcription', 'Extract existing YouTube transcripts and index subtitles with yt-dlp.',
            'Convert lecture videos into text transcripts.'))
        self.assertTrue(evidence_supports_feature(
            'Transcript Creation', 'Whisper ASR transcribes lecture audio into text.',
            'Convert video audio into a full-text transcript.'))
        self.assertTrue(evidence_supports_feature('Searchable Transcripts', searchable))
        self.assertFalse(evidence_supports_feature(
            'Searchable Transcript', 'Transcripts become RAG chunks in a FAISS index for semantic search.',
            'Index the transcript to allow keyword search.'))
        self.assertTrue(evidence_supports_feature(
            'Searchable Transcript', 'Search YouTube video transcripts for keywords in the terminal.',
            'Index the transcript to allow keyword search.'))
        self.assertFalse(evidence_supports_feature(
            'Transcript Search',
            'Transform PDFs, videos, handwritten notes, and transcripts into comprehensive, '
            'searchable markdown notes with explanations. You need .srt transcripts to process videos.'))
        self.assertFalse(evidence_supports_feature(
            'Flashcard Generation', 'Create flashcards by writing Question::Answer in an Obsidian note.',
            'Automatically create study flashcards from lecture content.'))
        self.assertFalse(evidence_supports_feature(
            'Flashcard Generation', 'The video overview includes knowledge cards and notes.',
            'Automatically create study flashcards from lecture content.'))
        self.assertTrue(evidence_supports_feature(
            'Flashcard Generation', 'Automatically generates flashcards from audio lectures using NLP.',
            'Automatically create study flashcards from lecture content.'))
        self.assertFalse(evidence_supports_feature(
            'Spaced Repetition Scheduling', 'FSRS schedules reviews of flashcards.',
            'Set up reminders to review flashcards using spaced repetition.'))
        self.assertTrue(evidence_supports_feature(
            'Spaced Repetition Scheduling', 'FSRS sends reminders when flashcards are due.',
            'Set up reminders to review flashcards using spaced repetition.'))
        self.assertFalse(evidence_supports_feature(
            'Accessible Journey Generation', 'R5 plans door-to-door transit trips using OSM and GTFS.',
            'Compute wheelchair-accessible journeys from combined data.'))
        self.assertTrue(evidence_supports_feature(
            'Accessible Journey Generation', 'Find wheelchair-accessible routes with step-free transit transfers.',
            'Compute wheelchair-accessible journeys from combined data.'))
        self.assertFalse(evidence_supports_feature(
            'Safe Food Matching', 'Connect food donors with local pickup volunteers.',
            'Identify safe excess food and match volunteers for pickup.'))
        self.assertFalse(evidence_supports_feature(
            'Safe Donation Matching', 'Extra food and fresh produce are matched with volunteer drivers.',
            'Pair predicted safe excess food with volunteers, ensuring food safety compliance.'))
        self.assertFalse(evidence_supports_feature(
            'Safe Donation Matching', 'Donors list food with photos, freshness, and pickup details.',
            'Pair predicted safe excess food with volunteers, ensuring food safety compliance.'))
        self.assertTrue(evidence_supports_feature(
            'Safe Food Matching', 'Check expiry dates and match safe food with local pickup volunteers.',
            'Identify safe excess food and match volunteers for pickup.'))
        self.assertFalse(evidence_supports_feature(
            'Inventory Scanning', 'A camera detects food waste and tracks discarded items.',
            'Capture inventory data via image scans to create a stock record.'))
        self.assertTrue(evidence_supports_feature(
            'Inventory Scanning', 'Scan barcodes to update restaurant stock inventory.',
            'Capture inventory data via image scans to create a stock record.'))
        self.assertFalse(evidence_supports_feature(
            'Surplus Prediction', 'Predict future food consumption to decide how much to order.',
            'Analyze waste data to forecast surplus food quantities.'))
        self.assertTrue(evidence_supports_feature(
            'Surplus Prediction', 'Forecast surplus food from inventory and waste trends.',
            'Analyze waste data to forecast surplus food quantities.'))
        self.assertFalse(evidence_supports_feature(
            'Safe Food Matching', 'Current project overview: Match food donors and volunteers. '
            'Stated challenges and future plans (not implemented features): Add expiring food checks.',
            'Identify safe excess food and match volunteers for pickup.'))
        self.assertIn('supplied evidence', scope_reason('The project lacks flashcards.'))
        self.assertIn('supplied evidence', scope_reason('The project does not offer reminders.'))

    def test_compound_feature_requires_evidence_for_each_part(self):
        self.assertFalse(compound_feature_supported('Export & LMS Integration',
                                                    'Exports flashcards to Anki decks.'))
        self.assertTrue(compound_feature_supported('Export & LMS Integration',
                                                   'Exports flashcards and syncs with Moodle.'))
        self.assertFalse(compound_feature_supported('Search & Highlight Interface',
                                                    'Users can search transcripts.'))
        self.assertTrue(compound_feature_supported('Search & Highlight Interface',
                                                   'Search transcripts and highlight matching words.'))

    def test_coverage_and_ceilings(self):
        features = [NumberedFeature(id=i, name=f'F{i}', description='description') for i in range(1,4)]
        judges = [CandidateJudgment(candidate_id='cor_1',label='Strong',confidence='High',one_line_reason='same flow',covered_feature_ids=[1,2,99],addons=['quiz']), CandidateJudgment(candidate_id='gh_1',label='Related',confidence='Medium',one_line_reason='adjacent',covered_feature_ids=[2],addons=[]), CandidateJudgment(candidate_id='gh_2',label='No match',confidence='Low',one_line_reason='unrelated',covered_feature_ids=[3],addons=[])]
        candidates = {j.candidate_id: {'similarity': .8, 'title': j.candidate_id} for j in judges}
        matrix = build_coverage_matrix(features, judges, candidates, 'hackathon')
        self.assertEqual(matrix['counts'], {1:1,2:2,3:0})
        self.assertEqual(matrix['uncovered_features'], ['F3'])
        self.assertEqual(matrix['cards'][0]['lacking'], ['F3'])
        self.assertEqual(len(matrix['cards']), 2)
        normal = build_coverage_matrix(features, judges, candidates, 'normal')
        self.assertEqual([c['id'] for c in normal['cards']], ['gh_1'])
        self.assertFalse(minimum_strong_coverage(2, 5))
        self.assertTrue(minimum_strong_coverage(3, 5))

    def test_related_cards_require_one_verified_user_feature(self):
        features = [NumberedFeature(id=1, name='Safety Check', description='Verify safe food')]
        judgments = [CandidateJudgment(candidate_id='gh_1', label='Related', confidence='High',
                                       one_line_reason='food project', covered_feature_ids=[], addons=[])]
        self.assertEqual(build_coverage_matrix(features, judgments, {'gh_1': {'title': 'Food'}}, 'normal')['cards'], [])

    def test_card_limit_prefers_verified_feature_coverage(self):
        features = [NumberedFeature(id=i, name=f'F{i}', description='stated') for i in range(1, 4)]
        judgments = [CandidateJudgment(candidate_id=f'gh_{i}', label='Related', confidence='High',
                                       one_line_reason='related', covered_feature_ids=[1] if i < 6 else [2, 3],
                                       addons=[]) for i in range(1, 7)]
        candidates = {j.candidate_id: {'title': j.candidate_id, 'similarity': .9 if i < 6 else .5}
                      for i, j in enumerate(judgments, 1)}
        cards = build_coverage_matrix(features, judgments, candidates, 'normal')['cards']
        self.assertEqual(len(cards), 5)
        self.assertIn('gh_6', {card['id'] for card in cards})

    def test_readme_noise(self):
        text = '# App\n[![badge](image)](target)\nDoes useful things.\n## 🚀 Quick start\n### Backend Setup\nSet a secret key.\n### Frontend Setup\nnpm install foo\n## Architecture\nInput becomes output.\n## Roadmap\nPlanned live transcription.\n## Current Features\nVideo summaries.'
        clean = strip_readme(text)
        self.assertIn('Input becomes output', clean)
        self.assertNotIn('badge', clean)
        self.assertNotIn('npm install', clean)
        self.assertNotIn('secret key', clean)
        self.assertNotIn('Planned live transcription', clean)
        self.assertIn('Video summaries', clean)

    def test_repo_normalization(self):
        self.assertEqual(norm_repo('https://github.com/Owner/Repo.git/tree/main'), 'https://github.com/owner/repo')
        self.assertIsNone(norm_repo('https://example.com/Owner/Repo'))

    def test_devfolio_sections(self):
        overview, gaps = make_fields('Project', '', 'The problem it solves People need a way to understand long recordings with a clear summary. Challenges I ran into Parsing different audio formats was difficult.')
        self.assertIn('People need', overview)
        self.assertIn('Challenges:', gaps)
        self.assertLessEqual(len(trunc('x' * 700, 600)), 600)
        _, long_gaps = make_fields('Project', '', 'Challenges I ran into ' + 'hard work ' * 100 + " What's next for Project " + 'more work ' * 100)
        self.assertLessEqual(len(long_gaps), 600)

    def test_search_queries_are_bounded(self):
        self.assertEqual(base_queries(['Lecture notes stars:>30 fork:false', 'lecture notes',
                                       '  study   cards pushed:>2024-01-01 ', '']),
                         ['Lecture notes', 'study cards'])
        self.assertEqual(base_queries(['restaurant inventory waste tracking open source']),
                         ['restaurant inventory waste'])
        self.assertEqual(base_queries(['food donation AND pickup scheduling API'], max_terms=2),
                         ['food donation'])
        self.assertEqual(base_queries(['speech-to-text AND lecture video AND open-source']),
                         ['speech-to-text lecture video'])
        self.assertEqual(base_queries(['self‑rag implementation python', 'adaptive retrieval LLM']),
                         ['self-rag implementation python', 'adaptive retrieval LLM'])
        self.assertEqual(base_queries(['flashcard generation from transcript']),
                         ['flashcard generation transcript'])
        self.assertEqual(named_framework_query('Self‑RAG (Inference-Time Adaptive Retrieval): an idea'), 'Self-RAG')
        self.assertEqual(base_queries([named_framework_query('Self‑RAG (Inference-Time Adaptive Retrieval): an idea'),
                                       'adaptive retrieval LLM'])[0], 'Self-RAG')
        self.assertIsNone(named_framework_query('An app that transcribes lectures'))
        profile = AnalyzerOutput(problem='Students review lecture videos', target_users='Students',
            core_workflow='video → transcript → flashcards', features=[NumberedFeature(id=1,name='Cards',description='Study cards')],
            synonyms=['lecture video', 'study flashcards'], github_queries=['lecture flashcards','video notes','study aid','class review'])
        self.assertIn(' OR ', lexical_query(profile))
        self.assertNotIn('students AND', lexical_query(profile))

    def test_reviewer_fallback_retains_late_feature_evidence(self):
        source = ('Overview of the project. ' * 48
                  + 'The service maps changed modules to affected tests and prioritizes regression checks. '
                  + 'Stated challenges and future plans: a future release may add security scans.')
        payload = {'profile': {'problem': 'Slow regression suites', 'target_users': 'Developers',
                               'core_workflow': 'code change → test mapping → prioritized tests',
                               'features': [{'id': 1, 'name': 'Regression test prioritization',
                                             'description': 'Prioritize regression checks for changed modules'}]},
                   'candidates': [{'candidate_id': 'cor_1', 'title': 'Test tool', 'evidence_basis': 'Submission overview',
                                   'documentation_depth': len(source), 'text': source}]}
        compact = compact_reviewer_payload(payload)['candidates'][0]['text']
        self.assertLessEqual(len(compact), 950)
        self.assertIn('prioritizes regression checks', compact)
        self.assertNotIn('future release', compact)

    def test_budget_selection_keeps_linked_projects_first(self):
        with tempfile.TemporaryDirectory() as root:
            source=Path(root)/'full.jsonl'; target=Path(root)/'selected.jsonl'
            rows=[{'submission_url':str(i),'hackathon_date':date,'repo_url':repo} for i,date,repo in [
                (1,'2020-01-01',None),(2,'2026-01-01',None),(3,'2020-01-01','https://github.com/a/b')]]
            source.write_text(''.join(json.dumps(r)+'\n' for r in rows))
            cmd_select_budget(Namespace(input=str(source),out=str(target),max_rows=2,budget_mb=350,kb_per_row=11.1,safety=.9))
            selected=[json.loads(line)['submission_url'] for line in target.read_text().splitlines()]
            self.assertEqual(selected,['2','3'])

    def test_global_awards_are_not_attached_to_every_submitted_event(self):
        from datetime import date
        store = {}
        common = dict(url='https://devpost.com/software/example', source='alphahack',
                      title='Example', tagline='A project', description='A project description.',
                      tech=[], repo=None, themes=[], prizes=[('Winner', None)] * 6,
                      project_level_awards=True)
        for key, name in [('first', 'First hackathon'), ('second', 'Second hackathon')]:
            add_record(store, **common, event_key=key, event_name=name,
                       event_date=date(2025, 1, 1))
        result = finalize(store, 0, {'dropped_too_old': 0})[0]
        self.assertEqual(result['prizes'], [{'prize': 'Winner', 'amount': None,
                                             'event': None, 'event_date': None}])
        self.assertEqual(len(result['prizes']), 1)
        profile = AnalyzerOutput(problem='Adaptive retrieval', target_users='Researchers',
            core_workflow='question → selective retrieval → evidenced answer',
            features=[NumberedFeature(id=1,name='Retrieval',description='Select retrieval')],
            synonyms=['Self-RAG','Inference-Time Adaptive Retrieval'],
            github_queries=['adaptive retrieval', 'selective RAG', 'grounded answer', 'retrieval critique'])
        self.assertEqual(lexical_query(profile), 'rag OR adaptive OR retrieval OR selective OR evidenced')

    def test_near_identical_corpus_submissions_have_one_card(self):
        overview = 'A multimodal retrieval project that reads documents and videos and returns grounded text and images.'
        rows = [
            {'title': 'MULTI-MODAL RAG: Building Personalized Knowledge Models',
             'overview': overview, 'submission_url': 'https://devpost.com/software/one'},
            {'title': 'MULTI-MODAL RAG: Building Personalized Knowledge Models',
             'overview': 'Grounded text and images from a multimodal retrieval project that reads videos and documents.',
             'submission_url': 'https://devpost.com/software/two'},
            {'title': 'Another project', 'overview': overview,
             'submission_url': 'https://devpost.com/software/three'},
        ]
        self.assertEqual([r['submission_url'] for r in distinct_projects(rows)],
                         ['https://devpost.com/software/one', 'https://devpost.com/software/three'])

    def test_provider_schema_closes_nested_objects(self):
        schema=strict_schema(AnalyzerOutput)
        self.assertFalse(schema['additionalProperties'])
        self.assertFalse(schema['$defs']['NumberedFeature']['additionalProperties'])
        self.assertEqual(set(schema['required']),set(schema['properties']))

class PipelineBoundaryTests(unittest.IsolatedAsyncioTestCase):
    async def test_analyzer_separates_search_and_rejects_unrequested_concepts(self):
        idea = 'Convert lecture videos into searchable transcripts and flashcards.'
        base = dict(problem='Study lectures', target_users='Students',
                    core_workflow='lecture video → transcript → flashcards', synonyms=['lecture'],
                    github_queries=['lecture transcript', 'transcript search', 'flashcard generator', 'study videos'])
        combined = AnalyzerOutput(**base, features=[
            NumberedFeature(id=1, name='Transcribe videos', description='Create searchable transcripts'),
            NumberedFeature(id=2, name='Flashcards', description='Extract key concepts into flashcards')])
        async def check_combined(role, system, payload, schema, validate):
            validate(combined)
            return combined
        with patch.object(analyzer_role, 'structured', side_effect=check_combined):
            with self.assertRaisesRegex(ValueError, 'separate transcript-search'):
                await analyzer_role.analyze(idea, 'normal')
        separated = AnalyzerOutput(**base, features=[
            NumberedFeature(id=1, name='Transcribe videos', description='Create transcripts'),
            NumberedFeature(id=2, name='Search transcripts', description='Search transcribed text'),
            NumberedFeature(id=3, name='Flashcards', description='Create flashcards')])
        async def check_separated(role, system, payload, schema, validate):
            validate(separated)
            return separated
        with patch.object(analyzer_role, 'structured', side_effect=check_separated):
            self.assertEqual((await analyzer_role.analyze(idea, 'normal')).features[1].name, 'Search transcripts')
        navigation = AnalyzerOutput(**base, features=[
            NumberedFeature(id=1, name='Transcribe videos', description='Create transcripts'),
            NumberedFeature(id=2, name='Search transcripts', description='Jump to timestamps in the video'),
            NumberedFeature(id=3, name='Flashcards', description='Create flashcards')])
        async def check_navigation(role, system, payload, schema, validate):
            validate(navigation)
            return navigation
        with patch.object(analyzer_role, 'structured', side_effect=check_navigation):
            with self.assertRaisesRegex(ValueError, 'video navigation'):
                await analyzer_role.analyze(idea, 'normal')

    async def test_analyzer_preserves_explicit_safety_constraint(self):
        profile = AnalyzerOutput(problem='Food waste', target_users='Restaurants',
            core_workflow='inventory → surplus forecast → donation pickup',
            features=[NumberedFeature(id=1, name='Donation matching',
                                      description='Match excess food with pickup volunteers')],
            synonyms=['food donation'], github_queries=['food donation', 'surplus pickup',
                                                         'restaurant inventory', 'volunteer matching'])
        async def check(role, system, payload, schema, validate):
            validate(profile)
            return profile
        with patch.object(analyzer_role, 'structured', side_effect=check):
            with self.assertRaisesRegex(ValueError, 'safety constraint'):
                await analyzer_role.analyze('Match safe excess food with pickup volunteers', 'hackathon')

    async def test_synthesizer_rejects_shared_features_as_addons(self):
        payload = {'candidates': [{'id': 'gh_1', 'title': 'Project', 'addons': ['Synced HTML viewer']}]}
        invalid = SynthesizerOutput(addon_clusters=[AddonCluster(
            theme='Summary', features=['Generate summaries'], seen_in_projects=['gh_1'])],
            verdict_direction='Differentiate', crowdedness_summary='Reviewed projects overlap.',
            differentiation_strategy=['Test another approach'])
        async def check(role, system, supplied, schema, validate):
            validate(invalid)
            return invalid
        with patch.object(synthesizer_role, 'structured', side_effect=check):
            with self.assertRaisesRegex(ValueError, 'addon was absent'):
                await synthesizer_role.synthesize(payload)

    async def test_one_reviewed_project_cannot_be_called_crowded(self):
        payload = {'candidates': [{'id': 'gh_1', 'title': 'Lecture Notes', 'addons': [],
                                   'shared': ['Transcription'],
                                   'not_mentioned_in_evidence': ['Flashcards']}]}
        output = SynthesizerOutput(addon_clusters=[], verdict_direction='Differentiate',
                                   crowdedness_summary='Several tools make the market crowded.',
                                   differentiation_strategy=['Explore flashcards'])
        async def fake_structured(role, system, supplied, schema, validate):
            validate(output)
            return output
        with patch.object(synthesizer_role, 'structured', side_effect=fake_structured):
            result = await synthesizer_role.synthesize(payload)
        self.assertIn('one reviewed project', result.crowdedness_summary.lower())
        self.assertIn('insufficient to judge', result.crowdedness_summary)
        self.assertIn('Flashcards', result.crowdedness_summary)
        self.assertNotIn('crowded.', result.crowdedness_summary)

    async def test_synthesizer_scopes_absence_to_reviewed_evidence(self):
        payload = {'candidates': [{'id': 'gh_1', 'title': 'Router', 'addons': []},
                                  {'id': 'gh_2', 'title': 'Transit App', 'addons': []}]}
        output = SynthesizerOutput(addon_clusters=[], verdict_direction='Differentiate',
                                   crowdedness_summary='Sidewalk data integration is absent.',
                                   differentiation_strategy=['Explore sidewalks'])
        async def fake_structured(role, system, supplied, schema, validate):
            validate(output)
            return output
        with patch.object(synthesizer_role, 'structured', side_effect=fake_structured):
            result = await synthesizer_role.synthesize(payload)
        self.assertIn('not established in the reviewed evidence', result.crowdedness_summary)
        self.assertNotIn('is absent', result.crowdedness_summary)

    async def test_full_tree_fetch_keeps_nested_paths_and_expands_truncation(self):
        import httpx
        class FakeClient:
            async def get(self, url, params=None):
                if params:
                    body = {'truncated': True, 'tree': [{'path': 'src', 'type': 'tree'},
                        {'path': 'src/deep/module.py', 'type': 'blob'}]}
                elif url.endswith('/HEAD'):
                    body = {'truncated': False, 'tree': [{'path': 'src', 'type': 'tree', 'sha': 'abc'},
                        {'path': 'README.md', 'type': 'blob'}]}
                else:
                    body = {'truncated': False, 'tree': [{'path': 'deep', 'type': 'tree', 'sha': 'def'},
                        {'path': 'main.py', 'type': 'blob'}]} if url.endswith('/abc') else {
                        'truncated': False, 'tree': [{'path': 'module.py', 'type': 'blob'}]}
                return httpx.Response(200, request=httpx.Request('GET', url), json=body)
        paths, complete = await fetch_tree(FakeClient(), 'example', 'project')
        self.assertTrue(complete)
        self.assertEqual(paths, ['README.md', 'src', 'src/deep', 'src/deep/module.py', 'src/main.py'])

    async def test_reviewer_quota_keeps_screened_projects_visible(self):
        profile = AnalyzerOutput(problem='Compare retrieval frameworks', target_users='Researchers',
            core_workflow='question → selective retrieval → cited answer',
            features=[NumberedFeature(id=1,name='Selective Retrieval',description='Choose when to retrieve')],
            synonyms=['selective retrieval'], github_queries=['selective retrieval','adaptive RAG','cited answer','grounding critique'])
        repos = [{'name':f'repo{i}', 'html_url':f'https://github.com/example/repo{i}',
                  'description':'A selective retrieval framework', 'license':{}} for i in (1,2)]
        stats = {'raw':2,'star_tier':30,'partial':False}
        prepared = {'trimmed_readme':'A selective retrieval framework with README evidence.',
                    'readme_present':True,'license_spdx':'MIT'}
        with patch.object(orchestrator.asyncio, 'to_thread', AsyncMock(return_value=[[0.0] * 384])), \
             patch.object(orchestrator.github_search, 'search', AsyncMock(return_value=(repos,stats))), \
             patch.object(orchestrator.readme_prep, 'prepare', AsyncMock(return_value=prepared)), \
             patch.object(orchestrator, 'review', AsyncMock(side_effect=ModelUnavailable('quota'))), \
             patch.object(orchestrator.logger, 'exception'), \
             patch.object(orchestrator, 'synthesize', AsyncMock()) as synthesize:
            events = [(name,payload) async for name,payload in orchestrator.run(profile,'A selective RAG framework','normal')]
        names = [name for name,_ in events]
        self.assertEqual(names[-1], 'review_unavailable')
        self.assertEqual(next(payload for name,payload in events if name=='candidates_screened')['screened'][0]['title'],'repo1')
        self.assertEqual(events[-1][1]['screened_candidates'],2)
        synthesize.assert_not_awaited()

    async def test_explainer_rejects_tree_only_file_and_invented_translation(self):
        payload = {'repo_url':'https://github.com/example/captions',
                   'trimmed_readme':'Captions in many languages from audio.',
                   'folder_tree':['caption.py', 'docs/guide.md']}
        async def fake_structured(role, system, supplied, schema, validate):
            result = ExplainerOutput(scope_disclaimer='README only',
                workflow_explanation='Run caption.py to translate speech.',
                core_concepts=['Captions'], folder_roles=[])
            validate(result)
            return result
        with patch.object(explainer_role, 'structured', side_effect=fake_structured):
            with self.assertRaisesRegex(ValueError, 'filename absent'):
                await explainer_role.explain(payload)
        payload['trimmed_readme'] += ' Run caption.py.'
        with patch.object(explainer_role, 'structured', side_effect=fake_structured):
            with self.assertRaisesRegex(ValueError, 'translation'):
                await explainer_role.explain(payload)

    async def test_explainer_bounds_model_context_without_losing_source_tree(self):
        tree = [f'src/group_{i // 50}/module_{i}.py' for i in range(926)]
        tree += ['README.md', 'src', 'docs']
        payload = {'repo_url': 'https://github.com/example/large',
                   'trimmed_readme': 'A documented workflow. ' * 700,
                   'folder_tree': tree}
        async def inspect(role, system, supplied, schema, validate):
            self.assertEqual(role, 'explainer')
            self.assertLessEqual(len(supplied['trimmed_readme']), 6500)
            self.assertLessEqual(len(supplied['folder_tree']), 75)
            self.assertEqual(supplied['total_tree_paths'], len(tree))
            self.assertTrue(supplied['tree_sampled'])
            self.assertIn('README.md', supplied['folder_tree'])
            return ExplainerOutput(scope_disclaimer='Source only', workflow_explanation='A documented workflow.',
                                   core_concepts=['Workflow'], folder_roles=['src contains source files'])
        with patch.object(explainer_role, 'structured', side_effect=inspect):
            result = await explainer_role.explain(payload)
        self.assertEqual(len(payload['folder_tree']), 929)
        self.assertTrue(result.folder_roles[0].startswith('[Inferred from folder tree]'))

    async def test_github_search_uses_profile_terms_and_all_star_tiers(self):
        calls = []
        class FakeClient:
            def __init__(self, **kwargs): pass
            async def __aenter__(self): return self
            async def __aexit__(self, *args): return None
            async def get(self, url, params):
                calls.append(params['q'])
                n = len(calls)
                httpx = __import__('httpx')
                return httpx.Response(200, request=httpx.Request('GET', url), json={'items': [{
                    'name': f'repo{n}', 'html_url': f'https://github.com/test/repo{n}',
                    'description': 'lecture study cards', 'topics': [], 'fork': False, 'archived': False,
                    'stargazers_count': 1001}]})
        github_search._response_cache.clear()
        github_search._cooldown_until = 0
        terms = ['lecture flashcards', 'video notes', 'study aid', 'class review']
        with patch.object(github_search.httpx, 'AsyncClient', FakeClient), \
             patch.object(github_search, 'encode', return_value=[[1.0]] * 15), \
             patch.object(github_search, 'cosine', return_value=.8):
            repos, stats = await github_search.search(terms, [1.0], {'https://github.com/test/repo1'})
        self.assertEqual(stats['query_terms'], terms)
        self.assertEqual(stats['tiers_tried'], [1000, 300, 100, 30])
        self.assertEqual(stats['api_calls'], 16)
        self.assertEqual(stats['raw'], 15)
        self.assertEqual(len(repos), 8)
        self.assertTrue(all('fork:false archived:false' in query for query in calls))
        self.assertEqual([int(query.split('stars:>')[1].split()[0]) for query in calls], [1000]*4+[300]*4+[100]*4+[30]*4)
        self.assertNotIn('https://github.com/test/repo1', {r['html_url'] for r in repos})
        github_search._response_cache.clear()

    async def test_github_search_requests_are_serial(self):
        import asyncio
        import httpx
        active = peak = 0
        class FakeClient:
            def __init__(self, **kwargs): pass
            async def __aenter__(self): return self
            async def __aexit__(self, *args): return None
            async def get(self, url, params):
                nonlocal active, peak
                active += 1
                peak = max(peak, active)
                await asyncio.sleep(.001)
                active -= 1
                return httpx.Response(200, request=httpx.Request('GET', url), json={'items': []})
        github_search._response_cache.clear()
        github_search._cooldown_until = 0
        with patch.object(github_search.httpx, 'AsyncClient', FakeClient):
            _, stats = await github_search.search(['alpha route', 'beta path', 'gamma transit', 'delta map'],
                                                   [1.0], set())
            _, repeated = await github_search.search(['alpha route', 'beta path', 'gamma transit', 'delta map'],
                                                      [1.0], set())
        self.assertEqual(peak, 1)
        self.assertEqual(stats['api_calls'], 16)
        self.assertEqual(repeated['api_calls'], 0)
        self.assertEqual(repeated['cache_hits'], 16)
        github_search._response_cache.clear()

    async def test_generic_high_star_pool_does_not_skip_lower_tiers(self):
        import httpx
        calls = []
        class FakeClient:
            def __init__(self, **kwargs): pass
            async def __aenter__(self): return self
            async def __aexit__(self, *args): return None
            async def get(self, url, params):
                calls.append(params['q'])
                items = [{'name': f'generic{i}', 'html_url': f'https://github.com/example/generic{i}',
                          'description': 'Generic project', 'topics': [], 'fork': False, 'archived': False}
                         for i in range(25)] if len(calls) == 1 else []
                return httpx.Response(200, request=httpx.Request('GET', url), json={'items': items})
        github_search._response_cache.clear()
        github_search._cooldown_until = 0
        with patch.object(github_search.httpx, 'AsyncClient', FakeClient), \
             patch.object(github_search, 'encode', return_value=[[1.0]] * 25), \
             patch.object(github_search, 'cosine', return_value=.8):
            _, stats = await github_search.search(['lecture notes', 'flashcard study',
                                                   'video transcript', 'spaced review'], [1.0], set())
        self.assertEqual(stats['tiers_tried'], [1000, 300, 100, 30])
        self.assertEqual(stats['api_calls'], 16)
        github_search._response_cache.clear()

    async def test_github_screening_keeps_distinct_query_angles(self):
        import httpx
        class FakeClient:
            def __init__(self, **kwargs): pass
            async def __aenter__(self): return self
            async def __aexit__(self, *args): return None
            async def get(self, url, params):
                q = params['q']
                if 'stars:>1000' in q and q.startswith('lecture'):
                    names = [f'generic{i}' for i in range(8)]
                elif 'stars:>1000' in q and q.startswith('flashcard'):
                    names = ['specific']
                else:
                    names = []
                items = [{'name': name, 'html_url': f'https://github.com/example/{name}',
                          'description': name, 'topics': [], 'fork': False, 'archived': False}
                         for name in names]
                return httpx.Response(200, request=httpx.Request('GET', url), json={'items': items})
        github_search._response_cache.clear()
        github_search._cooldown_until = 0
        with patch.object(github_search.httpx, 'AsyncClient', FakeClient), \
             patch.object(github_search, 'encode', return_value=[[.9]] * 8 + [[.6]]), \
             patch.object(github_search, 'cosine', side_effect=lambda a, b: b[0]):
            repos, _ = await github_search.search(['lecture notes', 'flashcard study'], [1.0], set())
        self.assertEqual(len(repos), 8)
        self.assertIn('specific', {repo['name'] for repo in repos})
        self.assertEqual(next(repo['matched_queries'] for repo in repos if repo['name'] == 'specific'),
                         ['flashcard study'])
        github_search._response_cache.clear()

    async def test_empty_sources_retry_once_and_skip_review_roles(self):
        profile = AnalyzerOutput(problem='Missing study aid', target_users='Students',
            core_workflow='lecture → summary → cards',
            features=[NumberedFeature(id=1,name='Cards',description='Study cards')],
            synonyms=['lecture cards'], github_queries=['lecture cards','video study','class notes','spaced review'])
        empty = AsyncMock(return_value=([], {'raw': 0, 'star_tier': 30, 'partial': False}))
        retry = AsyncMock(return_value=profile)
        review = AsyncMock()
        synthesize = AsyncMock()
        with patch.object(orchestrator.asyncio, 'to_thread', AsyncMock(return_value=[[0.0] * 384])), \
             patch.object(orchestrator.github_search, 'search', empty), \
             patch.object(orchestrator, 'analyze', retry), \
             patch.object(orchestrator, 'review', review), \
             patch.object(orchestrator, 'synthesize', synthesize):
            events = [name async for name, _ in orchestrator.run(profile, 'A lecture study aid', 'normal')]
        self.assertEqual(events[0], 'waking_db')
        self.assertIn('github_search_started', events)
        self.assertIn('github_retry_started', events)
        self.assertEqual(events[-2:], ['candidates_screened', 'early_exit'])
        self.assertEqual(empty.await_count, 2)
        retry.assert_awaited_once()
        review.assert_not_awaited()
        synthesize.assert_not_awaited()

if __name__ == '__main__':
    unittest.main()
