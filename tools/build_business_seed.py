#!/usr/bin/env python3
"""Builds backend/seed/business-paper1.json and business-practice.json from the school's
business_9609_v3_bank.json (Cambridge Business 9609 AS question bank).

Usage: python3 tools/build_business_seed.py path/to/business_9609_v3_bank.json path/to/backend/seed

Paper 1 (official past-paper questions) is built here. Paper 2 is NOT built: its questions refer to a case
study (e.g. "GR", "Table 1.1") whose text is not in the bank, so students could not answer them.
The school-made questions are loaded as "Topic practice" only when they have a real key (MCQ, calculations).
"""
import json, re, sys, pathlib

src, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
bank = json.loads(src.read_text())
qs = bank['questions']

TOPICS = [('1.1', 'Enterprise'), ('1.2', 'Business structure'), ('1.3', 'Size of business'), ('1.4', 'Business objectives'),
          ('1.5', 'Stakeholders in a business'), ('2.1', 'Human resource management (HRM)'), ('2.2', 'Motivation'),
          ('2.3', 'Management'), ('3.1', 'The nature of marketing'), ('3.2', 'Market research'), ('3.3', 'The marketing mix'),
          ('4.1', 'The nature of operations'), ('4.2', 'Inventory management'), ('4.3', 'Capacity utilisation and outsourcing'),
          ('5.1', 'Business finance'), ('5.2', 'Sources of finance'), ('5.3', 'Forecasting and managing cash flows'),
          ('5.4', 'Costs'), ('5.5', 'Budgets')]
CH = {code: i + 1 for i, (code, _) in enumerate(TOPICS)}
TITLE = dict(TOPICS)
CHAPTERS = {str(i + 1): title for i, (_, title) in enumerate(TOPICS)}

SESSION = {'February/March': ('m', 'Feb/March'), 'May/June': ('s', 'May/June'), 'October/November': ('w', 'Oct/Nov')}
LEVEL_WORDS = {'analyse', 'evaluate', 'advise', 'assess', 'justify', 'discuss', 'recommend'}


def clean_prompt(text):
    t = re.sub(r'\s+', ' ', text).strip()
    t = re.sub(r'\s*\[\d+\]\s*$', '', t)                       # the app adds the [n marks] tag itself
    t = re.sub(r'^\d+\s*(?=\()', '', t)                        # "2 (a) ..." -> "(a) ..."
    t = re.sub(r'^(\([a-z]\)\s*)?(\((?:i|ii|iii|iv|v|vi)\)\s*)?', '', t)   # the label is shown in the heading
    return t.strip()


def tidy(text):
    t = re.sub(r'\bao([1-4])\b', lambda m: 'AO' + m.group(1), text)
    t = re.sub(r'\s+', ' ', t).strip()
    return t[:1].upper() + t[1:]


def scheme_blocks(q):
    """Turns the raw mark-scheme text into one to three readable blocks (levels table, indicative content)."""
    ex = q['mark_scheme_excerpt']
    has_footer = ' ucles ' in ex
    cut_short = len(ex) >= 1790 and not has_footer              # the bank keeps only 1,800 characters
    ex = ex.split(' ucles ')[0]                                 # the page footer: what follows is the next question
    phrase = q.get('mark_scheme_search_phrase') or ''
    if phrase and ex.startswith(phrase[:40]):
        ex = ex[len(phrase):]
    # Drop what comes before the marking table: the question repeated, with its mark total.
    start = re.search(r'\b(level ao1|ao1 knowledge|indicative content)\b', ex)
    if start and start.start() > 0:
        ex = ex[start.start():]
    ex = re.sub(r'^\s*\d+\s+', '', ex)
    parts = re.split(r'\bindicative content\b', ex, maxsplit=1)
    blocks = []
    if len(parts) == 2:
        if parts[0].strip():
            blocks.append('Marking levels: ' + tidy(parts[0]))
        blocks.append('Indicative content: ' + tidy(parts[1]))
    else:
        blocks.append(tidy(ex))
    return [b for b in blocks if len(b) > 12], cut_short


def official_item(q):
    sess_letter, sess_name = SESSION[q['session']]
    yy = str(q['year'])[2:]
    variant = q['paper_code'].split('/')[1]
    blocks, cut = scheme_blocks(q)
    notes = ['The mark scheme below was extracted from the Cambridge PDF as plain text; read it as a whole']
    if cut:
        notes.append('The extract ends early, so check the full Cambridge mark scheme for this question')
    if q.get('mark_scheme_assignment'):
        notes.append('This scheme was matched to the question by keywords: check it against the printed scheme')
    answer_type = 'calculation' if q.get('calculation') else 'text'
    return {
        'id': q['id'], 'session': f'{sess_letter}{yy}', 'variant': variant,
        'paper_code': f"{q['paper_code']} {sess_name} {q['year']}", 'q': q['qid'], 'marks': q['marks'],
        'chapter': CH[q['topic']], 'subtopic': f"{q['topic']} {TITLE[q['topic']]}",
        'prompt': clean_prompt(q['question_text']), 'context_note': '', 'answer_type': answer_type,
        'criteria': [{'point': b, 'key_terms': []} for b in blocks],
        'max_note': '. '.join(notes), 'rejects': [], 'final_answer': '',
        'confidence': 'low' if (cut or q.get('mark_scheme_assignment')) else 'medium',
        'figures': [], 'answer_figures': [],
        'command': q['command_word'], 'levels': q['command_word'].lower() in LEVEL_WORDS,
    }


def mcq_item(q):
    letters = 'ABCD'
    opts = '\n'.join(f'{letters[i]}. {o}' for i, o in enumerate(q['options']))
    key = letters[q['answer']]
    return {
        'id': q['id'], 'session': 'sch', 'variant': '00', 'paper_code': 'School practice', 'q': 'MCQ ' + q['original_id'],
        'marks': 1, 'chapter': CH[q['topic']], 'subtopic': f"{q['topic']} {TITLE[q['topic']]}",
        'prompt': q['question'] + '\n\n' + opts, 'context_note': '', 'answer_type': 'multiple-choice',
        'criteria': [{'point': f"{key}. {q['options'][q['answer']]}. {q['explanation']}", 'key_terms': []}],
        'max_note': '', 'rejects': [], 'final_answer': key, 'confidence': 'high', 'figures': [], 'answer_figures': [],
    }


def calc_item(q):
    return {
        'id': q['id'], 'session': 'sch', 'variant': '00', 'paper_code': 'School practice', 'q': 'Calc ' + q['original_id'],
        'marks': q['marks'], 'chapter': CH[q['topic']], 'subtopic': f"{q['topic']} {TITLE[q['topic']]}",
        'prompt': q['question'], 'context_note': '', 'answer_type': 'calculation',
        'criteria': [{'point': f"Answer: {q['answer']}", 'key_terms': []}, {'point': q['explanation'], 'key_terms': []}],
        'max_note': '', 'rejects': [], 'final_answer': q['answer'], 'confidence': 'high', 'figures': [], 'answer_figures': [],
    }


p1 = [q for q in qs if q.get('official') and q['paper_type'] == 'Paper 1']
items1 = [official_item(q) for q in p1]
# The same public past-paper site the other subjects link to.
def pdf_url(it, kind):
    return f"https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/9609_{it['session']}_{kind}_{it['variant']}.pdf"

papers1 = {}
for it in items1:
    papers1[f"{it['session']}-{it['variant']}"] = {'code': it['paper_code'].rsplit(' ', 0)[0], 'qp': pdf_url(it, 'qp'), 'ms': pdf_url(it, 'ms')}
(out / 'business-paper1.json').write_text(json.dumps(
    {'title': 'Business 9609 Paper 1', 'chapters': CHAPTERS, 'papers': papers1, 'items': items1, 'skipped': []}, ensure_ascii=False))

school = [q for q in qs if not q.get('official')]
items3 = [mcq_item(q) for q in school if q['type'] == 'MCQ'] + [calc_item(q) for q in school if q['type'] == 'Calculation']
skipped = [q['id'] for q in school if q['type'] == 'Open']
(out / 'business-practice.json').write_text(json.dumps(
    {'title': 'Business 9609 topic practice', 'chapters': CHAPTERS, 'papers': {}, 'items': items3, 'skipped': skipped}, ensure_ascii=False))
print(f'Paper 1: {len(items1)} official questions from {len(papers1)} sittings')
print(f'Topic practice: {len(items3)} school questions; {len(skipped)} open school questions left out (no real mark scheme)')
