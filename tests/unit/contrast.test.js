// BioKhoj — text contrast. The sidebar's secondary text colours come from
// theme variables (--khoj-*) set on <body> for each theme. Each must reach
// WCAG AA (4.5:1) on that theme's page and panel backgrounds, and the old
// greys that did not must not come back as text colours.

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const common = path.join(__dirname, "..", "..", "src", "extension", "common");
const html = fs.readFileSync(path.join(common, "sidebar.html"), "utf8");
const js = fs.readFileSync(path.join(common, "sidebar.js"), "utf8");

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const f = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
function themeVars(selector) {
  const rule = html.match(new RegExp(selector.replace(".", "\\.") + "\\s*\\{([^}]*--khoj-[^}]*)\\}"));
  assert.ok(rule, `no theme variables on ${selector}`);
  return Object.fromEntries([...rule[1].matchAll(/--(khoj-[a-z]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));
}

// Page and panel backgrounds of each theme.
const THEMES = {
  dark: { selector: "body", backgrounds: ["#020617", "#0f172a", "#1e293b"] },
  light: { selector: "body.light-theme", backgrounds: ["#ffffff", "#f8fafc", "#f1f5f9", "#e2e8f0"] },
};

test("the page backgrounds are the ones this test checks against", () => {
  assert.match(html, /body \{[^}]*background: #020617;/);
  assert.match(html, /body\.light-theme \{ background: #f8fafc;/);
});

for (const [theme, { selector, backgrounds }] of Object.entries(THEMES)) {
  test(`${theme} theme: secondary text reaches 4.5:1 on every background`, () => {
    const vars = themeVars(selector);
    assert.ok(Object.keys(vars).length >= 2, `${selector} sets its text colours`);
    for (const [name, colour] of Object.entries(vars)) {
      for (const bg of backgrounds) {
        const ratio = contrast(colour, bg);
        assert.ok(ratio >= 4.5, `--${name} ${colour} on ${bg} is ${ratio.toFixed(2)}:1`);
      }
    }
  });
}

test("text does not use the greys that failed in one theme or the other", () => {
  // #64748b and #475569 reach only 2.3-4.2:1 on the dark panels. They are
  // fine as borders and backgrounds, so only `color:` is checked.
  const bad = /(?<![-\w])color:\s*#(64748b|475569)\b/gi;
  const css = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
  const darkRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => !m[1].includes("light-theme"));
  const offenders = [
    ...darkRules.flatMap((m) => (m[2].match(bad) ? [m[1].trim()] : [])),
    ...[...html.slice(html.indexOf("</style>")).matchAll(/style="([^"]*)"/g)].flatMap((m) => (m[1].match(bad) ? [m[1]] : [])),
    ...(js.match(bad) || []).map((m) => `sidebar.js: ${m}`),
  ];
  assert.deepStrictEqual(offenders, []);
});
