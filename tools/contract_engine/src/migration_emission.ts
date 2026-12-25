import {createScanner,SyntaxKind} from 'jsonc-parser/lib/esm/main.js';
import {SourceDocument,SourceError,escape,segments,RawJsonValue} from './document';
import {outerCommentRanges,type SourceLocation} from './source_plan';

const inside=(pointer:string,parent:string)=>pointer===parent||pointer.startsWith(parent+'/');

// Syntax is a captured fragment plus its already-qualified exact data. It is
// local to final conversion emission; it is neither a parsed working document
// nor an object/number reconstruction of the source.
const capturedSyntax=Symbol('captured conversion syntax');
type CapturedAnchor=ReturnType<SourceDocument['sourceAnchors']>[number]['node'];
type MigrationSyntax=Readonly<{[capturedSyntax]:true;text:string;json:string;format:string;indent:number;block:boolean;blockScalar:boolean;flowSafe:boolean;leading:readonly string[];comments:readonly string[];flowText?:string;unchanged?:boolean;anchors?:readonly CapturedAnchor[];copies?:readonly CapturedAnchor[]}>;
const syntax=(value:unknown):value is MigrationSyntax=>typeof value==='object'&&value!==null&&capturedSyntax in value;
const rawValue=(value:unknown):string=>syntax(value)?value.json:value instanceof RawJsonValue?value.text:JSON.stringify(value);
const syntaxByteLimit=128*1024*1024;
const syntaxLimit=()=>{throw new SourceError('limit.migration.output','Final conversion output exceeds its byte bound');};
function joinedSyntax(parts:Iterable<string>,separator:string,maximumBytes=syntaxByteLimit):string {
 const selected:string[]=[];let bytes=0;
 for(const part of parts){bytes+=Buffer.byteLength(part)+(selected.length?Buffer.byteLength(separator):0);if(bytes>maximumBytes)syntaxLimit();selected.push(part);}
 return selected.join(separator);
}
export const migrationJoinedSyntax=joinedSyntax;
function joinedSyntaxLines(parts:Iterable<string>,newline:string,maximumBytes:number):string {
 return joinedSyntax((function*(){let previous='',first=true;for(const part of parts){
  if(!first&&!/[\r\n]$/.test(previous))yield newline;yield part;previous=part;first=false;
 }})(),'',maximumBytes);
}
const indentSyntax=(text:string,depth:number,newline:string):string=>{
 let bytes=Buffer.byteLength(text);
 for(const match of text.matchAll(/\r\n|\r|\n/g)){bytes+=Buffer.byteLength(newline)-Buffer.byteLength(match[0])+(match.index!+match[0].length===text.length?0:depth);if(bytes>syntaxByteLimit)syntaxLimit();}
 return text.replace(/\r\n|\r|\n/g,(match,offset)=>newline+(offset+match.length===text.length?'':' '.repeat(depth)));
};
const relativeSyntax=(value:MigrationSyntax,newline:string):string=>value.text.replace(/(?:\r\n|\r|\n)([ \t]*)/g,(match,space,offset)=>
 newline+(value.blockScalar&&offset+match.length===value.text.length?'':space.slice(Math.min(value.indent,space.length))));
const flowSyntax=(value:MigrationSyntax,newline:string):string=>{
 const comments=value.flowSafe||value.flowText!==undefined?value.leading:value.comments;
 return (comments.length?newline+comments.join(newline)+newline:'')+(value.flowSafe?value.text:value.flowText??value.json);
};
function syntaxEdit(doc:SourceDocument,pointer:string,value:MigrationSyntax):Readonly<{range:[number,number];replacement:string}> {
 const node=doc.nodes.get(pointer),parent=pointer?doc.nodes.get(pointer.slice(0,pointer.lastIndexOf('/'))):undefined;
 let blockParent=doc.format==='yaml';
 for(let at=parent;at;at=at.pointer?doc.nodes.get(at.pointer.slice(0,at.pointer.lastIndexOf('/'))):undefined)
  if(at.flow&&at.children.size){blockParent=false;break;}
 const preserve=doc.format===value.format&&(doc.format==='json'||blockParent||value.flowSafe);
 if(!preserve){
  if(doc.format!=='yaml')return doc.valueEdit(pointer,new RawJsonValue(value.json));
  const edit=doc.valueEdit(pointer,null),at=edit.replacement.lastIndexOf('null');
  const depth=doc.indent((node??parent!).range[0])+2;
  const rendered=flowSyntax(value,doc.newline).replaceAll(doc.newline,doc.newline+' '.repeat(depth));
  return {range:[...edit.range],replacement:edit.replacement.slice(0,at)+rendered+edit.replacement.slice(at+4)};
 }
 if(doc.format==='json')return doc.valueEdit(pointer,new RawJsonValue(value.text));
 const newline=doc.newline;
 const local=relativeSyntax(value,newline);
 const reindent=(depth:number)=>indentSyntax(local,depth,newline);
 const leading=(depth:number)=>value.leading.length?value.leading.join(newline+' '.repeat(depth))+newline+' '.repeat(depth):'';
 if(node){
  const depth=doc.indent(node.range[0]),collection=(value.block||value.leading.length>0)&&(node.kind==='scalar'||node.flow);
  const actual=collection?depth+2:depth;
  const prefix=collection?newline+' '.repeat(actual):'';
  let replacement=prefix+leading(actual)+reindent(actual);
  // A copied block scalar already owns its terminator. Consume the old
  // scalar's terminator once, instead of changing |+/ >+ delivered data.
  const end=/[\r\n]$/.test(value.text)&&/^[ \t]*(?:\r\n|\r|\n)?$/.test(doc.text.slice(node.range[1],node.end))?node.end:node.range[1];
  if(!/[\r\n]$/.test(replacement))replacement+=doc.text.slice(...node.range).match(/(?:\r\n|\r|\n)$/)?.[0]??'';
  return {range:[node.range[0],end],replacement};
 }
 if(!parent)throw new SourceError('migration.emission','A captured copy requires its final parent');
 if(parent.flow||doc.format==='json'){
  // Flow positions can retain quoted/flow source tokens. A plain scalar may
  // contain YAML punctuation legal only in its original block position.
  const rendered=value.block||value.blockScalar?value.json:value.text;
  const edit=doc.valueEdit(pointer,null),marker='null',at=edit.replacement.lastIndexOf(marker);
  return {range:[...edit.range],replacement:edit.replacement.slice(0,at)+rendered+edit.replacement.slice(at+marker.length)};
 }
 const depth=doc.indent(parent.range[0]),name=segments(pointer).at(-1)!,last=[...parent.children.values()].at(-1);
 const collection=value.block,childDepth=collection?depth+2:depth;
 const body=leading(childDepth)+reindent(childDepth);
 const entry=parent.kind==='object'?doc.emit(name)+':'+(collection?newline+' '.repeat(childDepth):' ')+body:'- '+body;
 const at=last?.end??parent.range[1],ends=/[\r\n]$/.test(doc.text.slice(0,at)),tail=at<doc.text.length||/[\r\n]$/.test(doc.text);
 return {range:[at,at],replacement:(ends?'':newline)+' '.repeat(depth)+entry+(tail&&!/[\r\n]$/.test(entry)?newline:'')};
}

// Bind emitted exact data without constructing another source/working tree.
// The existing scanner normalizes JSON string escapes, retaining number tokens.
function exactDataIdentity(raw:string):string {
    const scanner=createScanner(raw,true),parts:string[]=[];let token;
    while((token=scanner.scan())!==SyntaxKind.EOF)parts.push(token===SyntaxKind.StringLiteral?JSON.stringify(scanner.getTokenValue()):raw.slice(scanner.getTokenOffset(),scanner.getTokenOffset()+scanner.getTokenLength()));
    return parts.join('');
}

/** Capture syntax once for a final occurrence. Cloned anchors are removed
 * and aliases expanded against their original definitions by the same byte
 * renderer, before any source is emitted or parsed again. */
function capturedSourceSyntax(doc:SourceDocument,pointer:string,emitted?:ReturnType<typeof emitMigrationDocument>,json?:string):MigrationSyntax {
 const node=doc.nodes.get(pointer),data=doc.dataNode(pointer);
 if(!data)throw new SourceError('migration.emission','A planned copy has no captured value');
 if(!node||node.alias){const json=doc.dataJson(pointer);return {[capturedSyntax]:true,text:json,json,format:'json',indent:0,block:false,blockScalar:false,flowSafe:true,leading:[],comments:[],unchanged:true};}
 if(!emitted)throw new SourceError('migration.emission','A captured concrete fragment requires its final syntax');
 const prefix=node.tagRange?doc.text.slice(...node.tagRange)+' ':'';
 return {[capturedSyntax]:true,text:prefix+emitted.text,json:json??doc.dataJson(pointer),format:doc.format,indent:doc.indent(node.range[0]),unchanged:true,
  block:!node.flow&&['object','array'].includes(node.kind),blockScalar:node.style?.startsWith('BLOCK_')===true,
  flowSafe:node.flow||node.style?.startsWith('QUOTE_')===true||node.kind==='scalar'&&typeof node.value!=='string',
  leading:outerCommentRanges(doc,pointer,true).map(range=>doc.text.slice(...range)),
  anchors:emitted.anchors,copies:emitted.text===doc.text.slice(...node.range)&&doc.sourceAnchors().some(anchor=>anchor.node===node)?[node]:[],
  comments:[...new Map([...outerCommentRanges(doc,pointer,true),...doc.comments(pointer,true)].map(range=>[range[0],range])).values()].sort((a,b)=>a[0]-b[0]).map(range=>doc.text.slice(...range))};
}
export function capturedMigrationSyntax(doc:SourceDocument,pointer:string,originalDocument=false,presentation?:(pointer:string)=>void):MigrationSyntax {
 const node=doc.nodes.get(pointer);
 if(node?.alias&&originalDocument)return {...capturedSourceSyntax(doc,pointer),text:doc.text.slice(...node.range),format:doc.format,indent:doc.indent(node.range[0])};
 if(node?.alias)presentation?.(pointer);
 const result=capturedSourceSyntax(doc,pointer,node&&!node.alias?emitMigrationDocument(doc,new Map(),new Map(),new Set(),pointer,undefined,originalDocument,presentation):undefined);
 return node?.alias?{...result,unchanged:false}:result;
}
/** Render one already-qualified captured occurrence. This is the immutable
 * output compiler's CST boundary; it returns exact syntax/data without a
 * working SourceDocument, source update or provenance advancement. */
export function plannedMigrationSyntax(doc:SourceDocument,pointer:string,values:ReadonlyMap<string,unknown>,
 names:ReadonlyMap<string,string>,omissions:ReadonlySet<string>,json:string,transferredComments?:ReadonlySet<number>,originalDocument=false,presentation?:(pointer:string)=>void):ReturnType<typeof capturedMigrationSyntax> {
 const node=doc.nodes.get(pointer);
 if(!node||node.alias){const original=capturedSourceSyntax(doc,pointer);if(node?.alias)presentation?.(pointer);return {...original,text:json,json,format:'json',indent:0,block:false,blockScalar:false,flowSafe:true,leading:[],comments:[],unchanged:json===original.json&&!node?.alias};}
 const emitted=emitMigrationDocument(doc,values,names,omissions,pointer,transferredComments,originalDocument,presentation),original=capturedSourceSyntax(doc,pointer,emitted,json);
 const fragment=doc.format==='yaml'?emitted.text.replace(new RegExp('^[ \\t]{1,'+Math.max(1,doc.indent(node.range[0]))+'}'),''):emitted.text;
 return {...original,anchors:emitted.anchors,copies:[...original.copies??[],...[...values.values()].flatMap(value=>syntax(value)?value.copies??[]:[])],
  text:(node.tagRange?doc.text.slice(...node.tagRange)+' ':'')+fragment,json,unchanged:emitted.text===doc.text.slice(...node.range)};
}
/** A delivered captured subtree owns these actual CST comment tokens. Parent
 * omissions retain only comments that no final subtree has already taken. */
export function migrationCapturedComments(doc:SourceDocument,pointer:string):readonly Readonly<[number,number]>[] {
 const node=doc.nodes.get(pointer);if(doc.format!=='yaml'||!node||node.alias)return [];
 return [...new Map([...outerCommentRanges(doc,pointer,true),...doc.comments(pointer,true)].map(range=>[range[0],range])).values()];
}
// The captured parent already retains comments before its original child.
export const migrationInPlaceSyntax=(value:unknown):unknown=>syntax(value)?{...value,leading:[]}:value;
export const migrationSyntaxUnchanged=(value:unknown):boolean=>syntax(value)&&value.unchanged===true;
export const migrationValueJson=rawValue;
export const migrationValueText=(value:unknown,newline='\n',leading=false,relative=true):string=>syntax(value)?
 (leading&&value.leading.length?value.leading.join(newline)+newline:'')+(relative&&value.format==='yaml'?relativeSyntax(value,newline):value.text):rawValue(value);

/** Generated native structure contains captured field fragments. These
 * routines only lay out final mapping/list syntax; they never interpret a
 * schema, materialize a source slot, or create an editable working tree. */
export function migrationMappingSyntax(fields:ReadonlyMap<string,unknown>,format:string,newline:string,maximumBytes=syntaxByteLimit):MigrationSyntax {
 const anchors=[...fields.values()].flatMap(value=>syntax(value)?value.anchors??[]:[]),copies=[...fields.values()].flatMap(value=>syntax(value)?value.copies??[]:[]);
 const json=joinedSyntax(['{',joinedSyntax((function*(){for(const [name,value]of fields)yield JSON.stringify(name)+':'+rawValue(value);})(),',',maximumBytes),'}'],'',maximumBytes);
 if(format==='json')return {[capturedSyntax]:true,text:json,json,format,indent:0,block:false,blockScalar:false,flowSafe:true,leading:[],comments:[]};
 const text=fields.size?joinedSyntaxLines((function*(){for(const [name,value]of fields){
  const field=syntax(value)?value:undefined,block=field?.block===true;
  const body=field?relativeSyntax(field,newline):rawValue(value),notes=field?.leading.length?field.leading.join(newline)+newline:'';
  yield block?notes+JSON.stringify(name)+':'+newline+'  '+indentSyntax(body,2,newline):notes+JSON.stringify(name)+': '+body;
 }})(),newline,maximumBytes):'{}';
 const flowText=joinedSyntax(['{',joinedSyntax((function*(){for(const [name,value]of fields)yield JSON.stringify(name)+': '+(syntax(value)?flowSyntax(value,newline):rawValue(value));})(),', ',maximumBytes),'}'],'',maximumBytes);
 return {[capturedSyntax]:true,text,json,format,indent:0,block:fields.size>0,blockScalar:false,flowSafe:fields.size===0,leading:[],comments:[],flowText,anchors,copies};
}
export function migrationArraySyntax(members:readonly unknown[],format:string,newline:string,maximumBytes=syntaxByteLimit):MigrationSyntax {
 const anchors=members.flatMap(value=>syntax(value)?value.anchors??[]:[]),copies=members.flatMap(value=>syntax(value)?value.copies??[]:[]);
 const json=joinedSyntax(['[',joinedSyntax((function*(){for(const member of members)yield rawValue(member);})(),',',maximumBytes),']'],'',maximumBytes);
 if(format==='json'||!members.length)return {[capturedSyntax]:true,text:json,json,format,indent:0,block:false,blockScalar:false,flowSafe:true,leading:[],comments:[]};
 const text=joinedSyntaxLines((function*(){for(const value of members){
  const field=syntax(value)?value:undefined,body=field?relativeSyntax(field,newline):rawValue(value),notes=field?.leading.length?field.leading.join(newline)+newline:'';
  yield notes+'- '+(field?.blockScalar?body:indentSyntax(body,2,newline)).replace(/[ \t]+$/,'');
 }})(),newline,maximumBytes);
 const flowText=joinedSyntax(['[',joinedSyntax((function*(){for(const value of members)yield syntax(value)?flowSyntax(value,newline):rawValue(value);})(),', ',maximumBytes),']'],'',maximumBytes);
 return {[capturedSyntax]:true,text,json,format,indent:0,block:true,blockScalar:false,flowSafe:false,leading:[],comments:[],flowText,anchors,copies};
}

/** Family rules qualify meaning against a captured document. They return
 * these occurrences without changing the capture inspected by other rules. */
export type MigrationFieldPlan=Readonly<
    {kind:'rename';source:SourceLocation;name:string}|
    {kind:'value';source:SourceLocation;value:unknown}|
    {kind:'omit';source:SourceLocation}|
    {kind:'copy';source:SourceLocation;output:SourceLocation}
>;

/** Emit relocation fields from one immutable capture. Alias copies receive
 * their requested descendants while being emitted; there is no expanded
 * working document, intermediate parse or coordinate repair. */
export function emitMigrationDocument(doc:SourceDocument,values:ReadonlyMap<string,unknown>,names:ReadonlyMap<string,string>=new Map(),omissions:ReadonlySet<string>=new Set(),capture?:string,transferredComments?:ReadonlySet<number>,originalDocument=false,presentation?:(pointer:string)=>void):Readonly<{text:string;changed:readonly string[];anchors?:readonly CapturedAnchor[]}> {
    if(omissions.has('')){
        if([...values.keys(),...names.keys()].some(pointer=>pointer!==''))throw new SourceError('migration.emission','A retired fragment root cannot also own live child edits');
        return {text:doc.replace(...doc.root.range,'{}'),changed:['']};
    }
    omissions=new Set([...omissions].filter(pointer=>doc.dataNode(pointer)&&![...omissions].some(parent=>parent!==pointer&&inside(pointer,parent))));
    const desired=new Map([...values].filter(([pointer,value])=>doc.dataNode(pointer)?.value!==value||doc.nodes.get(pointer)?.alias!==undefined));
    // Missing native containers are final generated structure. Assemble their
    // fields once instead of constructing and reparsing empty parent slots.
    const generated=new Map<string,Map<string,unknown>>();
    for(const [pointer,value]of [...desired]){
        let at=pointer,parent=at.slice(0,at.lastIndexOf('/'));
        while(parent&&(!doc.dataNode(parent)||[...omissions].some(root=>inside(parent,root)))){at=parent;parent=at.slice(0,at.lastIndexOf('/'));}
        if(at===pointer)continue;
        const fields=generated.get(at)??new Map<string,unknown>();fields.set(pointer.slice(at.length),value);generated.set(at,fields);desired.delete(pointer);
    }
    const raw=rawValue;
    for(const [pointer,fields]of generated){
        const render=(prefix:string):string=>{
            if(fields.has(prefix))return raw(fields.get(prefix));
            const children=new Set([...fields.keys()].filter(path=>path.startsWith(prefix+'/')).map(path=>path.slice(prefix.length+1).split('/')[0]));
            return '{'+[...children].map(name=>JSON.stringify(segments('/'+name)[0])+':'+render(prefix+'/'+name)).join(',')+'}';
        };
        if(desired.has(pointer))throw new SourceError('migration.emission','A generated container has conflicting whole-value and child plans');
        // A retired source object contributes no old members. Explicit final
        // children still form a new occurrence at that native binding.
        if(omissions.has(pointer))omissions=new Set([...omissions].filter(at=>at!==pointer));
        const json=render('');
        if(doc.format==='yaml'&&[...fields.values()].some(syntax)){
            const yaml=(prefix:string):{text:string;block:boolean}=>{
                if(fields.has(prefix)){
                    const value=fields.get(prefix);
                    if(syntax(value))return {text:(value.leading.length?value.leading.join(doc.newline)+doc.newline:'')+relativeSyntax(value,doc.newline),block:value.block};
                    return {text:raw(value),block:false};
                }
                const children=new Set([...fields.keys()].filter(path=>path.startsWith(prefix+'/')).map(path=>path.slice(prefix.length+1).split('/')[0]));
                return {block:true,text:[...children].map(name=>{
                    const child=yaml(prefix+'/'+name);return JSON.stringify(segments('/'+name)[0])+':'+(child.block?doc.newline+'  ':' ')+indentSyntax(child.text,2,doc.newline);
                }).join(doc.newline)};
            };
            const body=yaml('');desired.set(pointer,{[capturedSyntax]:true,text:body.text,json,format:'yaml',indent:0,block:true,blockScalar:false,flowSafe:false,leading:[],comments:[]} satisfies MigrationSyntax);
        }else desired.set(pointer,new RawJsonValue(json));
    }
    const emptyArrays=new Map<string,Map<number,unknown>>();
    for(const [pointer,value]of desired){
        const parent=pointer.slice(0,pointer.lastIndexOf('/')),array=doc.dataNode(parent),index=segments(pointer).at(-1)!;
        if(array?.kind==='array'&&!array.children.size&&/^(?:0|[1-9]\d*)$/.test(index)){
            const members=emptyArrays.get(parent)??new Map<number,unknown>();members.set(Number(index),value);emptyArrays.set(parent,members);
        }
    }
    for(const [pointer,members]of emptyArrays){
        const indices=[...members.keys()].sort((a,b)=>a-b);
        if(indices.some((index,position)=>index!==position))throw new SourceError('migration.emission','Final array reservations must have contiguous indices');
        if(desired.has(pointer))throw new SourceError('migration.emission','An array has conflicting whole-value and final-member plans');
        for(const index of indices)desired.delete(pointer+'/'+index);
        desired.set(pointer,migrationArraySyntax(indices.map(index=>members.get(index)),doc.format,doc.newline));
    }
    const renamed=new Map([...names].filter(([pointer,name])=>segments(pointer).at(-1)!==name));
    if(capture===undefined&&!desired.size&&!renamed.size&&!omissions.size)return {text:doc.text,changed:[]};
    type Edit={pointer:string;range:[number,number];replacement:string;parent?:string};
    const edits:Edit[]=[],changed=new Set<string>([...desired.keys(),...renamed.keys(),...omissions]);
    const fail=(pointer:string,message:string):never=>{
        const range=doc.dataNode(pointer)?.range??doc.root.range;
        throw new SourceError('migration.emission',message,range,'unsupported',{resource:doc.id,pointer,range});
    };
    const requests=[...desired.keys(),...renamed.keys(),...omissions];
    for(const pointer of requests){
        doc.assertSafe(pointer);
        if(desired.has(pointer)&&doc.nodes.get(pointer)?.alias&&(capture===undefined||inside(pointer,capture)))presentation?.(pointer);
    }
    const replaced=(pointer:string)=>[...desired.keys()].some(parent=>inside(pointer,parent));
    const replacesBinding=(node:CapturedAnchor)=>[...desired.keys()].some(parent=>inside(node.pointer,parent)&&(!node.key||parent!==node.pointer));
    const sourceAnchors=doc.sourceAnchors(),detached=capture!==undefined&&!originalDocument;
    const anchors=sourceAnchors.filter(anchor=>!replacesBinding(anchor.node)&&(detached&&inside(anchor.node.pointer,capture!)||requests.some(pointer=>anchor.node.key?
        renamed.has(pointer)&&anchor.node.pointer===pointer||[...omissions].some(root=>inside(anchor.node.pointer,root)):
        inside(pointer,anchor.node.pointer)||[...omissions].some(root=>inside(anchor.node.pointer,root)))));
    const definitions=new Set(anchors.map(anchor=>anchor.node));
    const keeps=(node:CapturedAnchor)=>[...desired].some(([pointer,value])=>inside(node.pointer,pointer)&&syntax(value)&&value.anchors?.includes(node));
    const replacedDefinitions=new Set(originalDocument?sourceAnchors.filter(anchor=>replacesBinding(anchor.node)&&!keeps(anchor.node)).map(anchor=>anchor.node):[]);
    for(const node of replacedDefinitions)if(capture===undefined||inside(node.pointer,capture))presentation?.(node.pointer);
    const aliases=[...doc.nodes.values()].filter(node=>node.alias&&!replaced(node.pointer)&&![...omissions].some(root=>inside(node.pointer,root))&&
        (detached?inside(node.pointer,capture!):definitions.has(node.alias)||replacedDefinitions.has(node.alias)||requests.some(pointer=>inside(pointer,node.pointer))));
    const copied=new Set(aliases.map(node=>node.pointer));
    const withinCopy=(pointer:string)=>[...copied].some(parent=>inside(pointer,parent));
    let expandedBytes=0;
    for(const alias of aliases){
        let work=0;
        const original=alias.alias!,pending=[original];let nestedAlias=false;
        if(!original.key&&['object','array'].includes(original.kind)&&!requests.some(pointer=>inside(pointer,alias.pointer))){
            for(let index=0;index<pending.length;index++){
                if(++work>400000)throw new SourceError('limit.data.nodes','The literal CST copy exceeds its bounded node count');
                const node=pending[index];if(node.alias){nestedAlias=true;break;}pending.push(...node.children.values());
            }
            // A captured definition already copied intact carries its comments.
            // A changed Schema view cannot claim that original CST fragment.
            if(!nestedAlias&&![...desired.values()].some(value=>syntax(value)&&value.copies?.includes(original))){
                const copied=migrationInPlaceSyntax(capturedMigrationSyntax(doc,original.pointer)) as MigrationSyntax;
                const edit=syntaxEdit(doc,alias.pointer,copied);expandedBytes+=Buffer.byteLength(edit.replacement);
                if(expandedBytes>8*1024*1024)throw new SourceError('limit.migration.yaml','Alias ownership copies exceed 8 MiB',alias.range,'unsupported',{resource:doc.id,pointer:alias.pointer,range:alias.range});
                edits.push({pointer:alias.pointer,range:[...edit.range],replacement:edit.replacement});changed.add(alias.pointer);presentation?.(alias.pointer);continue;
            }
        }
        const render=(pointer:string):{text:string;bytes:number}=>{
            if(++work>400000)throw new SourceError('limit.data.nodes','The JSON-compatible data projection exceeds its bounded node count');
            const node=doc.dataNode(pointer);if(!node)fail(pointer,'A planned alias child has no captured value');
            let text:string,bytes:number;
            if(node!.kind==='object'){
                const fields:string[]=[],existing=new Set<string>(),finalNames=new Set<string>();bytes=2;
                for(const [name]of node!.children){
                    if(omissions.has(pointer+'/'+escape(name)))continue;
                    const child=pointer+'/'+escape(name),value=render(child),next=renamed.get(child)??name;
                    if(finalNames.has(next))fail(child,'Planned member names collide');finalNames.add(next);existing.add(child);
                    fields.push(JSON.stringify(next)+':'+value.text);
                    bytes+=(fields.length>1?1:0)+Buffer.byteLength(JSON.stringify(name))+1+value.bytes;
                }
                for(const [child,value]of desired)if(!existing.has(child)&&child.slice(0,child.lastIndexOf('/'))===pointer){
                    const name=segments(child).at(-1)!;if(finalNames.has(name))fail(child,'Planned member names collide');
                    finalNames.add(name);fields.push(JSON.stringify(name)+':'+rawValue(value));
                }
                text='{'+fields.join(',')+'}';
            }else if(node!.kind==='array'){
                const children=[...node!.children.keys()].map(name=>render(pointer+'/'+escape(name)));
                text='['+children.map(child=>child.text).join(',')+']';bytes=2+Math.max(0,children.length-1)+children.reduce((sum,child)=>sum+child.bytes,0);
            }else{text=doc.dataJson(pointer);bytes=Buffer.byteLength(text);}
            if(desired.has(pointer)){const value=desired.get(pointer);text=rawValue(value);}
            return {text,bytes};
        };
        const value=render(alias.pointer);expandedBytes+=value.bytes;
        if(expandedBytes>8*1024*1024)throw new SourceError('limit.migration.yaml','Alias ownership copies exceed 8 MiB',alias.range,'unsupported',{resource:doc.id,pointer:alias.pointer,range:alias.range});
        edits.push({pointer:alias.pointer,range:[...alias.range],replacement:value.text});changed.add(alias.pointer);presentation?.(alias.pointer);
    }
    const removed=new Map<string,Set<string>>();
    for(const pointer of omissions){
        if(withinCopy(pointer))continue;
        const parent=pointer.slice(0,pointer.lastIndexOf('/')),names=removed.get(parent)??new Set<string>();
        names.add(segments(pointer).at(-1)!);removed.set(parent,names);
    }
    const removalEdits:Edit[]=[];
    for(const [parent,names]of removed){
        const children=[...doc.node(parent).children.keys()];
        for(let first=0;first<children.length;first++)if(names.has(children[first])){
            let last=first;while(last+1<children.length&&names.has(children[last+1]))last++;
            const removal=doc.mappingRemovalEdit(parent,first,last);let replacement=removal.replacement;
            if(first===0&&last===children.length-1){
                const additions=[...desired].filter(([pointer])=>pointer.slice(0,pointer.lastIndexOf('/'))===parent&&!doc.dataNode(pointer));
                if(additions.length){
                    const final=migrationMappingSyntax(new Map(additions.map(([pointer,value])=>[segments(pointer).at(-1)!,value])),doc.format,doc.newline);
                    const edit=syntaxEdit(doc,parent,final);removal.range[0]=edit.range[0];removal.range[1]=edit.range[1];replacement=edit.replacement;
                    for(const [pointer]of additions)desired.delete(pointer);
                }
            }
            if(capture!==undefined&&parent===capture){
                const bounds=doc.node(capture).range;
                // Bound the final edit, including a whole-mapping replacement.
                // A detached block mapping starts after its parent's sequence
                // marker. That marker belongs to the retained parent, never
                // to the copied mapping's first-field omission.
                if(removal.range[0]<bounds[0]){
                    const prefix=doc.text.slice(removal.range[0],bounds[0]);
                    if(/^[ \t]*(?:-[ \t]*)*$/.test(prefix)){
                        if(replacement.startsWith(prefix))replacement=replacement.slice(prefix.length);
                        else if(replacement.startsWith(prefix.trimEnd()+doc.newline))replacement=replacement.slice(prefix.trimEnd().length+doc.newline.length);
                        removal.range[0]=bounds[0];
                    }
                }
                if(removal.range[1]>bounds[1]&&/^[ \t\r\n]*$/.test(doc.text.slice(bounds[1],removal.range[1])))removal.range[1]=bounds[1];
            }
            if(doc.format==='yaml'){
                const notes=doc.comments(parent,true).filter(range=>range[0]>=removal.range[0]&&range[1]<=removal.range[1]&&
                    !transferredComments?.has(range[0])&&!removal.retained?.some(retained=>range[0]>=retained[0]&&range[1]<=retained[1]));
                if(notes.length){
                    const depth=doc.indent(doc.node(parent).range[0])+(doc.node(parent).flow?2:0),indent=' '.repeat(depth);
                    replacement=(doc.node(parent).flow?doc.newline+indent:indent)+notes.map(range=>doc.text.slice(...range)).join(doc.newline+indent)+doc.newline+(doc.node(parent).flow||replacement?indent:'')+replacement;
                }
            }
            removalEdits.push({pointer:parent+'/'+escape(children[first]),range:[...removal.range],replacement});first=last;
        }
    }
    edits.push(...removalEdits);
    for(const anchor of anchors){
        if(anchor.range&&[...aliases.map(alias=>alias.range),...removalEdits.map(edit=>edit.range)].some(range=>anchor.range![0]>=range[0]&&anchor.range![1]<=range[1]))continue;
        if(!anchor.range||doc.text.slice(...anchor.range)!=='&'+anchor.name)fail(anchor.node.pointer,'The captured anchor has no unique concrete-syntax property token');
        const separator=anchor.node.key&&doc.text.slice(doc.lineStart(anchor.range![0]),anchor.range![0]).trim()===''
            ?/^[ \t]+/u.exec(doc.text.slice(anchor.range![1]))?.[0].length??0:0;
        edits.push({pointer:anchor.node.pointer,range:[anchor.range![0],anchor.range![1]+separator],replacement:''});changed.add(anchor.node.pointer);if(capture===undefined||inside(anchor.node.pointer,capture))presentation?.(anchor.node.pointer);
    }

    for(const [pointer,value]of desired){
        if(withinCopy(pointer))continue;
        const edit=syntax(value)?syntaxEdit(doc,pointer,value):doc.valueEdit(pointer,value),parent=pointer.slice(0,pointer.lastIndexOf('/'));
        const tag=syntax(value)?doc.nodes.get(pointer)?.tagRange:undefined;
        if(tag)edits.push({pointer,range:[...tag],replacement:''});
        edits.push({pointer,range:[...edit.range],replacement:edit.replacement,...(!doc.dataNode(pointer)?{parent}:{})});
    }
    for(const [pointer,name]of renamed){
        if(withinCopy(pointer))continue;
        const node=doc.nodes.get(pointer);if(!node?.keyRange)fail(pointer,'A planned member has no captured key');
        edits.push({pointer,range:[...node!.keyRange!],replacement:doc.emit(name,undefined,true)});
    }
    const ordered=edits.sort((a,b)=>a.range[0]-b.range[0]||a.range[1]-b.range[1]||
        (a.parent!==undefined&&a.parent===b.parent&&doc.node(a.parent).kind==='array'?Number(segments(a.pointer).at(-1))-Number(segments(b.pointer).at(-1)):0)||
        segments(b.parent??'').length-segments(a.parent??'').length);
    const bounds=capture===undefined?[0,doc.text.length]:doc.node(capture).range;
    const output:string[]=[];let at=bounds[0];
    for(let index=0;index<ordered.length;index++){
        const edit=ordered[index];
        // A nonempty parent-token edit touching this half-open fragment lies
        // outside it. Insertions at either boundary still belong to the copy.
        if(edit.range[1]<bounds[0]||edit.range[0]>bounds[1]||edit.range[0]<edit.range[1]&&
            (edit.range[1]===bounds[0]||edit.range[0]===bounds[1]))continue;
        if(edit.range[0]<bounds[0]||edit.range[1]>bounds[1])fail(edit.pointer,'A copied subtree edit crosses its captured syntax');
        if(edit.range[0]<at)fail(edit.pointer,'Planned source occurrences overlap');
        output.push(doc.text.slice(at,edit.range[0]),edit.replacement);at=edit.range[1];
        const next=ordered[index+1];
        if(edit.parent!==undefined&&next?.parent===edit.parent&&edit.range[0]===edit.range[1]&&next.range[0]===edit.range[0]){
            const parent=doc.node(edit.parent);if((parent.flow||doc.format==='json')&&!parent.children.size)output.push(', ');
        }
    }
    output.push(doc.text.slice(at,bounds[1]));return {text:output.join(''),changed:[...changed],anchors:sourceAnchors.filter(anchor=>
        anchor.range!==undefined&&anchor.range[0]>=bounds[0]&&anchor.range[1]<=bounds[1]&&
        !definitions.has(anchor.node)&&(!replacesBinding(anchor.node)||keeps(anchor.node))).map(anchor=>anchor.node)};
}
