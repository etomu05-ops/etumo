import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";

export default defineConfig([
  ...nextVitals,
  {
    files: ["src/app/collect/**/page.tsx"],
    rules: {
      "react-hooks/error-boundaries": "off",
    },
  },
  {
    files: [
      "src/app/workspace/page.tsx",
      "src/components/DocumentAnalysisPanel.tsx",
      "src/components/Header.tsx",
      "src/components/LoadingGame.tsx",
      "src/components/OriginalityCenter.tsx",
      "src/components/ResearchEditor.tsx",
      "src/components/SupervisorCollectionsPanel.tsx",
    ],
    rules: {
      "react-hooks/set-state-in-effect": "off",
    },
  },
  {
    files: ["src/components/Footer.tsx", "src/components/Header.tsx"],
    rules: {
      "react-hooks/static-components": "off",
    },
  },
  {
    files: ["scripts/**/*.cjs"],
    rules: {
      "@next/next/no-assign-module-variable": "off",
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "public/sw.js",
    "public/workbox-*.js",
  ]),
]);
