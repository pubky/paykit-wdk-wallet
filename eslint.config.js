// ESLint flat config: Expo's recommended rules plus a few project rules.
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

// src/paykit/store and src/paykit/homeserver are written to be copied into
// another app, so their code imports only npm packages and its own folder.
const noImportsMatching = (regex) => ({
  'no-restricted-imports': [
    'error',
    { patterns: [{ regex, message: 'This folder is self-contained: pass the value in instead of importing it.' }] },
  ],
});

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['ios/*', 'android/*', 'dist/*', '.expo/*', '.wdk/*', '.wdk-bundle/*'],
  },
  {
    rules: {
      // Logs end up in device logs and screenshots, and secrets (the
      // mnemonic above all) must never be printed.
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  {
    // Node CLI scripts print progress on purpose (never secret values).
    files: ['scripts/**'],
    rules: { 'no-console': 'off' },
  },
  {
    files: ['src/paykit/{store,homeserver}/*.{ts,tsx}'],
    rules: noImportsMatching('^\\.\\.(/|$)'),
  },
  {
    // One folder deeper, a single '../' is still inside.
    files: ['src/paykit/{store,homeserver}/*/**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**'],
    rules: noImportsMatching('^\\.\\./\\.\\.(/|$)'),
  },
]);
