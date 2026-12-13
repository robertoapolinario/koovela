// Runner self-hosted da dev-hml-01 (REQ-FND-096): só jobs de workflows disparados por push na main ou por
// workflow_dispatch podem usá-lo. Qualquer outro gatilho (pull_request, pull_request_target, schedule,
// issue_comment, push em outra branch…) num workflow com `runs-on` self-hosted é erro.
import type { Issue } from './rules.ts';

const SELF_HOSTED = /^\s*runs-on:.*\b(self-hosted|dev-hml-01)\b/;

/** Gatilhos do bloco `on:` (mapa ou lista em linha) e as branches do `push`. */
function triggers(lines: string[]): { names: string[]; pushBranches: string[] | null; line: number } {
  const start = lines.findIndex((l) => /^(on|'on'|"on"):/.test(l));
  if (start < 0) return { names: [], pushBranches: null, line: 1 };
  const inline = lines[start]!.replace(/^[^:]+:\s*/, '').trim();
  if (inline) {
    const names = inline.replace(/[[\]]/g, '').split(',').map((s) => s.trim()).filter(Boolean);
    return { names, pushBranches: names.includes('push') ? [] : null, line: start + 1 };
  }
  const names: string[] = [];
  let pushBranches: string[] | null = null;
  let current = '';
  let inBranches = false;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^\S/.test(l)) break;
    const key = /^ {2}([\w-]+):/.exec(l);
    if (key) {
      current = key[1]!;
      names.push(current);
      inBranches = false;
      if (current === 'push') pushBranches = [];
      continue;
    }
    if (current !== 'push') continue;
    const br = /^ {4}branches:\s*(.*)$/.exec(l);
    if (br) {
      const rest = br[1]!.trim();
      if (rest) pushBranches!.push(...rest.replace(/[[\]]/g, '').split(',').map((s) => s.trim().replace(/['"]/g, '')).filter(Boolean));
      inBranches = !rest;
      continue;
    }
    if (/^ {4}\S/.test(l)) {
      inBranches = false;
      pushBranches!.push(`<${l.trim().split(':')[0]}>`); // tags, paths…: não é "só push na main"
      continue;
    }
    const item = inBranches ? /^ {6}-\s*(.+)$/.exec(l) : null;
    if (item) pushBranches!.push(item[1]!.trim().replace(/['"]/g, ''));
  }
  return { names, pushBranches, line: start + 1 };
}

export function checkRunnerPolicy(file: string, text: string): Issue[] {
  const lines = text.split('\n');
  const uses = lines.findIndex((l) => SELF_HOSTED.test(l));
  if (uses < 0) return [];
  const { names, pushBranches, line } = triggers(lines);
  const out: Issue[] = [];
  for (const n of names) {
    if (n === 'workflow_dispatch') continue;
    if (n === 'push' && pushBranches && pushBranches.length === 1 && pushBranches[0] === 'main') continue;
    out.push({
      file,
      line,
      message: `runner self-hosted (linha ${uses + 1}) só em push na main ou workflow_dispatch; gatilho proibido: ${n}${n === 'push' ? ` (${(pushBranches ?? []).join(', ') || 'todas as branches'})` : ''} (REQ-FND-096)`,
    });
  }
  return out;
}
