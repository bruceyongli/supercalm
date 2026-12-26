// The model only writes prose. Mutations require a separate, exact owner confirmation.
export function assistantIntent(input, pending = '') {
  const value = input.trim().toLowerCase().replace(/[.!。！,，、]+$/g, '').replace(/\s+/g, ' ');
  if (/[?？]/.test(value)) return '';
  if (/^(end (the )?(call|conversation)|goodbye|结束对话|结束通话|挂断|再见)$/.test(value)) return 'end';
  if (/^(mute( the)?( mic)?|pause|stop listening|暂停|静音|关闭麦克风|先停一下)$/.test(value)) return 'pause';
  if (/^(cancel|cancel that|never mind|don't send|取消|算了|不发了|不要发|先不发)$/.test(value)) return 'cancel';
  if (pending === 'send' && /^(confirm send|confirm and send|yes,? send it|确认发送|确认发给代理|确定发送)$/.test(value)) return 'confirm';
  if (pending === 'dismiss' && /^(confirm dismiss|confirm dismissal|确认忽略|确认移除|确认dismiss|确认 dismiss)$/.test(value)) return 'confirm';
  if (/^(next( topic| update| one)?|skip( this)?|move on|later|下一个(话题|项目)?|下一条|换一个|跳过|稍后再说)$/.test(value)) return 'next';
  if (/^(please )?(dismiss( this)?( report| update| one)?|忽略(这个|这条|本条)?(报告|消息)?|移除这条)$/.test(value)) return 'dismiss';
  if (/^(?:不要|先不|别|不想|不用|不需要)|(?:不要|别|不需要)(?:发|转|给|让|告诉)/.test(value)) return '';
  if (pending === 'send' && /^(?:revise|rewrite|change|make it|add|remove|改|加上|再加|补充|删掉|去掉|缩短|重写)/.test(value)) return 'draft';
  if (/^(?:please )?(?:draft|prepare|write|create|send|tell|ask|forward|turn this into)\b.*\b(?:prompt|instructions?|agent|codex|claude|feedback|this|it)\b/.test(value)
    || /^(?:send|发送|发给他|发给它|整理成指令|生成指令)$/.test(value)
    || /(?:发给|告诉|转给|交给|让|给)\s*(?:这个|那个|当前的?)?(?:agent|codex|claude|代理|助手|执行器)/.test(value)
    || /(?:整理|转化|转|写|生成|变|做)成?.{0,12}(?:prompt|提示词|指令)/.test(value)) return 'draft';
  return '';
}
