import { reportNavigation, voiceControlReply, isVoiceInformationQuestion } from './voice-turn.js';

function normalize(input) {
  return input.trim().replace(/^(?:hey\s+)?super[ -]?calm[,，\s]*/i, '').replace(/\s+/g, ' ')
    .toLowerCase().replace(/[’‘]/g, "'").replace(/[.…!。！,，、]+$/g, '').trim();
}

// These utterances belong to the review UI. Never pass them to the coding
// agent, including when Omni suggests them as the body of a draft.
function reviewControl(input, pending = '') {
  const value = normalize(input);
  if (!value) return '';
  // A pause after an address or a connective is not a decision. Leave
  // complete requests, even ones that begin with the same words, alone.
  if (/^(?:[\p{L}]{1,8}[,，]\s*|小进\s*)?(?:那|那么|然后|所以|接下来|嗯|呃|那个)?(?:我们|咱们|我想|我们来|我们就|我觉得|我想让你|我想说)$|^(?:um|uh|well|so|actually|and then|(?:so |then )?(?:we|we should|let's|i want to|can you|could you))$/u.test(value)) return 'incomplete';
  const question = /[?？]/.test(value);
  const words = value.replace(/[?？]$/, '').replace(/[,，、。.!！;；:：]+/g, ' ').replace(/\s+/g, ' ').trim();
  const command = words
    .replace(/^(?:(?:okay|ok|actually|no|well|thanks|thank you|please|just|so|then|go ahead and|let's|we'll|we will|we can|i'll|i will|can you|could you|would you|can we|nothing (?:else )?(?:(?:is )?needed|to do)|no (?:further )?action (?:is )?(?:needed|required)|that's all|looks good) )+/, '')
    .replace(/ (?:please|thanks|thank you)$/, '');
  const zh = words.replace(/\s/g, '').replace(/^(?:(?:嗯|好的?|那就|那么|其实|还是|算了|请|帮我|我们|不用处理了|不需要处理了|没什么要做的了|直接|先|把))+/u, '');
  if (/^(?:don't|do not|never) (?:discard|cancel|delete)(?: (?:it|this|that|this one|(?:(?:the|this|that|my) )?(?:draft|prompt|message|report)))?$/.test(command)
    || /^(?:别|不要|先别)(?:取消|丢弃|删除|删掉)(?:(?:这条|这个)?(?:草稿|指令|报告))?$/.test(zh)) return 'clarify';
  if (/^(?:cancel|discard|drop|forget|scratch)(?: (?:it|this|that|this one|that one|(?:(?:the|this|that|my|current|the current) )?(?:prompt|draft|message|instruction|dismissal|action|request)))?$/.test(command)
    || /^(?:don't|do not|never) (?:send|dismiss)(?: (?:it|this|that|this one|this report|the report))?$/.test(command)
    || /^(?:(?:丢弃|放弃|取消|撤销)(?:这条|这个|当前的?)?(?:草稿|指令|提示词|发送|忽略|操作)?|(?:删除|删掉)(?:这条|这个)?草稿|(?:这条|这个)?草稿(?:丢弃|删掉|取消)|(?:先别|不要|别)(?:发送|忽略|移除)(?:了|这条|这个报告)?)吧?$/.test(zh)) {
    if (question || (pending === 'send' && /dismiss|忽略|移除/.test(words))
      || (pending === 'dismiss' && /draft|message|prompt|send|草稿|提示词|发送/.test(words))) return 'clarify';
    return 'cancel';
  }
  if (/^(?:dismiss(?: (?:it|this|that|this one|that one))?|(?:dismiss|discard|remove|clear) (?:(?:this|that|the|current|the current) )?(?:report|update|item|notification))(?: from (?:my |the )?(?:queue|needs you|inbox))?(?: and (?:move on|go to the next (?:one|item)))?$/.test(command)
    || /^(?:(?:忽略|移除|划掉|dismiss)(?:掉)?(?:这个|这条|这份|本条|当前的?)?(?:报告|消息|汇报|待办)?|(?:这条|这个|这份|当前的?)(?:报告|消息|汇报|待办)?(?:忽略|移除|划掉|dismiss)(?:掉)?)(?:了|吧)?$/u.test(zh)) return question ? 'clarify' : 'dismiss';
  if (/^(?:nothing (?:else )?(?:is )?needed|no (?:further )?action (?:is )?(?:needed|required))$/.test(words)) return 'next';
  // Questions and mixed or negated requests must not approve a mutation.
  if (/^(?:dismiss|discard|cancel) (?:it|this one|that one|(?:(?:this|the|that) )?(?:report|draft|prompt))\b/.test(command)
      || /^(?:忽略|取消|丢弃)(?:这条|这个|这份|草稿|报告)/.test(zh)
      || /^(?:(?:yes|go ahead|please) )?(?:confirm (?:and )?(?:send|dismiss(?:al)?)|send(?: (?:it|that)(?: now| please| to (?:the |this )?(?:agent|session))?)?|确认发送|确认忽略|确认移除|确定发送|发送吧|发吧|发送)$/.test(words)) return 'clarify';
  return '';
}

export function unsupportedReceipt(text) {
  return /^(?:(?:ok(?:ay)?|sure|done)[,!. ]+)?(?:i(?:'ve| have)? )?(?:(?:sent|queued|dismissed|discarded|cancell?ed)(?: (?:it|that|the (?:draft|report|prompt)|to (?:the )?agent))?|(?:好的?[，。 ]*)?(?:已|已经)(?:发送|忽略|移除|丢弃|取消)(?:了)?(?:草稿|报告)?)$/.test(normalize(text));
}

export function invalidAgentPrompt(text) {
  const value = normalize(text.trim().replace(/^(?:draft for review|待确认草稿)\s*[:：]\s*/i, ''));
  const intent = assistantIntent(value);
  return !value || (!!intent && intent !== 'draft') || unsupportedReceipt(value);
}

// Only an explicit confirmation of the currently visible decision can mutate a session.
export function assistantIntent(input, pending = '') {
  const value = normalize(input);
  const navigation = reportNavigation(value);
  if (navigation === 'next') return 'next';
  if (navigation === 'ack') return pending ? 'wait' : 'next';
  const question = /[?？]/.test(value);
  if (!question) {
    if (/^(end (the )?(call|conversation)|goodbye|结束对话|结束通话|挂断|再见)$/.test(value)) return 'end';
    if (/^(mute( the)?( mic)?|stop listening|静音|关闭麦克风)$/.test(value)) return 'pause';
    if (/^(never mind|算了)$/.test(value)) return 'cancel';
    if (/^(不发了|不要发|先不发)$/.test(value)) return pending === 'dismiss' ? 'clarify' : 'cancel';
    if (pending === 'send' && /^(?:(?:yes|go ahead|please)[, ]+)?(?:confirm (?:and )?send|send (?:it|that)(?: now| please| to (?:the |this )?(?:agent|session))?|确认发送|确认发给代理|确定发送|发送吧|发吧|发送|发给他吧)$/.test(value)) return 'confirm';
    if (pending === 'dismiss' && /^(confirm dismiss|confirm dismissal|yes,? dismiss it|确认忽略|确认移除|确认dismiss|确认 dismiss)$/.test(value)) return 'confirm';
    if (/^(?:go back|previous|back)(?: (?:to )?(?:the )?(?:previous )?(?:topic|item|one|update))?$|^(?:返回|上一个|上一条|上一项|回到上一个话题)$/.test(value)) return 'back';
    if (/^(?:next(?: topic| update| item| one| report)?|skip(?: this)?|move on|later|下一个(?:话题|项目)?|下一条|换一个|跳过|稍后再说)$/.test(value)) return 'next';
    const local = reviewControl(value, pending);
    if (local) return local;
    const control = voiceControlReply(value, { hasPending: !!pending });
    if (control?.action === 'next') return 'next';
    if (control?.action === 'cancel') return 'cancel';
    if (control?.action === 'stop' || control?.pause || /^(?:wait|hold on|pause|停一下)$/.test(value)) return 'wait';
  }
  if (question && reviewControl(value, pending)) return 'clarify';
  const request = value.replace(/^(?:(?:can|could|would|will) (?:you|we) |(?:please|just) |(?:okay|yes|no|actually)[, ]+|(?:请|麻烦|能不能|能否|可以|你|帮我|替我))+/u, '');
  if (/^(?:(?:go|move|switch|skip|proceed) (?:on )?to (?:the )?next (?:item|topic|update|report|one)|(?:切换到|继续|看)下一(?:条|项|个))(?: please)?[?？]?$/.test(request)) return 'next';
  if (/^(?:不要|先不|别|不想|不用|不需要|don't|do not)|(?:不要|别|不需要)(?:发|转|给|让|告诉)/.test(request)) return '';
  if (/^(?:tell me\b|explain\b|walk me through\b|give me (?:more |the )?details?\b|说一下|讲一下|讲讲|说说|具体讲|展开|解释)/iu.test(request)) return '';
  if (pending === 'send' && /^(?:revise|rewrite|change|make it|add|remove|include|also|and also|keep|改|加上|再加|补充|删掉|去掉|缩短|重写|还要|另外|也要)/.test(request)) return 'draft';
  if (/^(?:draft|prepare|write|create|send|tell|ask|forward|turn this into)\b.*\b(?:prompt|instructions?|agent|codex|claude|feedback|this|it|them|session)\b/.test(request)
    || /^(?:发给他|发给它|整理成指令|生成指令)$/.test(value)
    || /(?:发给|告诉|转给|交给|让|给)\s*(?:这个|那个|当前的?)?(?:agent|codex|claude|代理|助手|执行器|会话)/.test(request)
    || /(?:整理|转化|转|写|生成|变|做)成?.{0,12}(?:prompt|提示词|指令)/.test(request)) return 'draft';
  if (!isVoiceInformationQuestion(value) && (/^(?:test|fix|implement|build|run|update|verify|deploy|improve|change|try|check|ship|investigate|compare|add|remove)\b/.test(request)
    || /^(?:修复|修一下|修改|更新|增加|添加|移除|删除|实现|调整|改成|测试|运行|部署|发布|验证)/.test(request))) return 'draft';
  return '';
}
