// BioKhoj extension shared helpers — unit tests
// Covers entity classification and the HTML/link escaping the sidebar uses.
// Run with: node --test shared.test.js

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..', '..');
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'src', 'extension', 'common', 'biokhoj-shared.js'), 'utf8'), sandbox);
const { classifyEntity, escapeHtml, safeHttpUrl, plainText } = sandbox;

// ── Finding 4: drug classification ──────────────────────────────────────

const NOT_DRUGS = ['kinase', 'polymerase', 'adenine', 'cytosine', 'guanine', 'thymine', 'protein', 'keratin',
  'biotin', 'peptide', 'nucleotide', 'oligonucleotide', 'helicase', 'ligase', 'insulin receptor', 'concept'];

const DRUGS = ['imatinib', 'trastuzumab', 'pembrolizumab', 'olaparib', 'palbociclib', 'celecoxib', 'bortezomib',
  'remdesivir', 'lisinopril', 'losartan', 'propranolol', 'amlodipine', 'atorvastatin', 'sitagliptin',
  'dapagliflozin', 'doxycycline', 'vancomycin', 'amoxicillin', 'ciprofloxacin', 'meropenem', 'fluconazole',
  'cisplatin', 'doxorubicin', 'gemcitabine', 'cyclophosphamide', 'lenalidomide', 'methotrexate', 'omeprazole',
  'metronidazole', 'furosemide', 'lidocaine', 'fluoxetine', 'amitriptyline', 'diazepam', 'alprazolam',
  'olanzapine', 'ondansetron', 'sildenafil', 'montelukast', 'alendronate', 'metformin', 'morphine',
  'oxycodone', 'hydroxychloroquine', 'tamoxifen', 'heparin', 'warfarin', 'alteplase', 'etanercept',
  'abatacept', 'semaglutide', 'octreotide', 'exenatide', 'dexamethasone', 'prednisolone'];

for (const word of NOT_DRUGS) {
  test(`classifyEntity: "${word}" is not a drug`, () => {
    assert.notStrictEqual(classifyEntity(word).type, 'drug');
  });
}

for (const word of DRUGS) {
  test(`classifyEntity: "${word}" is a drug`, () => {
    assert.strictEqual(classifyEntity(word).type, 'drug');
    assert.strictEqual(classifyEntity(word.toUpperCase()[0] + word.slice(1)).type, 'drug');
  });
}

test('classifyEntity: enzymes default to gene, other types unchanged', () => {
  assert.strictEqual(classifyEntity('kinase').type, 'gene');
  assert.strictEqual(classifyEntity('rs429358').type, 'variant');
  assert.strictEqual(classifyEntity('c.35G>A').type, 'variant');
  assert.strictEqual(classifyEntity('melanoma').type, 'disease');
  assert.strictEqual(classifyEntity('Wnt signaling').type, 'pathway');
  assert.strictEqual(classifyEntity('TP53').type, 'gene');
  assert.strictEqual(classifyEntity('  '), null);
});

// ── Finding 7: escaping and link safety ─────────────────────────────────

test('escapeHtml escapes markup and both quote kinds', () => {
  assert.strictEqual(escapeHtml(`<a href="x" onclick='y'>&`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;');
  assert.strictEqual(escapeHtml(null), '');
  assert.strictEqual(escapeHtml(0), '0');
});

test('safeHttpUrl keeps http(s) and drops everything else', () => {
  assert.strictEqual(safeHttpUrl('https://pubmed.ncbi.nlm.nih.gov/1/'), 'https://pubmed.ncbi.nlm.nih.gov/1/');
  assert.strictEqual(safeHttpUrl('HTTP://example.org'), 'HTTP://example.org');
  for (const bad of ['javascript:alert(1)', ' javascript:alert(1)', 'data:text/html,x', '#', '', null, undefined, '//evil.example']) {
    assert.strictEqual(safeHttpUrl(bad), '', String(bad));
  }
});

// Source scan: every href built from a template value must go through the
// escaping helpers, so a stray `href="${x}"` cannot come back unnoticed.
test('no unescaped href="${...}" in the extension or the web app', () => {
  const files = [
    'src/extension/common/sidebar.js',
    'src/extension/common/biokhoj-shared.js',
    'src/extension/platform/chrome/background.js',
    'src/extension/platform/firefox/background.js',
    'src/web/app.js',
    'src/web/js/biokhoj-core.js',
    'src/web/js/biokhoj-storage.js'
  ];
  const offenders = [];
  for (const f of files) {
    const lines = fs.readFileSync(path.join(root, f), 'utf8').split('\n');
    lines.forEach((line, i) => {
      for (const m of line.matchAll(/(?:href|src)="\$\{([^}]*)\}/g)) {
        if (!/^(escapeHtml|safeHref)\(/.test(m[1])) offenders.push(`${f}:${i + 1}: ${m[0]}`);
      }
    });
  }
  assert.deepStrictEqual(offenders, []);
});

test('links opened in a new tab carry rel="noopener noreferrer"', () => {
  const offenders = [];
  for (const f of ['src/extension/common/sidebar.js', 'src/web/app.js']) {
    const lines = fs.readFileSync(path.join(root, f), 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (/<a [^>]*target="_blank"/.test(line) && !/rel="noopener noreferrer"/.test(line)) offenders.push(`${f}:${i + 1}`);
    });
  }
  assert.deepStrictEqual(offenders, []);
});

// ── PubMed titles in the sidebar ─────────────────────────────────────────

test('plainText — drops PubMed markup and decodes character references', () => {
  assert.strictEqual(plainText('Uptake in <i>Legionella pneumophila</i> of NH<sub>2</sub> groups'),
    'Uptake in Legionella pneumophila of NH2 groups');
  assert.strictEqual(plainText('T&#x2009;cell &amp; B&#8201;cell (p &lt; 0.05)'), 'T\u2009cell & B\u2009cell (p < 0.05)');
  assert.strictEqual(plainText('Smith &unknown; et al.'), 'Smith &unknown; et al.');
  assert.strictEqual(plainText(undefined), '');
});

test('plainText — the sidebar and background use it for every paper title', () => {
  const sidebar = fs.readFileSync(path.join(root, 'src', 'extension', 'common', 'sidebar.js'), 'utf8');
  assert.doesNotMatch(sidebar, /textContent = (truncate\()?paper\.title\b/);
  for (const browser of ['chrome', 'firefox']) {
    const bg = fs.readFileSync(path.join(root, 'src', 'extension', 'platform', browser, 'background.js'), 'utf8');
    assert.doesNotMatch(bg, /title: doc\.title \|\|/);
  }
});
