// The Computer Science, Chemistry and Biology papers and the seed/ file each comes from. scripts/setup-db.js loads them
// into a new database; after that src/content.js loads the files that change.
export const SUBJECTS = {
  9618: 'Computer Science (9618)',
  '0478': 'Computer Science IGCSE (0478)',
  '0620': 'Chemistry IGCSE (0620)',
  9701: 'Chemistry (9701)',
  9700: 'Biology (9700)',
};

// number: internal paper id, different for every subject so that papers never clash. 9618: 1–4, 0478: 11–12,
// 0620: 21–26, 9701: 41–45, 9700: 51–55. In src/content.js: IGCSE Physics 32 and 34, A Level Physics 35 and 36, Business 61–63, Economics 71–72.
export const PAPERS = [
  { number: 1, subject: '9618', label: 'Paper 1', title: 'Theory Fundamentals', description: 'AS Level theory: data representation, hardware, networks, security, databases.', source: 'alevel-paper1.json' },
  { number: 2, subject: '9618', label: 'Paper 2', title: 'Fundamental Problem-solving and Programming Skills', description: 'AS Level pseudocode, algorithms and program design.', source: 'alevel-paper2.json' },
  { number: 3, subject: '9618', label: 'Paper 3', title: 'Advanced Theory', description: 'A Level theory: floating point, protocols, AI, further programming.', source: 'alevel-paper3.json' },
  { number: 4, subject: '9618', label: 'Paper 4', title: 'Practical (Python)', description: 'A Level practical programming in Python.', source: 'alevel-paper4.json' },
  { number: 11, subject: '0478', label: 'IGCSE Paper 1', title: 'Computer Systems', description: 'IGCSE theory: data, transmission, hardware, software, the internet, emerging technologies.', source: 'igcse-paper1.json', examPrefix: 'ig-' },
  { number: 12, subject: '0478', label: 'IGCSE Paper 2', title: 'Algorithms, Programming and Logic', description: 'IGCSE algorithms, pseudocode programming, databases and Boolean logic.', source: 'igcse-paper2.json', examPrefix: 'ig-' },
  { number: 21, subject: '0620', label: 'Chemistry Paper 1', title: 'Multiple Choice (Core)', description: 'IGCSE Chemistry Core: 40 multiple-choice questions per paper.', source: 'chemistry-paper1.json', examPrefix: 'ch-' },
  { number: 22, subject: '0620', label: 'Chemistry Paper 2', title: 'Multiple Choice (Extended)', description: 'IGCSE Chemistry: 40 multiple-choice questions per paper across the whole syllabus.', source: 'chemistry-paper2.json', examPrefix: 'ch-' },
  { number: 23, subject: '0620', label: 'Chemistry Paper 3', title: 'Theory (Core)', description: 'IGCSE Chemistry Core structured questions across the whole syllabus.', source: 'chemistry-paper3.json', examPrefix: 'ch-' },
  { number: 24, subject: '0620', label: 'Chemistry Paper 4', title: 'Theory (Extended)', description: 'IGCSE Chemistry structured questions: bonding, moles, electrolysis, energetics, organic and more.', source: 'chemistry-paper4.json', examPrefix: 'ch-' },
  { number: 25, subject: '0620', label: 'Chemistry Paper 5', title: 'Practical Test', description: 'IGCSE Chemistry practical test: experiments, observations, tests for ions and gases.', source: 'chemistry-paper5.json', examPrefix: 'ch-' },
  { number: 26, subject: '0620', label: 'Chemistry Paper 6', title: 'Alternative to Practical', description: 'IGCSE Chemistry practical skills: apparatus, tests for ions and gases, titrations, planning.', source: 'chemistry-paper6.json', examPrefix: 'ch-' },
  { number: 41, subject: '9701', label: 'A Level Chemistry Paper 1', title: 'Multiple Choice (AS)', description: 'AS Level Chemistry: 40 multiple-choice questions on physical, inorganic and organic chemistry.', source: 'chemistry-alevel-paper1.json', examPrefix: 'ac-' },
  { number: 42, subject: '9701', label: 'A Level Chemistry Paper 2', title: 'AS Level Structured Questions', description: 'AS Level Chemistry structured questions: atomic structure, bonding, energetics, equilibria, organic.', source: 'chemistry-alevel-paper2.json', examPrefix: 'ac-' },
  { number: 43, subject: '9701', label: 'A Level Chemistry Paper 3', title: 'Advanced Practical Skills (AS)', description: 'AS Level Chemistry practical: titrations, enthalpy experiments, qualitative analysis.', source: 'chemistry-alevel-paper3.json', examPrefix: 'ac-' },
  { number: 44, subject: '9701', label: 'A Level Chemistry Paper 4', title: 'A Level Structured Questions', description: 'A Level Chemistry: lattice energy, electrochemistry, kinetics, transition elements, NMR and more.', source: 'chemistry-alevel-paper4.json', examPrefix: 'ac-' },
  { number: 45, subject: '9701', label: 'A Level Chemistry Paper 5', title: 'Planning, Analysis and Evaluation', description: 'A Level Chemistry: planning experiments, processing data and evaluating results.', source: 'chemistry-alevel-paper5.json', examPrefix: 'ac-' },
  { number: 51, subject: '9700', label: 'A Level Biology Paper 1', title: 'Multiple Choice (AS)', description: 'AS Level Biology: 40 multiple-choice questions on cells, molecules, enzymes, transport and immunity.', source: 'biology-alevel-paper1.json', examPrefix: 'ab-' },
  { number: 52, subject: '9700', label: 'A Level Biology Paper 2', title: 'AS Level Structured Questions', description: 'AS Level Biology structured questions: cell structure, biological molecules, enzymes, membranes, DNA, transport, infectious diseases and immunity.', source: 'biology-alevel-paper2.json', examPrefix: 'ab-' },
  { number: 53, subject: '9700', label: 'A Level Biology Paper 3', title: 'Advanced Practical Skills (AS)', description: 'AS Level Biology practical: investigations, microscopy, drawings, graphs and food tests.', source: 'biology-alevel-paper3.json', examPrefix: 'ab-' },
  { number: 54, subject: '9700', label: 'A Level Biology Paper 4', title: 'A Level Structured Questions', description: 'A Level Biology: respiration, photosynthesis, homeostasis, coordination, inheritance, evolution and genetic technology.', source: 'biology-alevel-paper4.json', examPrefix: 'ab-' },
  { number: 55, subject: '9700', label: 'A Level Biology Paper 5', title: 'Planning, Analysis and Evaluation', description: 'A Level Biology: planning investigations, analysing data, statistics and evaluating results.', source: 'biology-alevel-paper5.json', examPrefix: 'ab-' },
];
