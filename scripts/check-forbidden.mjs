#!/usr/bin/env node
// Verifica que ningún archivo versionado contenga términos prohibidos (ver docs/agents/RULES.md).
// Los términos están en base64 para que este archivo no los contenga en claro.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ENCODED = [
  'Y2xhdWRl',
  'YW50aHJvcGlj',
  'YmVwc2E=',
  'ZGluZWxjbw==',
  'dGVrbw==',
  'cHJvZHVjdG9zLWRpZ2l0YWxlcw==',
  'Y28tYXV0aG9yZWQtYnk=',
];
const terms = ENCODED.map((value) => Buffer.from(value, 'base64').toString('utf8'));
const pattern = new RegExp(terms.join('|'), 'i');

if (process.argv.includes('--list')) {
  console.log(terms.join('\n'));
  process.exit(0);
}

const root = process.argv[2] ?? '.';
// eslint-disable-next-line sonarjs/no-os-command-from-path -- herramienta de CLI de desarrollo/CI (git): se resuelve por PATH a propósito (runner o equipo del dev), no se ejecuta entrada externa
const files = execFileSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z'], {
  encoding: 'utf8',
})
  .split('\0')
  .filter(Boolean);

let failures = 0;
for (const file of files) {
  let content;
  try {
    content = readFileSync(`${root}/${file}`, 'utf8');
  } catch {
    continue;
  }
  if (content.includes('\0')) continue;
  content.split('\n').forEach((line, index) => {
    if (pattern.test(line)) {
      failures += 1;
      console.error(`${file}:${index + 1}: término prohibido`);
    }
  });
}
if (failures > 0) {
  console.error(`\n${failures} coincidencia(s). Corregir antes de commitear.`);
  process.exit(1);
}
console.log(`OK: ${files.length} archivos sin términos prohibidos.`);
