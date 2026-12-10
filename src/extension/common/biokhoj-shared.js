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
