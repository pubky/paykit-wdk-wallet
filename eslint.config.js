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

// An object or array literal with an await of its own (not one in a function
// inside it) that is a branch of `? :` or an operand of `&&`, `||` or `??`.
const LITERAL_WITH_AWAIT = ':matches(ObjectExpression, ArrayExpression):has(AwaitExpression:not(:function AwaitExpression))';
const CHOICE = ':matches(ConditionalExpression, LogicalExpression)';
const TYPE_ASSERTION = ':matches(TSAsExpression, TSSatisfiesExpression)';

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
      'no-restricted-syntax': [
        'error',
        {
          selector: `${CHOICE} > ${LITERAL_WITH_AWAIT}, ${CHOICE} > ${TYPE_ASSERTION} > ${LITERAL_WITH_AWAIT}`,
          message: 'Hermes miscompiles an await inside this literal in Release builds. Use if/return, or await into a const first.',
        },
      ],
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
    // It holds the rows of the tables next door, so it may import from src/paykit only.
    files: ['src/paykit/backup/*.{ts,tsx}'],
    rules: noImportsMatching('^\\.\\./\\.\\.(/|$)'),
  },
  {
    // One folder deeper, a single '../' is still inside.
    files: ['src/paykit/{store,homeserver}/*/**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**'],
    rules: noImportsMatching('^\\.\\./\\.\\.(/|$)'),
  },
]);
