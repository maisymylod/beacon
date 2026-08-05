// @ts-check
import eslint from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/.venv/**',
      '**/generated/**',
      '**/*.d.ts',
      'apps/api/prisma/migrations/**',
    ],
  },

  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,

  {
    languageOptions: {
      parserOptions: {
        projectService: {
          // Build config files sit outside the compiled projects on purpose: they
          // configure the build rather than ship in it. Naming them explicitly keeps
          // them linted without dragging them into a tsconfig they do not belong in.
          allowDefaultProject: [
            'vitest.config.ts',
            'apps/*/vitest.config.ts',
            'apps/*/vite.config.ts',
            'packages/*/vitest.config.ts',
          ],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // The brief is explicit: no `any`. This is an error, not a warning.
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      // JSON columns must be parsed through a zod schema, never a bare JSON.parse
      // that returns `any` and silently poisons everything downstream.
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
    },
  },

  {
    // Scripts and tests run under tsx and may use console output.
    files: ['**/scripts/**/*.ts', '**/*.test.ts', '**/seed.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  {
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },
)
