import js from '@eslint/js';
import tsPlugin from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';
import { defineConfig, globalIgnores } from 'eslint/config';
import type { ESLint } from 'eslint';
import vitest from '@vitest/eslint-plugin';
import jsdoc from 'eslint-plugin-jsdoc';
import sonarjs from 'eslint-plugin-sonarjs';
import globals from 'globals';

export default defineConfig([
  globalIgnores([
    'dist/', 'build/', 'data/', 'playwright-report/', 'test-results/', 'coverage/', '.cache/', '.mutator/',
  ]),
  js.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  {
    files: ['**/*.ts'],
    languageOptions: { parser: tsParser },
    plugins: { '@typescript-eslint': tsPlugin as unknown as ESLint.Plugin },
    rules: {
      'no-undef': 'off',
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': 'error',
    },
  },
  {
    files: ['src/frontend/**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    plugins: { sonarjs, jsdoc },
    rules: {
      complexity: ['error', { max: 10 }],
      'max-params': ['warn', 4],
      'max-depth': ['warn', 4],
      'sonarjs/cognitive-complexity': ['error', 10],
      'sonarjs/no-duplicate-string': ['error', { threshold: 3 }],
      'sonarjs/no-identical-functions': 'error',
      'jsdoc/require-jsdoc': ['error', {
        require: { FunctionDeclaration: true, MethodDefinition: true, ClassDeclaration: true },
      }],
      'jsdoc/require-param': 'error',
      'jsdoc/require-returns': 'error',
    },
  },
  {
    files: ['test/**/*.ts'],
    languageOptions: { globals: { ...globals.browser, ...vitest.environments.env.globals } },
    plugins: { vitest },
    rules: {
      'vitest/no-identical-title': 'error',
      'vitest/no-duplicate-hooks': 'error',
    },
  },
]);
