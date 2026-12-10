// BioKhoj — helpers shared by the background script and the sidebar.
// Plain global functions: the Chrome service worker loads this file with
// importScripts, Firefox lists it in the manifest before background.js, and
// sidebar.html loads it before sidebar.js.

// Drug name endings, taken from the INN/USAN naming stems. Each is specific
// enough that ordinary biology words do not end with it. Broad endings such as
// -ase, -ine, -ide and -tin are left out on purpose: they also match enzymes
// (kinase, polymerase), nucleobases (adenine, cytosine), peptide, nucleotide,
// keratin and biotin, which are not drugs.
const DRUG_SUFFIX_RE = new RegExp("(?:" + [
  "mab",                                   // monoclonal antibodies
  "nib", "lib", "parib", "coxib", "zomib", "degib", // kinase/PARP/COX/proteasome inhibitors
  "vir",                                   // antivirals
  "pril", "sartan", "olol", "dipine",      // blood pressure
  "statin", "gliptin", "gliflozin",        // lipids, diabetes
  "cycline", "mycin", "cillin", "floxacin", "penem", "conazole", // anti-infectives
  "platin", "rubicin", "tabine", "famide", "phamide", "lidomide", "trexate", // cancer chemotherapy
  "prazole", "nidazole", "semide", "caine", "xetine", "triptyline",
  "zepam", "zolam", "apine", "setron", "afil", "lukast", "dronate",
  "formin", "phine", "codone", "oquine", "xifen",
  "parin", "farin", "teplase", "ercept", "tacept", "glutide", "reotide", "natide",
  "sone", "olone"                          // corticosteroids
].join("|") + ")$", "i");

function classifyEntity(text) {
  const trimmed = (text || "").trim();
  if (!trimmed) return null;

  // Variant patterns: rs IDs, HGVS-like, p. notation
  if (/^rs\d+$/i.test(trimmed)) return { name: trimmed, type: "variant" };
  if (/^(c|g|p|m)\.\d/i.test(trimmed)) return { name: trimmed, type: "variant" };
  if (/^(NM_|NP_|NC_)\d+.*:[cpg]\./i.test(trimmed)) return { name: trimmed, type: "variant" };

  // Drugs: a single word with a known drug-name ending
  if (/^[a-z][a-z0-9-]*$/i.test(trimmed) && DRUG_SUFFIX_RE.test(trimmed)) {
    return { name: trimmed, type: "drug" };
  }

  // Disease patterns: common suffixes/keywords
  if (/(?:oma|emia|itis|osis|pathy|trophy|plasia|carcinoma|lymphoma|leukemia|syndrome)$/i.test(trimmed)) {
    return { name: trimmed, type: "disease" };
  }

  // Pathway patterns
  if (/(?:pathway|signaling|cascade|axis)$/i.test(trimmed)) {
    return { name: trimmed, type: "pathway" };
  }

  // Gene-like: uppercase letters/numbers, 2-10 chars
  if (/^[A-Z][A-Z0-9]{1,9}$/.test(trimmed)) return { name: trimmed, type: "gene" };

  // Default: treat as gene (enzymes such as kinase or polymerase land here)
  return { name: trimmed, type: "gene" };
}

// Starter lists for an empty or short watchlist: one click watches a set of
// related topics, which the reader can then trim. Each term is classified
// with classifyEntity when it is added, like a typed one.
const STARTER_LISTS = [
  { name: "Cancer genomics", terms: ["TP53", "BRCA1", "BRCA2", "KRAS", "EGFR"] },
  { name: "Gene editing", terms: ["CRISPR", "base editing", "prime editing", "off-target effects"] },
  { name: "Single-cell and spatial", terms: ["single-cell RNA-seq", "spatial transcriptomics", "cell atlas"] },
  { name: "Clinical variants", terms: ["pathogenic variant", "variant of uncertain significance", "pharmacogenomics"] },
  { name: "Microbiome", terms: ["microbiome", "shotgun metagenomics", "antimicrobial resistance"] },
];

// PubMed titles carry markup: <i>, <sub>, and character references such as
// &#x2009; or &amp;. Give the plain text: tags dropped, references decoded
// (unknown ones left as written), runs of spaces, tabs and newlines made one
// space. Thin and no-break spaces are kept. The web app has the same decoder
// (decodeXmlText in biokhoj-core.js).
function plainText(text) {
  if (!text) return "";
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
  return String(text)
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, ref) => {
      if (ref[0] === "#") {
        const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      const ch = named[ref.toLowerCase()];
      return ch === undefined ? whole : ch;
    })
    .replace(/[ \t\r\n]+/g, " ")
    .trim();
}

// Escape text for HTML content and for quoted attribute values.
function escapeHtml(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Links built from API or stored data may only be http(s). Anything else
// (javascript:, data:, a bare "#") gives "" so callers render no link.
function safeHttpUrl(url) {
  const s = String(url == null ? "" : url).trim();
  return /^https?:\/\//i.test(s) ? s : "";
}
