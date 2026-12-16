// The Dbackup line's rules. Run with bun to write dbackup-pve.json.
import { fileURLToPath } from 'node:url';
import { check, writeResult } from '../../../../.agents/skills/tinycharts/build/check-lib.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
export const SLOTS = 3;

export const result = check({
  mmd: HERE + 'dbackup-pve.mmd',
  init: { corrupt: false, verified: false, tenants: 0 },
  guard: { 'integrity fine': v => v.verified },
  effect: {
    'a corrupted chunk': v => ({ ...v, corrupt: true }),
    'repair it': v => ({ ...v, corrupt: false }),
    'look': v => ({ ...v, verified: !v.corrupt }),
    'restore it': v => ({ ...v, tenants: v.tenants + 1 }),
    'retire it': v => ({ ...v, tenants: 0 }),
  },
  rules: [
    { rule: 'No unverified backup on the shelf', says: 'A package that failed the integrity check never lands in the repository.', holds: s => s.at !== 'store' || s.verified },
    { rule: 'No unverified restore', says: `The restored VM comes from a verified package. At most ${SLOTS} VMs share one repository.`, holds: s => s.at !== 'online' || (s.verified && s.tenants <= SLOTS) },
  ],
  mutants: { 'integrity fine': true },
});

if (process.argv[1] === fileURLToPath(import.meta.url)) writeResult(HERE + 'dbackup-pve.json', result);
