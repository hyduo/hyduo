// The Privy bundle: one IIFE file the page loads only on demand
// (web/wallet.js loads it when someone presses Connect wallet, or signed in before on this browser).
import { build } from 'esbuild';
await build({
  entryPoints: ['entry.jsx'], bundle: true, minify: true, format: 'iife', target: 'es2020', outfile: '../web/vendor/privy.js',
  jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' }, legalComments: 'none', logLevel: 'warning',
});

// no blur at all: every CSS `filter: blur(…)` / `backdrop-filter: blur(…)` in the bundle — Privy's backdrop and the
// WalletConnect (AppKit) modal's shadow-DOM styles — becomes `none`. JS calls like element.blur() are untouched (no colon before them).
import { readFileSync, writeFileSync } from 'node:fs';
const out = '../web/vendor/privy.js';
const src = readFileSync(out, 'utf8');
const res = src.replace(/((?:-webkit-)?(?:backdrop-)?filter)\s*:\s*blur\([^)]*\)/g, '$1: none');
writeFileSync(out, res);
console.log('blur rules removed:', (src.match(/(?:backdrop-)?filter\s*:\s*blur\(/g) || []).length);
