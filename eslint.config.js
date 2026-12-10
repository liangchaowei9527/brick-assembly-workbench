import javascript from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import hooks from 'eslint-plugin-react-hooks';
import typescript from 'typescript-eslint';

export default defineConfig(globalIgnores(['dist/', 'coverage/', 'playwright-report/', 'test-results/']), {
  files: ['**/*.{ts,tsx}'],
  extends: [javascript.configs.recommended, typescript.configs.recommended],
  plugins: { 'react-hooks': hooks },
  rules: {
    'react-hooks/rules-of-hooks': 'error',
    'react-hooks/exhaustive-deps': 'error',
  },
});
