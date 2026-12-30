// ChatGPT's web view presents already-rendered text. An AXStaticText boundary
// can be a font change in the middle of a word, not a paragraph break.
function element(n, child) {
  const {role,tag,row}=n;
  if(role==='AXHeading')return 'h'+(/^[1-6]$/.test(row.AXValue)?row.AXValue:3);
  if(role==='AXList')return /\bOrderedList[- ]|\blist-decimal\b/.test(tag) || child.ordered?'ol':'ul';
  if(role==='AXListItem' || n.parent?.role==='AXList' || /\bListItem-/.test(tag))return 'li';
  if(role==='AXTable')return 'table';
  if(role==='AXRow')return 'tr';
  if(role==='AXCell')return /header/i.test(tag+' '+row.AXRoleDescription)?'th':'td';
  if(role==='AXBlockQuote' || row.AXRoleDescription==='blockquote' || /\bBlockquote-/.test(tag))return 'blockquote';
  if(/AXStrongStyleGroup|\bfont-(semi)?bold\b/.test(tag))return 'strong';
  if(/AXEmphasisStyleGroup|\bitalic\b/.test(tag))return 'em';
  if(/\bline-through\b/.test(tag))return 's';
  if(/\bchatgpt-code-scrollport\b|\bCodeBlock-/.test(tag))return 'pre';
  if(/AXCodeStyleGroup|\bInlineCode-/.test(tag))return 'code';
  if(/\bParagraph-|\bmarkdown-prose-text\b/.test(tag))return 'p';
}

function plain(item) {
  if(typeof item==='string')return item;
  const {tag,children}=item;
  if(tag==='tr')return children.map(plain).join('\t')+'\n';
  if(tag==='ul'||tag==='ol')return children.map((c,i)=>(tag==='ol'?(i+1)+'. ':'• ')+plain(c).trimEnd()).join('\n')+'\n';
  return children.map(plain).join('')+(/^(?:p|pre|blockquote|table|h[1-6])$/.test(tag)?'\n':'');
}

// macOS also lists a table's cells under columns and a header group.
// These become loose cells directly under the table, which HTML turns into
// a spurious final row. Keep every actual row, including repeated values.
function cleanTables(nodes) {
  let changed=false;
  for(const node of nodes) {
    if(!Array.isArray(node?.children))continue;
    if(node.tag==='table') {
      const cell=c=>c.tag==='td' || c.tag==='th';
      const rows=node.children.filter(c=>c.tag==='tr');
      if(rows.length && node.children.some(cell)){
        const seen=new Set(rows.flatMap(r=>r.children.filter(cell).map(plain)));
        const kept=node.children.filter(c=>!cell(c) || !seen.has(plain(c)));
        if(kept.length!==node.children.length){node.children=kept;changed=true;}
      }
    }
    if(cleanTables(node.children))changed=true;
  }
  return changed;
}

// Rebuild the same plain text used for search, copy and archive overlap.
export function repairReplyTables(message) {
  if(message.role!=='assistant' || !Array.isArray(message.format) || !cleanTables(message.format))return false;
  message.text=message.format.map(plain).join('').trim();
  return true;
}

// Only send structural names and visible text. Never forward raw HTML, class
// attributes, document URLs or the rest of the accessibility tree.
export function formattedReply(parts, heading) {
  const root=[], groups=new Map();
  for(const n of parts) {
    const path=[];
    let skip=false;
    for(let p=n.parent;p && p!==heading.parent && p.index>heading.index;p=p.parent) {
      if(/(?:^| )(?:sr-only|ActionBar-)/.test(p.tag)){skip=true;break;}
      path.push(p);
    }
    if(skip)continue;
    let list=root;
    for(let j=path.length-1;j>=0;j--){
      const parent=path[j], tag=element(parent,path[j-1] || n);
      if(!tag)continue;
      let group=groups.get(parent);
      if(!group){
        group={tag,children:[]};
        groups.set(parent,group);
        list.push(group);
      }
      list=group.children;
    }
    const raw=n.row.AXValue;
    const text=n.role==='AXStaticText' && typeof raw==='string'?raw:n.label;
    if(list===root && root.length && typeof root.at(-1)==='string')root.push('\n');
    list.push(text);
  }
  if(!groups.size)return null;
  cleanTables(root);
  return {text:root.map(plain).join('').trim(),format:root};
}
