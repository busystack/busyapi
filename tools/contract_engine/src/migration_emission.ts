import {createScanner,SyntaxKind} from 'jsonc-parser/lib/esm/main.js';
import {SourceDocument,SourceError,escape,segments,RawJsonValue} from './document';
import {outerCommentRanges,sourceValueIdentity,type SourcePlan,type SourceLocation} from './source_plan';
import type {ReferenceGraph,GraphScope} from './reference_graph';

const inside=(pointer:string,parent:string)=>pointer===parent||pointer.startsWith(parent+'/');

// Syntax is a captured fragment plus its already-qualified exact data. It is
// local to final conversion emission; it is neither a parsed working document
// nor an object/number reconstruction of the source.
const capturedSyntax=Symbol('captured conversion syntax');
type MigrationSyntax=Readonly<{[capturedSyntax]:true;text:string;json:string;format:string;indent:number;block:boolean;blockScalar:boolean;flowSafe:boolean;leading:readonly string[];comments:readonly string[];flowText?:string;unchanged?:boolean}>;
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
export function capturedMigrationSyntax(doc:SourceDocument,pointer:string,wholeDocument=false):MigrationSyntax {
 const node=doc.nodes.get(pointer),data=doc.dataNode(pointer);
 if(!data)throw new SourceError('migration.emission','A planned copy has no captured value');
 if(!node||node.alias){const json=doc.dataJson(pointer);return {[capturedSyntax]:true,text:json,json,format:'json',indent:0,block:false,blockScalar:false,flowSafe:true,leading:[],comments:[],unchanged:true};}
 const emitted=emitMigrationDocument(doc,new Map(),new Map(),new Map(),new Set(),pointer,undefined,wholeDocument);
 const prefix=node.tagRange?doc.text.slice(...node.tagRange)+' ':'';
 return {[capturedSyntax]:true,text:prefix+emitted.text,json:doc.dataJson(pointer),format:doc.format,indent:doc.indent(node.range[0]),unchanged:true,
  block:!node.flow&&['object','array'].includes(node.kind),blockScalar:node.style?.startsWith('BLOCK_')===true,
  flowSafe:node.flow||node.style?.startsWith('QUOTE_')===true||node.kind==='scalar'&&typeof node.value!=='string',
  leading:outerCommentRanges(doc,pointer,true).map(range=>doc.text.slice(...range)),
  comments:[...new Map([...outerCommentRanges(doc,pointer,true),...doc.comments(pointer,true)].map(range=>[range[0],range])).values()].sort((a,b)=>a[0]-b[0]).map(range=>doc.text.slice(...range))};
}
/** Render one already-qualified captured occurrence. This is the immutable
 * output compiler's CST boundary; it returns exact syntax/data without a
 * working SourceDocument, source update or provenance advancement. */
export function plannedMigrationSyntax(doc:SourceDocument,pointer:string,values:ReadonlyMap<string,unknown>,
 names:ReadonlyMap<string,string>,omissions:ReadonlySet<string>,json:string,transferredComments?:ReadonlySet<number>,wholeDocument=false):ReturnType<typeof capturedMigrationSyntax> {
 const original=capturedMigrationSyntax(doc,pointer,wholeDocument),node=doc.nodes.get(pointer);
 if(!node||node.alias)return {...original,text:json,json,format:'json',indent:0,block:false,blockScalar:false,flowSafe:true,leading:[],comments:[],unchanged:json===original.json};
 const emitted=emitMigrationDocument(doc,values,names,new Map(),omissions,pointer,transferredComments,wholeDocument);
 const fragment=doc.format==='yaml'?emitted.text.replace(new RegExp('^[ \\t]{1,'+Math.max(1,doc.indent(node.range[0]))+'}'),''):emitted.text;
 return {...original,text:(node.tagRange?doc.text.slice(...node.tagRange)+' ':'')+fragment,json,unchanged:json===original.json};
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
 const json=joinedSyntax(['{',joinedSyntax((function*(){for(const [name,value]of fields)yield JSON.stringify(name)+':'+rawValue(value);})(),',',maximumBytes),'}'],'',maximumBytes);
 if(format==='json')return {[capturedSyntax]:true,text:json,json,format,indent:0,block:false,blockScalar:false,flowSafe:true,leading:[],comments:[]};
 const text=fields.size?joinedSyntaxLines((function*(){for(const [name,value]of fields){
  const field=syntax(value)?value:undefined,block=field?.block===true;
  const body=field?relativeSyntax(field,newline):rawValue(value),notes=field?.leading.length?field.leading.join(newline)+newline:'';
  yield block?notes+JSON.stringify(name)+':'+newline+'  '+indentSyntax(body,2,newline):notes+JSON.stringify(name)+': '+body;
 }})(),newline,maximumBytes):'{}';
 const flowText=joinedSyntax(['{',joinedSyntax((function*(){for(const [name,value]of fields)yield JSON.stringify(name)+': '+(syntax(value)?flowSyntax(value,newline):rawValue(value));})(),', ',maximumBytes),'}'],'',maximumBytes);
 return {[capturedSyntax]:true,text,json,format,indent:0,block:fields.size>0,blockScalar:false,flowSafe:fields.size===0,leading:[],comments:[],flowText};
}
export function migrationArraySyntax(members:readonly unknown[],format:string,newline:string,maximumBytes=syntaxByteLimit):MigrationSyntax {
 const json=joinedSyntax(['[',joinedSyntax((function*(){for(const member of members)yield rawValue(member);})(),',',maximumBytes),']'],'',maximumBytes);
 if(format==='json'||!members.length)return {[capturedSyntax]:true,text:json,json,format,indent:0,block:false,blockScalar:false,flowSafe:true,leading:[],comments:[]};
 const text=joinedSyntaxLines((function*(){for(const value of members){
  const field=syntax(value)?value:undefined,body=field?relativeSyntax(field,newline):rawValue(value),notes=field?.leading.length?field.leading.join(newline)+newline:'';
  yield notes+'- '+(field?.blockScalar?body:indentSyntax(body,2,newline)).replace(/[ \t]+$/,'');
 }})(),newline,maximumBytes);
 const flowText=joinedSyntax(['[',joinedSyntax((function*(){for(const value of members)yield syntax(value)?flowSyntax(value,newline):rawValue(value);})(),', ',maximumBytes),']'],'',maximumBytes);
 return {[capturedSyntax]:true,text,json,format,indent:0,block:true,blockScalar:false,flowSafe:false,leading:[],comments:[],flowText};
}

/** Family rules qualify meaning against a captured document. They return
 * these occurrences without changing the capture inspected by other rules. */
export type MigrationFieldPlan=Readonly<
    {kind:'rename';source:SourceLocation;name:string}|
    {kind:'value';source:SourceLocation;value:unknown}|
    {kind:'omit';source:SourceLocation}|
    {kind:'copy';source:SourceLocation;output:SourceLocation;scope?:GraphScope;context?:ReferenceGraph;captured?:SourceDocument;shallow?:boolean;binding?:'neutral'|'additional'|'none';view?:Readonly<{subject:'request'|'response';property:boolean}>;emit?:false}|
    {kind:'preserve';source:SourceLocation;scope:GraphScope;context:ReferenceGraph;layout:'array-item'|'response-header';label:string;captured?:SourceDocument}|
    {kind:'retain';source:SourceLocation;origin:SourceLocation;label:string;context:ReferenceGraph;captured?:SourceDocument;omit?:false}
>;

export type MigrationPlannedHistory=Readonly<{
    writes:readonly Readonly<{source:SourceLocation;value:unknown}>[];
    copies:readonly Readonly<{source:SourceLocation;output:SourceLocation;shallow?:boolean;excluded?:ReadonlySet<string>;emit?:boolean;scope?:GraphScope;context?:ReferenceGraph;captured?:SourceDocument;binding?:'neutral'|'additional'|'none';view?:Readonly<{subject:'request'|'response';property:boolean}>}>[];
}>;

/** A converted sequence names captured members and their final uses directly.
 * A fresh reference has no claim on the replaced member's source descendants. */
export type MigrationArrayOccurrence=Readonly<{sourcePointer:string;names?:ReadonlyMap<string,string>;reference?:Readonly<{$ref:string}>}>;
function migrationMemberJson(doc:SourceDocument,member:MigrationArrayOccurrence):string {
    if(member.reference)return JSON.stringify(member.reference);
    const node=doc.dataNode(member.sourcePointer)!;
    if(!member.names?.size)return doc.dataJson(member.sourcePointer);
    return '{'+[...node.children.keys()].map(name=>JSON.stringify(member.names?.get(name)??name)+':'+doc.dataJson(member.sourcePointer+'/'+escape(name))).join(',')+'}';
}
function migrationSequenceEdit(doc:SourceDocument,pointer:string,members:readonly MigrationArrayOccurrence[]):Readonly<{range:[number,number];replacement:string}> {
    const target=doc.nodes.get(pointer);
    if(!target)throw new SourceError('migration.sequence.ownership','A sequence requires a captured physical occurrence');
    const flow=doc.format==='json'||target.flow||target.alias!==undefined;
    const indent=doc.indent(target.range[0]),newline=doc.newline;
    const reindent=(text:string,before:number,after:number)=>text.replace(/(?:\r\n|\r|\n)([ \t]*)/g,(match,space,offset)=>
        newline+(offset+match.length===text.length?'':' '.repeat(after)+space.slice(Math.min(before,space.length))));
    const anchors=doc.sourceAnchors(),aliases=[...doc.nodes.values()].filter(node=>node.alias);
    const captureMember=(pointer:string)=>{
        const occurrence=doc.nodes.get(pointer),node=occurrence?.alias?doc.dataNode(pointer):occurrence;
        const sourcePointer=node?.pointer??pointer,comments=occurrence?outerCommentRanges(doc,pointer,true).map(range=>doc.text.slice(...range)):[];
        const edits:{range:readonly number[];value:string}[]=[];
        if(node&&!node.alias){
            for(const anchor of anchors)if(anchor.range&&anchor.range[0]>=node.range[0]&&anchor.range[1]<=node.range[1]){
                const separator=anchor.node.key&&doc.text.slice(doc.lineStart(anchor.range[0]),anchor.range[0]).trim()===''
                    ?/^[ \t]+/u.exec(doc.text.slice(anchor.range[1]))?.[0].length??0:0;
                edits.push({range:[anchor.range[0],anchor.range[1]+separator],value:''});
            }
            for(const alias of aliases)if(inside(alias.pointer,sourcePointer))edits.push({range:alias.range,value:doc.dataJson(alias.pointer)});
        }
        return {node,sourcePointer,comments,edits};
    };
    const captured=new Map<string,ReturnType<typeof captureMember>>();
    const fragments=members.map(member=>{
        let source=captured.get(member.sourcePointer);if(!source){source=captureMember(member.sourcePointer);captured.set(member.sourcePointer,source);}
        const {node,comments}=source;
        if(member.reference||!node||node.alias)return {raw:migrationMemberJson(doc,member),comments};
        const edits=[...source.edits];
        for(const [before,after]of member.names??[]){
            const field=doc.nodes.get(source.sourcePointer+'/'+escape(before));
            if(!field?.keyRange)throw new SourceError('migration.sequence.ownership','A renamed sequence binding has no captured key');
            edits.push({range:field.keyRange,value:doc.emit(after,undefined,true)});
        }
        let raw='',at=node.range[0];
        for(const edit of edits.sort((a,b)=>a.range[0]-b.range[0])){
            if(edit.range[0]<at)throw new SourceError('migration.sequence.ownership','Captured sequence token edits overlap');
            raw+=doc.text.slice(at,edit.range[0])+edit.value;at=edit.range[1];
        }
        raw+=doc.text.slice(at,node.range[1]);
        if(node.implicitFlow)raw='{'+raw+'}';
        if(doc.format==='yaml')raw=reindent(raw,doc.indent(node.range[0]),indent+2);
        return {raw,comments};
    });
    let replacement:string;
    if(doc.format==='json')replacement='['+fragments.map(fragment=>fragment.raw).join(',')+']';
    else if(flow){
        const multiline=fragments.some(fragment=>fragment.comments.length||/[\r\n]/.test(fragment.raw));
        replacement=multiline?'['+fragments.map(fragment=>newline+' '.repeat(indent+2)+
            (fragment.comments.length?fragment.comments.join(newline+' '.repeat(indent+2))+newline+' '.repeat(indent+2):'')+fragment.raw).join(',')+newline+' '.repeat(indent)+']':
            '['+fragments.map(fragment=>fragment.raw).join(', ')+']';
    }else replacement=fragments.map((fragment,index)=>(index?' '.repeat(indent):'')+
        (fragment.comments.length?fragment.comments.join(newline+' '.repeat(indent))+newline+' '.repeat(indent):'')+'- '+fragment.raw+
        (/[\r\n]$/.test(fragment.raw)?'':newline)).join('');
    if(!members.length)replacement='[]'+(doc.text.slice(...target.range).match(/(?:\r\n|\r|\n)$/)?.[0]??'');
    return {range:[...target.range],replacement};
}

/** Emit relocation fields from one immutable capture. Alias copies receive
 * their requested descendants while being emitted; there is no expanded
 * working document, intermediate parse or coordinate repair. */
export function emitMigrationDocument(doc:SourceDocument,values:ReadonlyMap<string,unknown>,names:ReadonlyMap<string,string>=new Map(),sequences:ReadonlyMap<string,readonly MigrationArrayOccurrence[]>=new Map(),omissions:ReadonlySet<string>=new Set(),capture?:string,transferredComments?:ReadonlySet<number>,wholeDocument=false):Readonly<{text:string;changed:readonly string[]}> {
    if(wholeDocument&&capture!=='')throw new SourceError('migration.emission','Only a complete delivered document can retain untouched YAML aliases');
    if(omissions.has('')){
        if([...values.keys(),...names.keys(),...sequences.keys()].some(pointer=>pointer!==''))throw new SourceError('migration.emission','A retired fragment root cannot also own live child edits');
        return {text:doc.replace(...doc.root.range,'{}'),changed:['']};
    }
    omissions=new Set([...omissions].filter(pointer=>doc.dataNode(pointer)&&![...omissions].some(parent=>parent!==pointer&&inside(pointer,parent))));
    const desired=new Map([...values].filter(([pointer,value])=>doc.dataNode(pointer)?.value!==value));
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
    if(capture===undefined&&!desired.size&&!renamed.size&&!sequences.size&&!omissions.size)return {text:doc.text,changed:[]};
    type Edit={pointer:string;range:[number,number];replacement:string;parent?:string};
    const edits:Edit[]=[],changed=new Set<string>([...desired.keys(),...renamed.keys(),...sequences.keys(),...omissions]);
    const fail=(pointer:string,message:string):never=>{
        const range=doc.dataNode(pointer)?.range??doc.root.range;
        throw new SourceError('migration.emission',message,range,'unsupported',{resource:doc.id,pointer,range});
    };
    const requests=[...desired.keys(),...renamed.keys(),...sequences.keys(),...omissions];
    for(const pointer of requests)doc.assertSafe(pointer);
    const replaced=(pointer:string)=>[...desired.keys()].some(parent=>inside(pointer,parent));
    const sourceAnchors=doc.sourceAnchors(),detached=capture!==undefined&&!wholeDocument;
    const anchors=sourceAnchors.filter(anchor=>!replaced(anchor.node.pointer)&&(detached&&inside(anchor.node.pointer,capture!)||requests.some(pointer=>anchor.node.key?
        renamed.has(pointer)&&anchor.node.pointer===pointer||[...sequences.keys(),...omissions].some(root=>inside(anchor.node.pointer,root)):
        inside(pointer,anchor.node.pointer)||[...sequences.keys(),...omissions].some(root=>inside(anchor.node.pointer,root)))));
    const definitions=new Set(anchors.map(anchor=>anchor.node));
    const replacedDefinitions=new Set(wholeDocument?sourceAnchors.filter(anchor=>replaced(anchor.node.pointer)).map(anchor=>anchor.node):[]);
    const aliases=[...doc.nodes.values()].filter(node=>node.alias&&!replaced(node.pointer)&&![...sequences.keys(),...omissions].some(root=>inside(node.pointer,root))&&
        (detached?inside(node.pointer,capture!):definitions.has(node.alias)||replacedDefinitions.has(node.alias)||requests.some(pointer=>inside(pointer,node.pointer))));
    const copied=new Set(aliases.map(node=>node.pointer));
    const withinCopy=(pointer:string)=>[...copied].some(parent=>inside(pointer,parent));
    let expandedBytes=0;
    for(const alias of aliases){
        let work=0;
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
            if(sequences.has(pointer))text='['+sequences.get(pointer)!.map(member=>migrationMemberJson(doc,member)).join(',')+']';
            if(desired.has(pointer)){const value=desired.get(pointer);text=rawValue(value);}
            return {text,bytes};
        };
        const value=render(alias.pointer);expandedBytes+=value.bytes;
        if(expandedBytes>8*1024*1024)throw new SourceError('limit.migration.yaml','Alias ownership copies exceed 8 MiB',alias.range,'unsupported',{resource:doc.id,pointer:alias.pointer,range:alias.range});
        edits.push({pointer:alias.pointer,range:[...alias.range],replacement:value.text});changed.add(alias.pointer);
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
            if(capture!==undefined&&parent===capture){
                const bounds=doc.node(capture).range;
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
            if(first===0&&last===children.length-1){
                const additions=[...desired].filter(([pointer])=>pointer.slice(0,pointer.lastIndexOf('/'))===parent&&!doc.dataNode(pointer));
                if(additions.length){
                    const raw='{'+additions.map(([pointer,value])=>JSON.stringify(segments(pointer).at(-1)!)+':'+rawValue(value)).join(',')+'}';
                    replacement=replacement.replace('{}',raw);for(const [pointer]of additions)desired.delete(pointer);
                }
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
    const sequenceRanges=[...sequences.keys()].map(pointer=>doc.nodes.get(pointer)?.range).filter((range):range is [number,number]=>range!==undefined);
    for(const anchor of anchors){
        if(anchor.range&&[...sequenceRanges,...aliases.map(alias=>alias.range),...removalEdits.map(edit=>edit.range)].some(range=>anchor.range![0]>=range[0]&&anchor.range![1]<=range[1]))continue;
        if(!anchor.range||doc.text.slice(...anchor.range)!=='&'+anchor.name)fail(anchor.node.pointer,'The captured anchor has no unique concrete-syntax property token');
        const separator=anchor.node.key&&doc.text.slice(doc.lineStart(anchor.range![0]),anchor.range![0]).trim()===''
            ?/^[ \t]+/u.exec(doc.text.slice(anchor.range![1]))?.[0].length??0:0;
        edits.push({pointer:anchor.node.pointer,range:[anchor.range![0],anchor.range![1]+separator],replacement:''});changed.add(anchor.node.pointer);
    }

    for(const [pointer,members]of sequences){
        if(withinCopy(pointer))continue;const edit=migrationSequenceEdit(doc,pointer,members);
        edits.push({pointer,range:edit.range,replacement:edit.replacement});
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
        const edit=ordered[index];if(edit.range[1]<bounds[0]||edit.range[0]>bounds[1])continue;
        if(edit.range[0]<bounds[0]||edit.range[1]>bounds[1])fail(edit.pointer,'A copied subtree edit crosses its captured syntax');
        if(edit.range[0]<at)fail(edit.pointer,'Planned source occurrences overlap');
        output.push(doc.text.slice(at,edit.range[0]),edit.replacement);at=edit.range[1];
        const next=ordered[index+1];
        if(edit.parent!==undefined&&next?.parent===edit.parent&&edit.range[0]===edit.range[1]&&next.range[0]===edit.range[0]){
            const parent=doc.node(edit.parent);if((parent.flow||doc.format==='json')&&!parent.children.size)output.push(', ');
        }
    }
    output.push(doc.text.slice(at,bounds[1]));return {text:output.join(''),changed:[...changed]};
}
/** Emit the final sequence once from captured members. No member is ever
     * retired, copied to a temporary slot or reparsed before its final index. */
export function emitMigrationSequence(source:SourcePlan,pointer:string,members:readonly MigrationArrayOccurrence[]):void {
        const captured=source.doc,node=captured.dataNode(pointer);
        if(node?.kind!=='array'||members.length>2048||members.some(member=>
            ![...node.children.keys()].some(index=>pointer+'/'+index===member.sourcePointer)))
            throw new SourceError('migration.sequence.ownership','Sequence expansion requires bounded captured immediate members');
        const expected=members.map(member=>member.reference?JSON.stringify(member.reference):
            '{'+[...captured.dataNode(member.sourcePointer)!.children.keys()].map(name=>JSON.stringify(member.names?.get(name)??name)+':'+sourceValueIdentity(captured,member.sourcePointer+'/'+escape(name))).join(',')+'}');
        const emitted=emitMigrationDocument(captured,new Map(),new Map(),new Map([[pointer,members]]));
        try{source.doc=new SourceDocument(emitted.text,source.original.id);}
        catch(error){
            if(error instanceof SourceError&&!error.source)error.source={resource:captured.id,pointer,range:node.range};
            throw error;
        }
        for(const [index,value]of expected.entries())if(sourceValueIdentity(source.doc,pointer+'/'+index)!==value)
            throw new SourceError('migration.fidelity','A final sequence member changed its captured exact meaning');
        const uses=new Map<string,{index:number;member:MigrationArrayOccurrence}[]>();
        for(const [index,member]of members.entries()){
            const variants=uses.get(member.sourcePointer)??[];variants.push({index,member});uses.set(member.sourcePointer,variants);
        }
        for(const values of source.originSets()){
            const capturedUses=[...values].filter(at=>at!==pointer&&inside(at,pointer));
            for(const at of capturedUses)values.delete(at);
            for(const at of capturedUses){
                const tail=at.slice(pointer.length+1).split('/'),sourcePointer=pointer+'/'+tail.shift()!;
                for(const {index,member}of uses.get(sourcePointer)??[])if(!member.reference){
                    const suffix=[...tail];if(suffix.length){const name=segments('/'+suffix[0])[0];suffix[0]=escape(member.names?.get(name)??name);}
                    values.add(pointer+'/'+index+(suffix.length?'/'+suffix.join('/'):''));
                }
            }
        }
        for(const [index,member]of members.entries())if(member.reference)for(const at of [pointer+'/'+index,pointer+'/'+index+'/$ref'])
            source.origins.set(at,new Set([at]));
        source.presentationChanges.push(...emitted.changed);
    }

/** Transitional admission for callers not yet using the complete occurrence
 * compiler. One qualified batch emits together, then updates their existing
 * SourcePlan view. This adapter must leave with those callers: it does not
 * replace the pipeline's remaining changed-stage provenance composition. */
export function emitMigrationFields(plans:readonly MigrationFieldPlan[],sources:ReadonlyMap<string,SourcePlan>,owners:import('./migration_schema_owners').MigrationSchemaOwners,sequencePlans:readonly Readonly<{source:SourceLocation;members:readonly MigrationArrayOccurrence[];graph?:ReferenceGraph;scope?:GraphScope}>[]=[]):boolean {
    if(!plans.length&&!sequencePlans.length)return false;
    const captures=new Map([...sources].map(([resource,source])=>[resource,source.doc]));
    type Changes={values:Map<string,unknown>;names:Map<string,string>;omissions:Set<string>;sequences:Map<string,readonly MigrationArrayOccurrence[]>};
    const changes=new Map<string,Changes>(),copies:MigrationPlannedHistory['copies'][number][]=[],retained=new Set<string>(),preserved=new Set<string>();
    const expectedCopies=new Map<MigrationPlannedHistory['copies'][number],string>();
    const selected=(resource:string):Changes=>{
        let value=changes.get(resource);if(!value){value={values:new Map(),names:new Map(),omissions:new Set(),sequences:new Map()};changes.set(resource,value);}return value;
    };
    const write=(source:SourceLocation,value:unknown)=>{
        const values=selected(source.resource).values;
        if(values.has(source.pointer)&&JSON.stringify(values.get(source.pointer))!==JSON.stringify(value))
            throw new SourceError('migration.emission','One qualified field has conflicting final values');
        values.set(source.pointer,value);
    };
    for(const plan of plans){
        if(plan.kind==='value')write(plan.source,plan.value);
        else if(plan.kind==='rename'){
            const names=selected(plan.source.resource).names,previous=names.get(plan.source.pointer);
            if(previous!==undefined&&previous!==plan.name)throw new SourceError('migration.emission','One qualified field has conflicting final names');
            names.set(plan.source.pointer,plan.name);
        }else if(plan.kind==='omit'){
            selected(plan.source.resource).omissions.add(plan.source.pointer);
        }else if(plan.kind==='copy'){
            copies.push({...plan,emit:plan.emit!==false&&!plan.shallow});
        }else if(plan.kind==='preserve'){
            const identity=JSON.stringify([plan.context.root,plan.source,plan.scope.kind,plan.scope.family,plan.scope.dialect,plan.scope.base,plan.scope.schemaParent,plan.layout]);
            if(preserved.has(identity))continue;preserved.add(identity);
            const occurrence=owners.planPreservedOccurrence(plan.scope,plan.captured??captures.get(plan.source.resource)!,plan.source.pointer,plan.label,plan.layout,plan.context);
            for(const field of occurrence.writes)write(field.source,field.value);copies.push(...occurrence.copies);
        }else{
            const id=JSON.stringify(plan.source);if(retained.has(id))continue;retained.add(id);
            const history=owners.planNativeHistory(plan.origin,plan.captured??captures.get(plan.source.resource)!,plan.source.pointer,plan.label,plan.context);
            if(plan.omit!==false)selected(plan.source.resource).omissions.add(plan.source.pointer);
            for(const field of history.writes)write(field.source,field.value);
            copies.push(...history.copies);
        }
    }
    for(const plan of sequencePlans){
        const locations=plan.scope?owners.materialLocations(plan.scope).filter(material=>!owners.retainedValue(material.location)):
            [{source:sources.get(plan.source.resource)!,location:plan.source}];
        for(const {source,location}of locations){
            const pointer=source.current(location.pointer);if(pointer===undefined)continue;
            const members=plan.members.map(member=>({...member,sourcePointer:pointer+member.sourcePointer.slice(plan.source.pointer.length)}));
            const captured=captures.get(source.doc.id)!,array=captured.dataNode(pointer);
            if(array?.kind!=='array'||members.length>2048||members.some(member=>!array.children.has(segments(member.sourcePointer).at(-1)!)||member.sourcePointer.slice(0,member.sourcePointer.lastIndexOf('/'))!==pointer))
                throw new SourceError('migration.sequence.ownership','Final membership requires bounded immediate captured array members');
            const sequences=selected(source.doc.id).sequences,previous=sequences.get(pointer);
            const identity=(members:readonly MigrationArrayOccurrence[])=>JSON.stringify(members.map(member=>[member.sourcePointer,[...member.names??[]],member.reference]));
            if(previous&&identity(previous)!==identity(members))throw new SourceError('migration.sequence.ownership','One final native array has conflicting captured membership plans');
            sequences.set(pointer,members);
        }
    }
    for(const copy of copies)if(copy.scope&&copy.context&&copy.binding!=='none')owners.bindEmittedOccurrence(copy.scope,copy.context,copy.source,copy.output,copy.binding==='additional');
    for(const copy of copies)if(copy.scope&&copy.context)for(const [relative,effect]of owners.fieldEffects(copy.context,copy.scope)){
        const field={resource:copy.output.resource,pointer:copy.output.pointer+relative};
        if(effect.kind==='omit')selected(field.resource).omissions.add(field.pointer);
        else if(effect.kind==='value')write(field,effect.value);
        else selected(field.resource).names.set(field.pointer,effect.name);
    }
    for(const copy of copies)if(copy.emit&&copy.scope&&copy.context&&!copy.shallow&&copy.binding!=='none'){
        const scope=copy.scope,context=copy.context,doc=copy.captured??captures.get(copy.source.resource)!;
        for(const edge of context.entryReferences()){
            if(edge.resolution!=='resolved'||edge.resource!==scope.resource||!inside(edge.pointer,scope.pointer)||
                edge.connection&&edge.connection!=='operationRef'&&!(edge.connection==='discriminator'&&edge.targetUri!==undefined))continue;
            const field=edge.pointer+'/'+escape(edge.keyword),at=copy.source.pointer+field.slice(scope.pointer.length);
            if(doc.dataNode(at)?.value!==edge.value)continue;
            const target=owners.entryOwner(context.root,{resource:edge.targetResource!,pointer:edge.targetPointer!},edge.kind);
            write({resource:copy.output.resource,pointer:copy.output.pointer+field.slice(scope.pointer.length)},
                edge.keyword==='$dynamicRef'&&edge.dynamic?new URL(edge.value,edge.base).href:target.resource+'#'+encodeURI(target.pointer).replaceAll('#','%23').replaceAll('?','%3F'));
        }
        for(const schema of context.entryScopes())if(schema.kind==='schema'&&schema.resource===scope.resource&&inside(schema.pointer,scope.pointer)){
            const field=schema.pointer+'/$id',at=copy.source.pointer+field.slice(scope.pointer.length);
            if(typeof doc.dataNode(at)?.value==='string')write({resource:copy.output.resource,pointer:copy.output.pointer+field.slice(scope.pointer.length)},schema.base);
        }
    }
    for(const copy of copies)if(copy.emit&&!copy.shallow){
        const inherited=changes.get(copy.source.resource);if(!inherited)continue;
        const target=selected(copy.output.resource),project=(pointer:string)=>copy.output.pointer+pointer.slice(copy.source.pointer.length);
        for(const [pointer,value]of [...inherited.values])if(pointer!==copy.source.pointer&&inside(pointer,copy.source.pointer)&&!target.values.has(project(pointer)))target.values.set(project(pointer),value);
        for(const [pointer,name]of [...inherited.names])if(pointer!==copy.source.pointer&&inside(pointer,copy.source.pointer)&&!target.names.has(project(pointer)))target.names.set(project(pointer),name);
        for(const pointer of [...inherited.omissions])if(pointer!==copy.source.pointer&&inside(pointer,copy.source.pointer))target.omissions.add(project(pointer));
    }
    const logical=new Map([...changes].map(([resource,fields])=>[resource,{values:new Map(fields.values),names:new Map(fields.names),omissions:new Set(fields.omissions),sequences:new Map(fields.sequences)}]));
    for(const copy of copies)if(copy.emit&&!copy.shallow){const raw=(copy.captured??captures.get(copy.source.resource)!).dataJson(copy.source.pointer);expectedCopies.set(copy,raw);write(copy.output,new RawJsonValue(raw));}
    for(const [resource,source]of sources)if(!captures.has(resource))captures.set(resource,source.doc);
    const origins=new Map([...sources].map(([resource,source])=>[resource,{
        own:new Map([...source.origins].map(([origin,locations])=>[origin,[...locations]])),
        foreign:new Map([...source.foreignOrigins].map(([origin,locations])=>[origin,[...locations]])),
    }]));
    for(const copy of [...copies].filter(copy=>copy.emit&&!copy.shallow).sort((a,b)=>b.output.pointer.length-a.output.pointer.length)){
        const fields=selected(copy.output.resource),doc=copy.captured??captures.get(copy.source.resource)!;
        const nestedValues=new Map([...fields.values].filter(([pointer])=>pointer!==copy.output.pointer&&inside(pointer,copy.output.pointer))),
            nestedNames=new Map([...fields.names].filter(([pointer])=>inside(pointer,copy.output.pointer))),
            nestedOmissions=new Set([...fields.omissions].filter(pointer=>pointer!==copy.output.pointer&&inside(pointer,copy.output.pointer)));
        const render=(sourcePointer:string|undefined,outputPointer:string):string=>{
            const replacement=nestedValues.get(outputPointer);if(replacement!==undefined)return rawValue(replacement);
            const node=sourcePointer===undefined||nestedOmissions.has(outputPointer)?undefined:doc.dataNode(sourcePointer);
            if(!node||node.kind==='object'){
                const existing=new Set<string>(),parts:string[]=[];
                for(const name of node?.children.keys()??[]){
                    const at=outputPointer+'/'+escape(name);existing.add(at);
                    if(nestedOmissions.has(at)&&![...nestedValues.keys()].some(value=>inside(value,at)))continue;
                    parts.push(JSON.stringify(nestedNames.get(at)??name)+':'+render(nestedOmissions.has(at)?undefined:sourcePointer!+'/'+escape(name),at));
                }
                const added=new Set([...nestedValues.keys()].filter(at=>at.startsWith(outputPointer+'/')).map(at=>at.slice(outputPointer.length+1).split('/')[0]));
                for(const name of added){const at=outputPointer+'/'+name;if(!existing.has(at))parts.push(JSON.stringify(segments('/'+name)[0])+':'+render(undefined,at));}
                return '{'+parts.join(',')+'}';
            }
            if(node.kind==='array')return '['+[...node.children.keys()].map(name=>render(sourcePointer+'/'+name,outputPointer+'/'+name)).join(',')+']';
            return doc.dataJson(sourcePointer);
        };
        const raw=render(copy.source.pointer,copy.output.pointer);expectedCopies.set(copy,raw);
        const physical=doc.nodes.get(copy.source.pointer);
        if(physical&&!physical.alias){
            const sourcePointer=(pointer:string)=>copy.source.pointer+pointer.slice(copy.output.pointer.length);
            const mappedValues=new Map([...nestedValues].map(([pointer,value])=>[sourcePointer(pointer),value]));
            const mappedNames=new Map([...nestedNames].map(([pointer,name])=>[sourcePointer(pointer),name]));
            const mappedOmissions=new Set([...nestedOmissions].map(sourcePointer));
            const emitted=emitMigrationDocument(doc,mappedValues,mappedNames,new Map(),mappedOmissions,copy.source.pointer);
            const prefix=physical.tagRange?doc.text.slice(...physical.tagRange)+' ':'';
            fields.values.set(copy.output.pointer,{[capturedSyntax]:true,text:prefix+emitted.text,json:raw,format:doc.format,
                indent:doc.indent(physical.range[0]),block:!physical.flow&&['object','array'].includes(physical.kind),
                blockScalar:physical.style?.startsWith('BLOCK_')===true,flowSafe:physical.flow||physical.style?.startsWith('QUOTE_')===true||physical.kind==='scalar'&&typeof physical.value!=='string',
                leading:outerCommentRanges(doc,copy.source.pointer,true).map(range=>doc.text.slice(...range)),
                comments:[...new Map([...outerCommentRanges(doc,copy.source.pointer,true),...doc.comments(copy.source.pointer,true)].map(range=>[range[0],range])).values()].sort((a,b)=>a[0]-b[0]).map(range=>doc.text.slice(...range)),
            } satisfies MigrationSyntax);
        }else fields.values.set(copy.output.pointer,new RawJsonValue(raw));
        for(const pointer of nestedValues.keys())fields.values.delete(pointer);
        for(const pointer of nestedNames.keys())fields.names.delete(pointer);
        for(const pointer of nestedOmissions)fields.omissions.delete(pointer);
    }
    const output=new Map<string,SourceDocument>();
    for(const [resource,fields]of changes){
        const source=sources.get(resource)!,capture=captures.get(resource)!;
        const emitted=emitMigrationDocument(capture,fields.values,fields.names,fields.sequences,fields.omissions);
        owners.admit(source,1,emitted.text.length);
        try{output.set(resource,new SourceDocument(emitted.text,resource));}
        catch(error){if(error instanceof SourceError&&!error.source)error.source={resource,pointer:'',range:capture.root.range};throw error;}
        source.presentationChanges.push(...emitted.changed);
    }
    for(const [resource,fields]of changes)for(const [pointer,members]of fields.sequences){
        const before=captures.get(resource)!,after=output.get(resource)??before;
        for(const [index,member]of members.entries())if(exactDataIdentity(migrationMemberJson(before,member))!==sourceValueIdentity(after,pointer+'/'+index))
            throw new SourceError('migration.fidelity','A final native array member changed its captured exact meaning');
    }
    for(const [copy,raw]of expectedCopies){
        const target=output.get(copy.output.resource)??captures.get(copy.output.resource)!;
        if(exactDataIdentity(raw)!==sourceValueIdentity(target,copy.output.pointer))
            throw new SourceError('migration.fidelity','The copied output does not contain its qualified exact data',undefined,'unsupported',{
                ...copy.source,range:captures.get(copy.source.resource)!.dataNode(copy.source.pointer)!.range,
            });
    }
    for(const copy of copies)if(!copy.shallow&&!copy.emit){
        const target=output.get(copy.output.resource)??captures.get(copy.output.resource)!;
        if(sourceValueIdentity(copy.captured??captures.get(copy.source.resource)!,copy.source.pointer)!==sourceValueIdentity(target,copy.output.pointer))
            throw new SourceError('migration.fidelity','A retained occurrence changed its captured exact meaning',undefined,'unsupported',{
                ...copy.source,range:captures.get(copy.source.resource)!.dataNode(copy.source.pointer)!.range,
            });
    }
    for(const [resource,document]of output)sources.get(resource)!.doc=document;
    const translate=(pointer:string,names:ReadonlyMap<string,string>):string=>{
        let original='',output='';for(const name of segments(pointer)){original+='/'+escape(name);output+='/'+escape(names.get(original)??name);}return output;
    };
    for(const [resource,fields]of logical){
        const source=sources.get(resource)!;
        for(const [map,captured]of [[source.origins,origins.get(resource)!.own],[source.foreignOrigins,origins.get(resource)!.foreign]] as const)
            for(const [origin,locations]of captured){
                const final=map.get(origin)!;final.clear();
                for(const pointer of locations)if(![...fields.omissions].some(root=>inside(pointer,root))&&![...fields.values.keys()].some(root=>root!==pointer&&inside(pointer,root))){
                    const sequence=[...fields.sequences].find(([root])=>pointer!==root&&inside(pointer,root));
                    if(!sequence){final.add(translate(pointer,fields.names));continue;}
                    const [root,members]=sequence,tail=pointer.slice(root.length+1).split('/'),member=root+'/'+tail.shift()!;
                    for(const [index,use]of members.entries())if(use.sourcePointer===member&&!use.reference){
                        const suffix=[...tail];if(suffix.length){const name=segments('/'+suffix[0])[0];suffix[0]=escape(use.names?.get(name)??name);}
                        final.add(translate(root+'/'+index+(suffix.length?'/'+suffix.join('/'):''),fields.names));
                    }
                }
            }
    }
    for(const copy of copies){
        const target=sources.get(copy.output.resource)!,source=sources.get(copy.source.resource)!,captured=origins.get(copy.source.resource)!;
        for(const [foreign,records]of [[false,captured.own],[true,captured.foreign]] as const)for(const [origin,locations]of records)
            for(const pointer of locations)if(copy.shallow?pointer===copy.source.pointer:inside(pointer,copy.source.pointer)){
                const before=copy.output.pointer+pointer.slice(copy.source.pointer.length),fields=logical.get(copy.output.resource);
                if(copy.excluded?.has(before)||[...fields?.omissions??[]].some(root=>inside(before,root))||
                    [...fields?.values.keys()??[]].some(root=>root!==copy.output.pointer&&inside(root,copy.output.pointer)&&root!==before&&inside(before,root))||
                    copies.some(other=>other!==copy&&other.emit&&!other.shallow&&other.output.resource===copy.output.resource&&
                        other.output.pointer!==copy.output.pointer&&inside(other.output.pointer,copy.output.pointer)&&inside(before,other.output.pointer)))continue;
                const destination=translate(before,fields?.names??new Map());
                const split=foreign?origin.indexOf('#'):-1,identity=foreign?origin.slice(0,split):source.original.id,original=foreign?origin.slice(split+1):origin;
                const own=identity===target.original.id,map=own?target.origins:target.foreignOrigins,key=own?original:identity+'#'+original;
                const values=map.get(key)??new Set<string>();values.add(destination);map.set(key,values);
            }
    }

    for(const [resource,fields]of changes)owners.emittedCoordinates(sources.get(resource)!,[
        ...fields.values.keys(),...fields.sequences.keys(),...[...fields.names].map(([pointer,name])=>translate(pointer,fields.names)),
        ...copies.filter(copy=>copy.output.resource===resource).map(copy=>translate(copy.output.pointer,logical.get(resource)?.names??new Map())).filter(pointer=>sources.get(resource)!.doc.dataNode(pointer)),
    ]);
    return true;
}
