// The frontend package owns both formatter dependencies.
import svelte from './frontend/node_modules/prettier-plugin-svelte/plugin.js'

export default {
  semi: false,
  singleQuote: true,
  printWidth: 120,
  plugins: [svelte],
  overrides: [{ files: '*.svelte', options: { parser: 'svelte' } }],
}
