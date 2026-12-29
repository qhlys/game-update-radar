import { games, type GameId } from '../config/games';
import { compensation, formatTime, timeWindow, titleTime } from '../lib/announcement';
import type { Extracted, UpdateRecord } from '../schema/update';
import type { PushMessage } from './types';
import { canPushDigest } from './policy';

export function limit(text:string, length:number) {
  if (text.length <= length) return text;
  return text.slice(0,length-1).replace(/[\uD800-\uDBFF]$/,'')+'…';
}

// 所有入口（包括自定义测试文本）都在传输前再走一次。保留时间区间和数量单位。
export function plainText(input:string) {
  return input.replace(/\r\n?/g,'\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/gu,'')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g,'$1')
    .replace(/(\d)[~～](?=\d)/g,'$1–')
    .replace(/([^*\s])\*(?=\d)/g,'$1×')
    .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\uFE0F\u20E3#*_~<>\x60|\\]/gu,'')
    .replace(/(?:https?|[a-z][a-z\d+.-]*:\/\/|\/\/|www\.|(?:[a-z\d-]+\.)+[a-z]{2,}\b|(?:\d{1,3}\.){3}\d{1,3}\b|[\p{Script=Han}a-z\d-]+\.(?:中国|公司|网络))[^\s，。！？；、）】]*/giu,'')
    .replace(/^\s*[-+]\s+/gm,'').replace(/[ \t]+/g,' ')
    .split('\n').map(line => line.trim()).filter(Boolean).join('\n');
}

type Identity = Pick<UpdateRecord,'gameId'|'externalId'|'title'>;
const name = (id:GameId) => '【'+games[id].name+'】';
const line = (s:string) => plainText(s).replace(/\n/g,' ');
const footer = '速报站已更新。';
function finish(parts:string[],last=footer) {
  return limit(parts.filter(Boolean).join('\n'),599-last.length)+'\n'+last;
}
function heading(row:Identity, start?:string, kind?:string) {
  const date = start ? formatTime(start,'MM/dd').replace('-','/')+' ' : '';
  return limit(name(row.gameId)+date+(kind ?? (row.title.includes('维护') ? '维护公告' : '版本更新')),20);
}

export function digestText(row:Identity, facts:Extracted) {
  const m = facts.maintenance;
  const window = timeWindow(m?.start,m?.end).replaceAll('-','/');
  const rewards = compensation(facts).map(line).filter(Boolean).join(' · ');
  const info = [
    window && '维护 '+line(window)+(m?.durationText ? '（'+line(m.durationText)+'）' : ''),
    rewards && '补偿 '+rewards,
  ].filter(Boolean).join('，');
  return finish([
    heading(row,m?.start,m?.kind),info,
    ...facts.tldr.map(line).filter(Boolean).slice(0,3).map((s,i) => (i+1)+'. '+limit(s,40)),
  ]);
}

export function renderMessage(row:UpdateRecord, kind:Exclude<PushMessage['kind'],'merged'>, followup=true): PushMessage | undefined {
  if (row.review !== 'ok' || row.validation.issues.length || row.extracted?.confidence === 'low') return;
  const {gameId,externalId} = row;
  const msg = {gameId,externalId,kind};
  if (kind === 'flash') {
    if (row.bodyStatus === 'degraded') {
      return {...msg,text:finish([name(gameId)+line(row.title)],'正文暂未同步，速报站已收录。')};
    }
    if (!/维护|港区改建/.test(row.title) || /结束|截止|完成|延期至|延长至/.test(row.title)) return;
    const start = titleTime(row.title);
    if (row.bodyStatus !== 'pending' || !start) return;
    return {...msg,text:finish([heading(row,start),'维护 '+formatTime(start,'MM/dd HH:mm')+' 起'],
      followup ? '摘要稍后补发，速报站已收录。' : '速报站已收录。')};
  }
  if (!canPushDigest(row)) return;
  if (kind === 'reminder') {
    const start = row.extracted.maintenance?.start;
    if (!start?.includes('T')) return;
    return {...msg,text:name(gameId)+formatTime(start,'MM/dd HH:mm')+' 开始维护'};
  }
  return {...msg,text:digestText(row,row.extracted)};
}

// 单轮只发一个包。过多时延后其余公告，绝不为未出现在正文里的条目记成功。
export function batch(messages:PushMessage[]) {
  if (!messages.length) throw new Error('没有可合并的消息');
  if (messages.length === 1) return {message:messages[0]!,count:1};
  const lines:string[] = [];
  for (const message of messages) {
    const summary = message.text.split('\n').slice(0,2).join('：');
    const next = limit(summary,120);
    const text = ['本次 '+(lines.length+1)+' 条更新',...lines,next,footer].join('\n');
    if (text.length > 600) break;
    lines.push(next);
  }
  const text = ['本次 '+lines.length+' 条更新',...lines,footer].join('\n');
  const message:PushMessage = {kind:'merged',text};
  return {message,count:lines.length};
}
