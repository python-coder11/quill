import eslint from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/.next/**',
      '**/.types/**',
      '**/dist/**',
      '**/next-env.d.ts',
      '.quill-git/**',
      '.pnpm-store/**',
      'shared/**',
      'test-results/**',
      'playwright-report/**',
      '.agents/**',
      '.codex/**',
      '.aws/**',
      'library-files/**',
      'scratch/**',
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{js,mjs,ts,tsx}'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
);
