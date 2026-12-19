import {getLocale} from "./i18n/index.ts";
export function dateLabel(t:number){return new Date(t).toLocaleString(getLocale(),{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"})}
export const fullTime = (t:number)=>new Date(t).toLocaleString(getLocale());
export function timeLabel(t:number, now=Date.now()){const d=Math.max(0,now-t);if(d<60000)return getLocale()==="ko"?"방금":getLocale()==="ja"?"たった今":"Just now";return d>=86400000?dateLabel(t):new Intl.RelativeTimeFormat(getLocale(),{numeric:"auto"}).format(-Math.floor(d/(d>=3600000?3600000:60000)),d>=3600000?"hour":"minute")}