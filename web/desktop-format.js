import {escapeHtml} from './common.js';

// Never accept markup, links or event attributes from the desktop agent.
const tags=new Set(['p','h1','h2','h3','h4','h5','h6','strong','em','s','code','pre',
  'blockquote','ul','ol','li','table','tr','th','td']);
export function renderDesktopText(format) {
  function render(item,depth=0) {
    if(typeof item==='string')return escapeHtml(item);
    if(!item || depth>110 || !Array.isArray(item.children))return '';
    const tag=item.tag;
    if(tag==='tool' || tag==='browser'){
      const lines=item.children.filter(s=>typeof s==='string' && s.trim()).map(escapeHtml);
      if(!lines.length)return '';
      if(tag==='tool')return lines.map(s=>'<div class="dc-tool">'+s+'</div>').join('');
      return '<div class="dc-browser"><div class="dc-browser-title">Computer use</div>'+
        lines.map(s=>'<div>'+s+'</div>').join('')+'</div>';
    }
    const parts=item.children.map(child=>render(child,depth+1));
    if(tag==='table'){
      const first=item.children[0];
      const header=first?.tag==='tr' && Array.isArray(first.children) && first.children.length && first.children.every(c=>c?.tag==='th');
      const head=header?'<thead>'+parts.shift()+'</thead>':'';
      return '<table>'+head+'<tbody>'+parts.join('')+'</tbody></table>';
    }
    const content=parts.join('');
    if(!tags.has(tag))return content;
    if(tag==='pre' && !content.startsWith('<code>'))return '<pre><code>'+content+'</code></pre>';
    return '<'+tag+'>'+content+'</'+tag+'>';
  }
  return Array.isArray(format)?format.map(item=>render(item)).join(''):null;
}
