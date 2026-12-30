// Hold selected files in the tab until the user sends. Only confirmed paths
// returned by this conversation's Mac are included in the outgoing text.
export function desktopAttachments(shell,signal,call,changed) {
  const picker=shell.querySelector('#file-input'),tray=shell.querySelector('#attachments');
  const files=[];
  let sending=false;
  const note=document.createElement('small');
  note.className='dc-attachment-note';
  function paint(message=''){
    tray.replaceChildren();
    tray.hidden=!files.length && !message;
    for(const entry of files){
      const chip=document.createElement('span');
      chip.className='attachment-chip';
      const name=document.createElement('span');
      name.className='asset-card-name';
      name.textContent=entry.file.name;
      const remove=document.createElement('button');
      remove.type='button';
      remove.textContent='×';
      remove.setAttribute('aria-label','Remove '+entry.file.name);
      remove.disabled=sending || picker.disabled;
      remove.onclick=()=>{files.splice(files.indexOf(entry),1);paint();changed();};
      chip.append(name,remove);
      tray.append(chip);
    }
    note.textContent=message || 'Send saves files on the Mac and shares their paths. ChatGPT needs local folder access.';
    tray.append(note);
  }
  function add(list){
    if(sending || picker.disabled)return;
    const next=Array.from(list);
    if(next.length+files.length>8 || next.some(f=>!f.size || f.size>10*1024**2 || /^[. ]|[\\/:\x00-\x1f]| $/.test(f.name)))
      return paint('Choose up to 8 nonempty files, each up to 10 MB, with regular file names.');
    files.push(...next.map(file=>({file})));
    paint();changed();
  }
  picker.onchange=()=>{add(picker.files);picker.value='';};
  shell.querySelector('#reply').addEventListener('paste',e=>{
    if(e.clipboardData?.files.length){e.preventDefault();add(e.clipboardData.files);}
  },{signal});
  shell.addEventListener('dragover',e=>{if(e.dataTransfer?.types.includes('Files'))e.preventDefault();},{signal});
  shell.addEventListener('drop',e=>{
    if(e.dataTransfer?.files.length){e.preventDefault();add(e.dataTransfer.files);}
  },{signal});
  return {
    get count(){return files.length;},
    reset(){files.length=0;paint();},
    async prepare(text){
      if(!files.length)return text;
      sending=true;
      try {
        for(const [i,entry] of files.entries()){
          if(entry.path)continue;
          paint('Saving file '+(i+1)+' of '+files.length+' on the Mac…');
          const data=await new Promise((resolve,reject)=>{
            const reader=new FileReader();
            reader.onload=()=>resolve(reader.result.split(',')[1]);
            reader.onerror=()=>reject(Error('Cannot read this attachment.'));
            reader.readAsDataURL(entry.file);
          });
          const {upload}=await call('upload',{name:entry.file.name,data});
          entry.path=upload.path;
        }
        return [text.trim(),'Files on this Mac:',...files.map(f=>f.path)].filter(Boolean).join('\n');
      } finally {sending=false;paint();}
    },
  };
}
