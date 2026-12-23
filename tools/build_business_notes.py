#!/usr/bin/env python3
"""Builds seed/business-notes.json (revision notes for Business 9609 AS) from the Business folder:
 - topic summaries (summaries.json), syllabus outline (course.json)
 - key terms and typical questions counted from the past-paper bank
 - quick facts from the school-made questions' explanations
 - exam skills (paper structure, AO weighting, command words) from the bank's assessment rules
Nothing is invented except the technique tips in the exam-skills note, which are marked as such."""
import json, re, collections, sys
DATA = sys.argv[1] if len(sys.argv) > 1 else '/home/claude/biz/data'
OUT = sys.argv[2] if len(sys.argv) > 2 else '/home/claude/work/backend/seed/business-notes.json'

bank = json.load(open(f'{DATA}/business_9609_v3_bank.json'))
summaries = json.load(open(f'{DATA}/summaries.json'))
course = json.load(open(f'{DATA}/course.json'))
qs = bank['questions']
official = [q for q in qs if q.get('official')]
school = [q for q in qs if not q.get('official')]

SESSIONS = {'May/June': 'May/June', 'Oct/Nov': 'Oct/Nov', 'Feb/March': 'Feb/March'}
def clean(text):
    t = re.sub(r'^\s*\d*\s*(\([a-z]+\))?(\([ivx]+\))?\s*', '', text or '')   # "1 (a) "
    t = re.sub(r'\s*\[\d+\]\s*$', '', t)                                      # "[2]"
    return re.sub(r'\s+', ' ', t).strip()

def paper_label(q):
    return f"{q['paper_code']} {q['session']} {q['year']}"

def build_topic(i, t):
    code, title = t['code'], t['title']
    own = [q for q in official if q['topic'] == code]
    own_school = [q for q in school if q['topic'] == code]
    parts = []
    if summaries.get(code):
        parts.append(f"## What you need to know\n\n{summaries[code]}")
    subs = t.get('subtopics') or []
    if subs:
        parts.append("## Syllabus sub-topics\n\n" + "\n".join(f"- **{s['code']}** {s['title']}" for s in subs))
    # key terms from "Define the term X"
    terms = collections.OrderedDict()
    for q in own:
        if q.get('command_word') != 'Define': continue
        m = re.search(r'Define the term (.+?)\.?\s*(\[\d+\])?\s*$', q['question_text'] or '')
        if not m: continue
        term = m.group(1).strip().strip('\u2018\u2019\u201c\u201d\'"').rstrip('.').strip()
        terms.setdefault(term.lower(), []).append(paper_label(q))
    if terms:
        lines = []
        for term, papers in sorted(terms.items()):
            lines.append(f"- **{term}**: asked in {len(papers)} past paper{'s' if len(papers) > 1 else ''} (latest {papers[-1]})")
        parts.append("## Key terms examiners have asked you to define\n\n" + "\n".join(lines) +
                     "\n\nLearn each as one precise sentence. A definition must not repeat the term it defines.")
    # quick facts
    if own_school:
        facts = []
        for q in own_school:
            if q.get('options') and isinstance(q.get('answer'), int) and q.get('explanation'):
                facts.append(f"- **{clean(q['question'])}** {q['options'][q['answer']]}. {q['explanation']}")
            elif q.get('explanation'):
                facts.append(f"- **{clean(q['question'])}** {q['explanation']}")
        if facts:
            parts.append("## Quick facts to check yourself\n\n" + "\n".join(facts))
    # how it is examined
    if own:
        cw = collections.Counter(q.get('command_word') for q in own)
        marks = sum(q.get('marks', 0) for q in own)
        p1 = [q for q in own if q['paper_type'] == 'Paper 1']
        p2 = [q for q in own if q['paper_type'] == 'Paper 2']
        lines = [f"- {len(own)} past-paper question parts are on this topic ({len(p1)} from Paper 1, {len(p2)} from Paper 2), worth {marks} marks in total.",
                 "- Command words used: " + ", ".join(f"{w} ({n})" for w, n in cw.most_common()) + "."]
        ev = [q for q in own if q.get('evaluation_required')]
        if ev: lines.append(f"- {len(ev)} of them need a judgement (evaluation), which needs a justified judgement, not just a list of points.")
        calc = [q for q in own if q.get('calculation')]
        if calc: lines.append(f"- {len(calc)} involve a calculation: write the formula, show the working and give units.")
        parts.append("## How this topic is examined\n\n" + "\n".join(lines))
        # typical questions: Paper 1, no stimulus, different command words
        seen, pick = set(), []
        for q in sorted(p1, key=lambda q: -q['year']):
            cwd = q.get('command_word')
            if cwd in ('Define', 'Identify', 'Calculate') or cwd in seen: continue
            text = clean(q['question_text'])
            if len(text) < 25 or len(text) > 220: continue
            seen.add(cwd); pick.append(f"- **{cwd}**, {q['marks']} marks: {text} ({paper_label(q)})")
        if pick:
            parts.append("## Typical questions\n\n" + "\n".join(pick[:4]))
    return {'chapter': i, 'code': code, 'title': title, 'summary': summaries.get(code, ''), 'body': "\n\n".join(parts)}

notes = [build_topic(i, t) for i, t in enumerate(course['topics'], start=1)]

# Exam skills (chapter 0)
rules = bank['assessment_rules']
ps = rules['paper_structure']
ao = rules['ao_weighting']
cmd = rules['command_words']
skills = f"""## The two papers

- **Paper 1, Business Concepts 1:** {ps['Paper 1']['marks']} marks, {ps['Paper 1']['time_minutes']} minutes. Section A: {ps['Paper 1']['section_a']}. Section B: {ps['Paper 1']['section_b']}.
- **Paper 2, Business Concepts 2:** {ps['Paper 2']['marks']} marks, {ps['Paper 2']['time_minutes']} minutes. {ps['Paper 2']['questions'].capitalize()}.

## What the marks reward (assessment objectives)

| Objective | Weighting | What it means |
|---|---|---|
| AO1 Knowledge and understanding | {ao['AO1']}% | Know the terms, concepts and theories and say what they mean. |
| AO2 Application | {ao['AO2']}% | Use the knowledge on the business in the question, with its numbers and facts. |
| AO3 Analysis | {ao['AO3']}% | Develop a chain of reasoning: cause, effect, consequence for this business. |
| AO4 Evaluation | {ao['AO4']}% | Weigh the arguments and reach a justified judgement. |

## Command words

| Command word | What the examiner wants |
|---|---|
""" + "\n".join(f"| **{w}** | {m[0].upper() + m[1:]} |" for w, m in cmd.items()) + """

## Technique tips

*These tips are general Cambridge-style exam advice drafted by Claude, not taken from your folder. Check them against your teacher's materials.*

- **Define (2 marks):** give a clear, precise meaning in one or two sentences. In the past-paper schemes a clear understanding earns 2 marks and a partial one earns 1. Never repeat the term inside its own definition.
- **Identify (1 mark):** name it and stop. No explanation is needed.
- **Calculate:** write the formula, show the working, give the unit. Showing the working keeps method marks available if the final figure is wrong.
- **Explain:** make a point, then say why or how. Develop each point instead of listing several bare ones.
- **Analyse:** build a chain: cause, then effect, then what that means for this business. Use the context (names, numbers, situation) in the chain.
- **Evaluate / Assess / Advise:** give both sides, then a judgement. Say which argument is stronger and why, and what the answer depends on (for example time, size of business, cost).
- Link every point to the business in the question (AO2). A correct textbook paragraph with no application limits how high the answer can score.
"""
notes.insert(0, {'chapter': 0, 'code': 'skills', 'title': 'Exam skills and command words', 'summary': 'How the papers are built, what each assessment objective rewards, and what every command word asks you to do.', 'body': skills})

json.dump({'subject_code': '9609', 'notes': notes}, open(OUT, 'w'), ensure_ascii=False, indent=1)
for n in notes: print(n['chapter'], n['code'], n['title'], len(n['body']))

# Flashcards from the school-made questions (question on the front, answer and explanation on the back)
chapter_of = {t['code']: i for i, t in enumerate(course['topics'], start=1)}
cards = []
for q in school:
    ch = chapter_of.get(q['topic'])
    if not ch or not q.get('explanation'): continue
    front = clean(q['question'])
    if q.get('options'):
        front += "\n\n" + "\n".join(f"{'ABCD'[i]}. {o}" for i, o in enumerate(q['options']))
        back = f"**{'ABCD'[q['answer']]}. {q['options'][q['answer']]}**\n\n{q['explanation']}"
    else:
        back = q['explanation']
    cards.append({'chapter': ch, 'front': front, 'back': back})
json.dump({'subject_code': '9609', 'cards': cards}, open(OUT.replace('-notes.json', '-cards.json'), 'w'), ensure_ascii=False, indent=1)
print('cards:', len(cards))
