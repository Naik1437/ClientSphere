import parser from "@typescript-eslint/parser";
export default [{ ignores: [".next/**", "node_modules/**"] }, { files: ["**/*.{js,jsx,ts,tsx}"] , languageOptions: { parser, parserOptions: { ecmaVersion: "latest", sourceType: "module", ecmaFeatures: { jsx: true } } } }];
