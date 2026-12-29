import { DatabaseSync } from 'node:sqlite';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';

// Read only turn metadata. The execution device owns this history. A controller
// can still have an older copy of the same thread after a project moves.
export function latestCodexRootTurn(home, thread) {
  const file = join(home, 'thread_history_1.sqlite');
  if (!lstatSync(file).isFile()) throw new Error('Invalid Codex history file');
  const db = new DatabaseSync(file, { readOnly: true, timeout: 25 });
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF');
    const hasRoot = db.prepare('PRAGMA table_info(thread_turns)').all()
      .some(column => column.name === 'root_turn_id');
    const columns = hasRoot ? 'root_turn_id' : 'NULL AS root_turn_id';
    const roots = hasRoot ? 'AND (root_turn_id IS NULL OR root_turn_id = turn_id)' : '';
    return db.prepare(`SELECT turn_id, ${columns}, status, started_at, completed_at, rollout_ordinal
      FROM thread_turns WHERE thread_id = ? ${roots}
      ORDER BY started_at DESC, rollout_ordinal DESC, turn_id DESC LIMIT 1`).get(thread) ?? null;
  } finally {
    db.close();
  }
}
