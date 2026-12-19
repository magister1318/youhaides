import {getLocale} from "./i18n/index.ts";
export function tr(ko:string,en:string,ja:string){ return {ko,en,ja}[getLocale()] }
