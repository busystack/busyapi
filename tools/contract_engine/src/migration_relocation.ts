import { posix } from 'node:path';
import { SourceError } from './document';
import type { SourceLocation } from './source_plan';

export type RelocationField=Readonly<{output:SourceLocation;value:unknown}>;
export function migrationReferenceAddress(target:string,from:string,fragment:string,excluded?:ReadonlySet<string>,absolute=false):string {
 const destination=new URL(target),origin=new URL(from);destination.hash='';origin.hash='';
 let value:string;
 if(!absolute&&destination.href===origin.href)value=fragment;
 else if(!absolute&&destination.protocol===origin.protocol&&destination.host===origin.host&&['file:','http:','https:'].includes(destination.protocol)){
  let path=posix.relative(posix.dirname(origin.pathname),destination.pathname)||posix.basename(destination.pathname);
  if(destination.pathname.endsWith('/'))path=(path||'.')+'/';
  value=(path.split('/')[0].includes(':')?'./':'')+path+destination.search+fragment;
 }else value=destination.href+fragment;
 if(!excluded?.has(value))return value;
 // Prefixing a fragment with ./ would select the containing directory.
 // First name the same document, then use redundant path segments.
 if(value.startsWith('#'))value=posix.basename(destination.pathname)+destination.search+fragment;
 if(!/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value)){
  while(excluded.has(value)&&value.length+2<=65536)value='./'+value;
 }else if(['file:','http:','https:'].includes(destination.protocol)){
  const at=destination.pathname.lastIndexOf('/')+1,prefix=destination.protocol+'//'+destination.host+destination.pathname.slice(0,at),tail=destination.pathname.slice(at)+destination.search+fragment;
  let dots='./';while(excluded.has(prefix+dots+tail)&&prefix.length+dots.length+tail.length+2<=65536)dots+='./';
  value=prefix+dots+tail;
 }
 if(excluded.has(value))throw new SourceError('migration.reference.relocation','A captured reference has no distinct final output spelling');
 return value;
}
