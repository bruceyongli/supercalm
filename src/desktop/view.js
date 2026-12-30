// Translate the accessibility tree into semantic targets. Text from a chat
// must never turn into a control, a network destination or a local path.
import { createHash } from 'node:crypto';
import { formattedReply } from './transcript.js';

export const key = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32);
const conversation = /^\/(?:g\/[\w-]+\/)?c\/([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})\/?$/i;
export function chatId(value) {
  if (typeof value!=='string' || !/^https:\/\/chatgpt\.com\//i.test(value) || /[\\\s%]|\/\./.test(value)) return null;
  const path = value.split(/[?#]/)[0].slice('https://chatgpt.com'.length);
  return conversation.exec(path)?.[1].toLowerCase() || null;
}
export const chatUrl = id => 'https://chatgpt.com/c/'+id;

const one = entries => entries.length===1 ? entries[0] : null;
const label = row => [row.AXTitle,row.AXDescription,row.AXValue,row.AXHelp,row.AXPlaceholderValue]
  .find(v=>typeof v==='string' && v.trim())?.trim() || '';
const selected = row => row.AXSelected===true || ['page','true',true,1].includes(row.AXCurrent) ||
  /(?:^|\s)(?:selected|active|bg-token-sidebar-surface-tertiary)(?:\s|$)/.test(row.AXDOMClassList);
const button = /^AX(?:Button|MenuButton|PopUpButton|RadioButton|CheckBox|Tab|DisclosureTriangle)$/;
const user = /^(?:You said|You|你说|您说)[:：]?$/i;
const assistant = /^(?:ChatGPT said|ChatGPT|Assistant|ChatGPT 说)[:：]?$/i;
const model = /^(?:select chatgpt model$|default$|(?:switch |choose |select )?model(?: selector| picker| switcher)?\b|(?:chatgpt |gpt-?\d[.\d-]*\s*)?(?:auto|instant|thinking|pro)\b|(?:chatgpt|gpt)[ -]?\d|o[134]\b|切换模型|模型|思考|自动|即时)/i;
const effort = /^(?:(?:thinking time|reasoning effort|effort)\b|(?:light|standard|extended|heavy|low|medium|high|extra high)(?: thinking)?$|思考时间|标准|扩展)/i;

function fileControl(n) {
  const url=n.row.AXURL || '';
  const sandbox=/^sandbox:\/mnt\/data\/([^/?#]+)$/.exec(url);
  const internal=/^https:\/\/chatgpt\.com\/(?:backend-api\/files\/|backend-api\/estuary\/content[?])/.test(url);
  const download = /^(?:download(?: file)?|下载)\s*[:：]?\s*/i;
  if (!sandbox && !internal && !(button.test(n.role) && download.test(n.label) && !url)) return;
  let name = n.label.replace(download,'');
  if (sandbox) { try { name=decodeURIComponent(sandbox[1]); } catch { return; } }
  if (!/^[^. /\\:\x00-\x1f][^/\\:\x00-\x1f]{0,225}\.[\w]{1,12}$/u.test(name)) return;
  return name;
}

const norm=s=>s.replace(/\s+/g,' ').trim();
const isUser=n=>user.test(n.label);
const isTurn=n=>n.role==='AXHeading' && (isUser(n) || assistant.test(n.label)) && /(?:^| )sr-only(?: |$)/.test(n.tag);
const projectNew=/^New chat in (.+)$/i;
const preview=/^Open preview of (.+)$/i;
const fileName=/^[^. /\\:\x00-\x1f][^/\\:\x00-\x1f]{0,225}\.[\w]{1,12}$/u;

function transcript(nodes,composer) {
  const messages=[],files=[];
  let current, first, older=false;
  for (const n of nodes) {
    if (!n.turn || n.nav || n.menu || n.footer || n.index>=composer?.index) continue;
    if (isTurn(n)) {
      first ||= n;
      current={role:isUser(n)?'user':'assistant',heading:n,parts:[],files:[],buttons:[]};
      messages.push(current);
      continue;
    }
    if (!current) {
      if (/^Loading older messages/i.test(n.label)) older=true;
      continue;
    }
    if(current.role==='assistant' && n.role==='AXButton' && !n.inControl && n.label && n.activity?.kind==='tool')
      current.buttons.push(n);
    if(n.role==='AXListMarker' && n.parent)n.parent.ordered=/^\d+[.)]/.test(n.label);
    if (n.role==='AXStaticText' && !n.inControl && !isTurn(n.parent) && (n.label || n.row.AXValue))current.parts.push(n);
    if (!n.inControl && n.label && (n.role==='AXLink' || /\bInlineMentionFocusRing-/.test(n.tag)))current.parts.push(n);
    if (!n.control || n.inControl) continue;
    let name=fileControl(n);
    // The Mac app puts the preview, filename and download button next to one
    // another. Never infer a download from free text in a response.
    if (n.role==='AXButton' && n.label==='Download file' && !n.row.AXURL) {
      const back=nodes[n.index-2], text=nodes[n.index-1];
      if (back?.parent===n.parent && back?.role==='AXButton' && text?.parent===n.parent &&
          text.role==='AXStaticText' && preview.exec(back.label)?.[1]===text.label && fileName.test(text.label)) name=text.label;
    }
    if (name) current.files.push({name,index:n.index,downloadable:n.enabled});
    else if (n.role==='AXPopUpButton' && current.role==='user' && fileName.test(n.label))
      current.files.push({name:n.label,index:n.index,preview:true,
        downloadable:/\.(?:png|jpe?g|gif|webp|heic)$/i.test(n.label) && n.enabled});
  }
  const turns=[];
  for (const m of messages) {
    if (!m.parts.length && !m.files.length && !m.buttons.length) continue;
    const rich=m.role==='assistant' && formattedReply(m.parts,m.heading,m.buttons);
    // Keep the legacy user-turn text stable for verified identity anchors.
    const text=rich?.text || m.parts.map(n=>n.label).filter(Boolean).join('\n') || m.files.map(f=>f.name).join('\n');
    if(!text)continue;
    const message=turns.length;
    turns.push({role:m.role,text,...(rich?.text?{format:rich.format}:{})});
    for (const [position,f] of m.files.entries()) {
      // Two answers may use the same output name, even for different bytes.
      files.push({...f,message,id:key([message,m.role,text,position,f.name])});
    }
  }
  return {first,older,files,messages:turns};
}

// Only an app document, a selected navigation link or a private "Copy link"
// receipt may bind a URL. Sidebar buttons are navigation, never identity.
export function decode(shot) {
  const nodes=[];
  for (const [index,row] of shot.rows.entries()) {
    const p=nodes[row.parent], role=row.AXRole, name=label(row);
    const tag=[row.AXSubrole,row.AXDOMIdentifier,row.AXIdentifier,row.AXDOMClassList].filter(Boolean).join(' ');
    const nav=p?.nav || /(?:^| )(?:AXLandmarkNavigation|app-shell-sidebar|sidebar-navigation|history-sidebar)(?: |$)/.test(tag);
    const menu=p?.menu || role==='AXMenu' || role==='AXMenuItem';
    const footer=p?.footer || /(?:^| )(?:footer-|ComposerLayoutBody-)/.test(tag);
    const turn=!footer && (p?.turn || /(?:^| )(?:thread-scroll-container|AXDocumentArticle|conversation-turn|user-message-bubble|assistant-message|markdown)(?: |$)/.test(tag));
    const control=button.test(role) || role==='AXLink' || role==='AXMenuItem';
    const n={index,row,role,tag,nav,turn,menu,control,footer,label:name,enabled:row.AXEnabled!==false,
      inControl:p?.control || p?.inControl,selected:selected(row),parent:p,parts:[],
      project:p?.project || (role==='AXList' && /^Chats in (.+)$/.exec(name)?.[1])};
    if(turn && role==='AXGroup' && /(?:^| )(chatgpt-dil-tool-group|group\/browser-card)(?: |$)/.test(tag))
      n.activity={kind:tag.includes('group/browser-card')?'browser':'tool'};
    else n.activity=p?.activity;
    if (role==='AXStaticText' && name) {
      for(let owner=p;owner;owner=owner.parent)if(owner.control){owner.parts.push(name);break;}
    }
    nodes.push(n);
  }
  const outside=nodes.filter(n=>!n.turn && !n.menu && !n.inControl);
  const buttons=outside.filter(n=>!n.nav && button.test(n.role));
  const find=rx=>one(buttons.filter(n=>rx.test(n.label)));
  const documents=nodes.filter(n=>n.role==='AXWebArea' || n.role==='AXWindow');
  const docs=[...new Set(documents.flatMap(n=>[n.row.AXURL,n.row.AXDocument]).filter(Boolean))];
  const desktop=docs.some(d=>d==='app://-/index.html' || d==='app://-/');
  const chats=[],projects=[];
  for(const n of nodes) {
    if (!n.nav || n.turn || !n.control || !n.label) continue;
    if (n.role==='AXLink' && !n.inControl) {
      const id=chatId(n.row.AXURL);
      if (id) chats.push({id,title:n.label,index:n.index,selected:n.selected});
      const project=/^https:\/\/chatgpt\.com\/g\/(g-[\w-]+)\/project\/?$/.exec(n.row.AXURL)?.[1];
      if (project) projects.push({id:project,title:n.label,index:n.index,selected:n.selected || docs.includes(n.row.AXURL)});
    }
    if (!desktop || n.role!=='AXButton') continue;
    const title=projectNew.exec(n.label)?.[1];
    if (title && (n.parent?.label===title || (n.parent?.role==='AXGroup' && n.parent.parent?.label===title))) projects.push({id:'project-'+key(title),title,index:n.index,direct:true});
    if (!n.inControl && n.tag.split(' ').includes('sidebar-item') && n.tag.includes('app-action-sidebar-thread-selected')) {
      const id='row-'+key([n.project || '',n.label]);
      chats.push({id,title:n.label,index:n.index,project:n.project});
    }
  }
  const ids=[...new Set([...docs.map(chatId),...chats.filter(c=>c.selected).map(c=>c.id)].filter(Boolean))];
  const active=one(ids);
  const heading=one(buttons.filter(n=>n.role==='AXPopUpButton' && n.tag.includes('text-conversation-title')));
  const title=chats.find(c=>c.id===active)?.title || documents.filter(n=>n.role==='AXWebArea')
    .map(n=>n.label.replace(/^ChatGPT [-–—] | [-–—] ChatGPT$/i,'')).find(t=>t && !/^ChatGPT$/i.test(t)) || '';
  const projectPicker=find(/^Change project: /i);
  const project=one(projects.filter(p=>p.selected || projectPicker?.label==='Change project: '+p.title));
  const composer=one(outside.filter(n=>!n.nav && /^AX(?:TextArea|TextField)$/.test(n.role) &&
    /prompt-textarea|ProseMirror|chat-input|composer|Ask anything|Message ChatGPT|Send a message|询问任何问题|有问题，尽管问/i.test(
      [n.tag,n.row.AXDescription,n.row.AXPlaceholderValue,n.row.AXTitle].join(' '))));
  const raw=String(composer?.row.AXValue??'');
  const value=composer?.tag.includes('ProseMirror') && raw==='\n'?'':raw;
  const send=find(/^(?:send(?: message| prompt)?|提交|发送(?:消息)?)$/i);
  const stop=find(/^(?:stop(?: generating| response| streaming| working)?|停止(?:生成|回答)?)$/i);
  const bottom=find(/^(?:Scroll to bottom|Jump to latest|滚动到底部)$/i);
  const newChat=one(outside.filter(n=>n.control && /^(?:new chat(?: outside a project)?|新聊天|新对话)$/i.test(n.label)));
  const items=nodes.filter(n=>n.role==='AXMenuItem' && !n.turn && !n.nav && n.enabled);
  const item=label=>one(items.filter(n=>n.label===label));
  const settings={model:find(model), effort:find(effort)};
  const picker=settings.model;
  if(picker) {
    const label=norm(picker.parts.join(' ') || item('Select model')?.parts.join(' ') || picker.label);
    const split=/^(.+?) (Extra High|High|Medium|Low|Light|Standard|Extended|Heavy|Pro|Instant|Thinking)$/i.exec(label);
    settings.model={...picker,label:split?.[1] || label};
    if (split && !settings.effort) settings.effort={...picker,label:split[2],shared:true};
  }
  const power=nodes.map(n=>!n.turn && n.role==='AXStaticText' && /^([^,]+), (\d+) of (\d+)\./.exec(n.label)).find(Boolean);
  const choices=items.filter(n=>n.label!=='Select model' && (model.test(n.label) || effort.test(n.label)))
    .map(n=>({...n,setting:effort.test(n.label)?'effort':'model'}));
  const content=transcript(nodes,composer);
  const image=one(nodes.filter(n=>n.row.AXSubrole==='AXApplicationDialog' && n.label==='Image preview'));
  const viewer=image?{close:find(/^Close viewer$/),download:find(/^Download$/),file:find(/^File actions for /)?.label.slice(17)}:null;
  const status=stop?'working':composer?.enabled?'ready':'unknown';
  return {shot,active,title,heading,viewer,desktop,project,projects,chats,composer,value,send,stop,bottom,newChat,status,
    settings,choices,items,copy:item('Copy link'),projectInMenu:items.find(n=>n.label.startsWith('Remove from '))?.label.slice(12),
    modelMenu:item('Select model'),fast:item('Fast'),power:item('Power'),powerLevel:power?Number(power[2]):null,
    powerMax:power?Number(power[3]):null,...content,conflict:ids.length>1 || !!(heading && heading.label!==title)};
}
