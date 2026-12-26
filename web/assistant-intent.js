import { voiceControlReply, isVoiceInformationQuestion } from './voice-turn.js';

// Only an explicit confirmation of the currently visible decision can mutate a session.
// Polite questions can request a draft, but never approve one.
export function assistantIntent(input, pending = '') {
  const raw = input.trim().replace(/^(?:hey\s+)?super[ -]?calm[,，\s]*/i, '').replace(/\s+/g, ' ').toLowerCase().replace(/[’‘]/g, "'");
  const value = raw.replace(/[.!。！,，、]+$/g, '').trim();
  const question = /[?？]/.test(raw);
  if (!question) {
    if (/^(end (the )?(call|conversation)|goodbye|结束对话|结束通话|挂断|再见)$/.test(value)) return 'end';
    if (/^(mute( the)?( mic)?|stop listening|静音|关闭麦克风)$/.test(value)) return 'pause';
    if (/^(cancel|cancel that|never mind|don't send|取消|算了|不发了|不要发|先不发)$/.test(value)) return 'cancel';
    if (pending === 'send' && /^(?:(?:yes|go ahead|please)[, ]+)?(?:confirm (?:and )?send|send (?:it|that)(?: now| please| to (?:the |this )?(?:agent|session))?|确认发送|确认发给代理|确定发送|发送吧|发吧|发送|发给他吧)$/.test(value)) return 'confirm';
    if (pending === 'dismiss' && /^(confirm dismiss|confirm dismissal|yes,? dismiss it|确认忽略|确认移除|确认dismiss|确认 dismiss)$/.test(value)) return 'confirm';
    if (/^(?:go back|previous|back)(?: (?:to )?(?:the )?(?:previous )?(?:topic|item|one|update))?$|^(?:返回|上一个|上一条|上一项|回到上一个话题)$/.test(value)) return 'back';
    if (/^(?:next(?: topic| update| item| one| report)?|skip(?: this)?|move on|later|下一个(?:话题|项目)?|下一条|换一个|跳过|稍后再说)$/.test(value)) return 'next';
    if (/^(please )?(dismiss( this)?( report| update| one)?|忽略(这个|这条|本条)?(报告|消息)?|移除这条)$/.test(value)) return 'dismiss';
    const control = voiceControlReply(raw, { hasPending: !!pending });
    if (control?.action === 'next') return 'next';
    if (control?.action === 'cancel') return 'cancel';
    if (control?.action === 'stop' || control?.pause || /^(?:wait|hold on|pause|停一下)$/.test(value)) return 'wait';
  }
  if (question && /^(?:send (?:it|that)|confirm send|确认发送|发送|发吧)[?？]+$/.test(value)) return '';
  const request = value.replace(/^(?:(?:can|could|would|will) (?:you|we) |(?:please|just) |(?:okay|yes|no|actually)[, ]+|(?:请|麻烦|能不能|能否|可以|你|帮我|替我))+/u, '');
  if (/^(?:(?:go|move|switch|skip|proceed) (?:on )?to (?:the )?next (?:item|topic|update|report|one)|(?:切换到|继续|看)下一(?:条|项|个))(?: please)?[?？]?$/.test(request)) return 'next';
  if (/^(?:不要|先不|别|不想|不用|不需要|don't|do not)|(?:不要|别|不需要)(?:发|转|给|让|告诉)/.test(request)) return '';
  if (pending === 'send' && /^(?:revise|rewrite|change|make it|add|remove|include|also|and also|keep|改|加上|再加|补充|删掉|去掉|缩短|重写|还要|另外|也要)/.test(request)) return 'draft';
  if (/^(?:draft|prepare|write|create|send|tell|ask|forward|turn this into)\b.*\b(?:prompt|instructions?|agent|codex|claude|feedback|this|it|them|session)\b/.test(request)
    || /^(?:send|发送|发给他|发给它|整理成指令|生成指令)$/.test(value)
    || /(?:发给|告诉|转给|交给|让|给)\s*(?:这个|那个|当前的?)?(?:agent|codex|claude|代理|助手|执行器|会话)/.test(request)
    || /(?:整理|转化|转|写|生成|变|做)成?.{0,12}(?:prompt|提示词|指令)/.test(request)) return 'draft';
  if (!isVoiceInformationQuestion(raw) && (/^(?:test|fix|implement|build|run|update|verify|deploy|improve|change|try|check|ship|investigate|compare|add|remove)\b/.test(request)
    || /^(?:修复|修一下|修改|更新|增加|添加|移除|删除|实现|调整|改成|测试|运行|部署|发布|验证)/.test(request))) return 'draft';
  return '';
}
