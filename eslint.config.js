// ESLint flat config: Expo's recommended rules plus a few project rules.
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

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
]);
