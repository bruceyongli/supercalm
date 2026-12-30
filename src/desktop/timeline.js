import { issue } from './access.js';
import { key } from './view.js';

// The stable session handle owns both sources. Nothing here can select a
// conversation, establish an identity, change live state or enable a download.
export function desktopTimeline(db){
  db.exec(`CREATE TABLE IF NOT EXISTS desktop_catalog(
    device TEXT,handle TEXT,metadata TEXT NOT NULL,PRIMARY KEY(device,handle),
    FOREIGN KEY(device,handle) REFERENCES chats(device,handle) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS desktop_events(
    device TEXT,handle TEXT,event TEXT,at INTEGER NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL,
    PRIMARY KEY(device,handle,event),
    FOREIGN KEY(device,handle) REFERENCES chats(device,handle) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS desktop_event_order ON desktop_events(device,handle,at DESC);`);
  const owner=db.prepare('SELECT chat FROM chats WHERE device=? AND handle=?');
  const metadata=db.prepare('SELECT metadata FROM desktop_catalog WHERE device=? AND handle=?');
  const put=db.prepare('INSERT OR REPLACE INTO desktop_catalog VALUES(?,?,?)');
  const add=db.prepare('INSERT OR IGNORE INTO desktop_events VALUES(?,?,?,?,?,?)');
  const list=db.prepare(`SELECT at,kind,body AS text,event LIKE 'live:%' AS observed FROM desktop_events
    WHERE device=? AND handle=? AND (?='' OR instr(lower(body),?)>0)
    ORDER BY at DESC,rowid DESC LIMIT 51 OFFSET ?`);
  function check({device,handle,id}){
    if(!handle || !id || owner.get(device,handle)?.chat!==id)throw issue('Connect this conversation first.',403);
    return JSON.parse(metadata.get(device,handle)?.metadata || 'null');
  }
  return {
    check,
    page(body){
      const catalog=check(body);
      const term=String(body.query||'').trim().slice(0,256).toLowerCase();
      const offset=Number.isSafeInteger(body.offset) && body.offset>0?body.offset:0;
      const rows=list.all(body.device,body.handle,term,term,offset);
      return {catalog,events:rows.slice(0,50),more:rows.length>50};
    },
    sync(body,data){
      const prior=check(body);
      if(data?.unchanged)return;
      const {device,handle}=body,c=data?.catalog;
      if(!c || !Number.isSafeInteger(c.updated) || !Number.isSafeInteger(c.created) ||
        !Array.isArray(data.events) || data.events.length>5000)throw issue('Local ChatGPT history unavailable.',503);
      if(prior && prior.updated>c.updated)return;
      const catalog={title:String(c.title).slice(0,400),created:c.created,updated:c.updated,
        project:typeof c.project==='string'?c.project.slice(0,200):null,pages:data.pages,checked:Date.now()};
      db.exec('BEGIN IMMEDIATE');
      try{
        for(const {key,kind,text,at} of data.events){
          if(!['user','reply','progress','browser'].includes(kind) || typeof text!=='string' ||
             !text || text.length>200000 || !Number.isSafeInteger(at) || !/^[a-f0-9-]{36}$/i.test(key))continue;
          add.run(device,handle,'cache:'+key,at,kind,text);
        }
        put.run(device,handle,JSON.stringify(catalog));
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e;}
    },
    observe(device,handle,s){
      // Capture changing captions before ChatGPT folds the running turn.
      // The position distinguishes identical commands in different turns.
      for(let i=s.start;i<s.start+s.length;i++){
        const turn=s.turns[i];
        if(turn.role!=='assistant')continue;
        for(const [j,n] of (turn.format||[]).entries()){
          if(n?.tag!=='tool' && n?.tag!=='browser')continue;
          const text=n.children.filter(t=>typeof t==='string').join('\n').trim();
          if(text)add.run(device,handle,'live:'+key([s.turnBase+i,j,n.tag,text]),s.observedAt,n.tag,text);
        }
      }
    },
  };
}
