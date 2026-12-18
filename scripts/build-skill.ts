// Writes skill/AGENTS.md, the same text as skill/SKILL.md as a section an AGENTS.md can include.
// Run: node scripts/build-skill.ts   (test/install.test.ts checks it is up to date)
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function agentsSection(skill: string): string {
  const body = skill.replace(/^---\n[\s\S]*?\n---\n+/, '');
  // one heading level down, so the text sits under the AGENTS.md title
  return '<!-- Generated from skill/SKILL.md by scripts/build-skill.ts. Paste this section into an AGENTS.md. -->\n\n' + body.replace(/^(#+) /gm, '#$1 ');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  writeFileSync(root + 'skill/AGENTS.md', agentsSection(readFileSync(root + 'skill/SKILL.md', 'utf8')));
  console.log('skill/AGENTS.md: ok');
}
