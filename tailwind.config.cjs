// Tailwind is compiled at build time (scripts/build.mjs) into dist/web/app.css.
// The web app used to load cdn.tailwindcss.com, which builds styles in the
// visitor's browser and contacts a third party on every visit.
module.exports = {
  content: ["./src/web/index.html", "./src/web/app.js", "./src/web/js/**/*.js"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        saffron: { 50: "#fefce8", 100: "#fef9c3", 200: "#fef08a", 300: "#fde047", 400: "#F4C430", 500: "#eab308", 600: "#ca8a04", 700: "#a16207", 800: "#854d0e", 900: "#713f12" },
        surface: { 50: "#f8fafc", 100: "#f1f5f9", 200: "#e2e8f0", 700: "#1e293b", 800: "#0f172a", 900: "#020617" },
      },
    },
  },
};
