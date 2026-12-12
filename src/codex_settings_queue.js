import { serializeAgentInput } from './agent_submit.js';
import { applyLiveSettings, modelCommand, settingsFrame, sameSettings } from './codex_live_settings.js';

// One latest operator intent per session. Bind it to the original terminal
// generation; after a crash in dispatch, observe the result but never replay keys.
export function createCodexSettingsQueue({db, session, identify, screen, type, enter, revision, available, commit, changed}) {
  db.exec(`CREATE TABLE IF NOT EXISTS codex_settings_intents (
    sid TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, pane TEXT NOT NULL,
    model TEXT NOT NULL, effort TEXT NOT NULL, state TEXT NOT NULL, error TEXT)`);
  const rows = new Map(db.prepare('SELECT * FROM codex_settings_intents').all().map(r=>[r.sid,r]));
  const put = db.prepare('INSERT OR REPLACE INTO codex_settings_intents VALUES (?,?,?,?,?,?)');
  const del = db.prepare('DELETE FROM codex_settings_intents WHERE sid=?');
  const inflight = new Set();
  const reasons = new Map();
  const save = (r,state,error=null) => {
    put.run(r.sid,r.pane,r.model,r.effort,state,error);
    rows.set(r.sid,{...r,state,error});
  };
  const remove = sid => {del.run(sid); rows.delete(sid); reasons.delete(sid);};
  const fail = (r,message) => {save(r,'failed',message); changed(); return 'failed';};
  const advance = async (s,r,id) => {
    if (!id || id.key !== r.pane) return fail(r,'The original Codex terminal changed. No setting was sent to its replacement.');
    if (!available(s)) return 'queued';
    const stamp = revision(s.tmux);
    const io = {screen:()=>screen(id.target), start:()=>save(r,'sending'), type:text=>type(id.target,text), enter:()=>enter(id.target),
      wait:reason=>reasons.set(s.id,reason), unchanged:()=>stamp===revision(s.tmux) && available(s)};
    let result;
    try {
      result = r.state === 'sending' ? (sameSettings(settingsFrame(await io.screen()),r) ? 'confirmed':'unconfirmed') : await applyLiveSettings(r,io);
    } catch {
      // A failed observation before dispatch is safe to retry. After dispatch
      // the next pass is read-only, including after a service restart.
      return 'queued';
    }
    if (result === 'waiting') return 'queued';
    if (result === 'unavailable') {
      save(r,'unavailable','This running Codex does not offer '+r.model+'. Its current model and conversation were kept.');
      changed(); return 'failed';
    }
    if (result === 'unknown-screen') return fail(r,'No settings command was sent: the Codex input and model/effort status line are not visible. Close any open menu, or enable Model with reasoning in /statusline, then retry.');
    if (result !== 'confirmed') return fail(r,'Codex did not confirm this change. Check the terminal before retrying; it was not restarted.');
    db.exec('BEGIN');
    try { commit(r.sid,{model:r.model,effort:r.effort}); del.run(r.sid); db.exec('COMMIT'); }
    catch(e){ db.exec('ROLLBACK'); throw e; }
    rows.delete(r.sid); reasons.delete(r.sid); changed(); return 'live';
  };
  return {
    get(sid) { const r=rows.get(sid); return r ? {model:r.model,effort:r.effort,state:r.state,error:r.error,reason:r.state==='waiting'?reasons.get(sid)||null:null} : null; },
    async reopen(s, target, replace) {
      return serializeAgentInput(s.tmux,async()=>{
        const r=rows.get(s.id), stamp=revision(s.tmux);
        if (r?.state!=='unavailable' || r.model!==target.model || r.effort!==target.effort || !available(s))
          throw Object.assign(Error('This selection is no longer awaiting a Codex upgrade.'),{status:409});
        const guard=async()=>{
          const id=await identify(s.tmux);
          if (!id || id.key!==r.pane || rows.get(s.id)!==r || stamp!==revision(s.tmux) || !settingsFrame(await screen(id.target)).ready)
            throw Object.assign(Error('The original terminal is busy, changed, or has a draft. Nothing was restarted.'),{status:409});
        };
        await guard();
        const result=await replace({model:r.model,effort:r.effort},guard);
        remove(s.id); changed(); return result;
      });
    },
    async request(s,target) {
      modelCommand(target);
      return serializeAgentInput(s.tmux, async()=>{
        const id=await identify(s.tmux);
        if (!id || !available(s)) throw Object.assign(Error('The session is changing or its Codex terminal cannot be verified.'),{status:409});
        const r={sid:s.id,pane:id.key,...target,state:'waiting'};
        save(r,'waiting');
        return advance(s,r,id);
      });
    },
    cancel(s) { return serializeAgentInput(s.tmux,()=>{remove(s.id); changed();}); },
    tick() {
      for (const [sid,r] of rows) {
        const s=session(sid);
        if (!s) { remove(sid); continue; }
        if (['failed','unavailable'].includes(r.state) || inflight.has(sid)) continue;
        if (s.status==='exited' || s.execution_dormant) {
          fail(r,'The original session has stopped. This change was not applied to another terminal.'); continue;
        }
        if (!available(s)) continue;
        inflight.add(sid);
        serializeAgentInput(s.tmux, async()=>{
          if (rows.get(sid)!==r || !available(s)) return;
          await advance(s,r,await identify(s.tmux));
        }).catch(()=>{}).finally(()=>inflight.delete(sid));
      }
    }
  };
}
