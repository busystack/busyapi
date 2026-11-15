import {escape,segments,SourceError,type SourceDocument} from './document';
import {resolveUri,schemaResourceContextIdentity,type GraphScope,type ReferenceGraph} from './reference_graph';
import type {SourceLocation} from './source_plan';
import {capturedMigrationSyntax,migrationArraySyntax,migrationMappingSyntax,plannedMigrationSyntax,migrationValueJson,migrationValueText,migrationInPlaceSyntax} from './migration_emission';

/** A conversion occurrence names its immutable input and intended output
 * members. A source child is read only when retained; generated children and
 * references already name their final occurrence, never a preparation slot. */
export type MigrationSchemaProjection=Readonly<{identity:string;omitted?:readonly string[];omittedConjunct?:GraphScope;fields?:ReadonlyMap<string,MigrationOutputOccurrence>}>;
export type MigrationOutputSource=Readonly<{document:SourceDocument;pointer:string;context?:ReferenceGraph;scope?:GraphScope;opaque?:true}>;
export type MigrationOutputOccurrence=Readonly<(
    {kind:'captured';document:SourceDocument;pointer:string;context?:ReferenceGraph;scope?:GraphScope;
        view?:Readonly<{subject:'request'|'response';property:boolean}>;opaque?:true;
        fields?:ReadonlyMap<string,MigrationOutputOccurrence>;names?:ReadonlyMap<string,string>;
        omitted?:ReadonlySet<string>;members?:readonly MigrationOutputOccurrence[]}|
    {kind:'mapping';fields:ReadonlyMap<string,MigrationOutputOccurrence>}|
    {kind:'array';members:readonly MigrationOutputOccurrence[]}|
    {kind:'value';value:unknown}|
    {kind:'reference';target:MigrationOutputOccurrence;keyword?:'$ref'|'$dynamicRef';anchor?:string}|
    {kind:'address';target:MigrationOutputOccurrence;keyword?:'$ref'|'$dynamicRef';anchor?:string}
)&{origin?:MigrationOutputSource;origins?:readonly MigrationOutputSource[];nativeKind?:string;namespaces?:ReadonlySet<string>;application?:MigrationSchemaProjection}>;
export type MigrationOutputRoot=Readonly<{source:SourceDocument;resource?:string;occurrence:MigrationOutputOccurrence}>;
export type MigrationOccurrenceLocation=Readonly<{occurrence:MigrationOutputOccurrence;location:SourceLocation}>;
export type MigrationOccurrenceOrigin=Readonly<{
    document:SourceDocument;pointer:string;context?:ReferenceGraph;scope?:GraphScope;opaque:boolean;
    location:SourceLocation;kind?:string;base:string;excluded:ReadonlySet<string>;names:ReadonlyMap<string,string>;shallow:boolean;
}>;
export type MigrationOccurrenceLayout=Readonly<{
    emit:(values?:ReadonlyMap<string,unknown>)=>readonly Readonly<{resource:string;text:string}>[];
    origins:readonly MigrationOccurrenceOrigin[];
    location:(occurrence:MigrationOutputOccurrence)=>SourceLocation;
    base:(occurrence:MigrationOutputOccurrence)=>string;
    semanticAddress:(occurrence:MigrationOutputOccurrence)=>SourceLocation;
    sourceLocation:(location:SourceLocation)=>SourceLocation|undefined;
    capturedLocations:(namespace:string|undefined,source:SourceLocation,scope?:GraphScope)=>readonly SourceLocation[];
    capturedBindings:(namespace:string|undefined,source:SourceLocation,scope?:GraphScope)=>readonly Readonly<{location:SourceLocation;kind?:string;base:string}>[];
}>;

const captured=(document:SourceDocument,pointer:string,owner?:Pick<Extract<MigrationOutputOccurrence,{kind:'captured'}>,'context'|'scope'|'view'|'opaque'>):MigrationOutputOccurrence=>
    Object.freeze({kind:'captured',document,pointer,...owner});
export {captured as capturedMigrationOccurrence};
export const migrationValueOccurrence=(value:unknown):MigrationOutputOccurrence=>Object.freeze({kind:'value',value});
export const migrationAddressOccurrence=(target:MigrationOutputOccurrence,origin?:MigrationOutputSource,keyword:'$ref'|'$dynamicRef'='$ref',anchor?:string):MigrationOutputOccurrence=>Object.freeze({kind:'address',target,keyword,...(anchor?{anchor}:{}),...(origin?{origin}:{})});
export const migrationReferenceOccurrence=(target:MigrationOutputOccurrence,keyword:'$ref'|'$dynamicRef'='$ref',anchor?:string):MigrationOutputOccurrence=>Object.freeze({kind:'reference',target,keyword,...(anchor?{anchor}:{})});

/** Resolve output membership once, then emit from original CST fragments.
 * The local layout table is solely final output addressing: it contains no
 * captured-to-current aliases, transition chains or rewritten source trees.
 * Reusing an asserting occurrence inline is an error; share it by reference. */
export function layoutMigrationOccurrences(roots:readonly MigrationOutputRoot[],placements:readonly MigrationOccurrenceLocation[],
    reference:(target:SourceLocation,from:SourceLocation,keyword:'$ref'|'$dynamicRef',occurrence:MigrationOutputOccurrence,source:MigrationOutputOccurrence)=>string,
    limits:Readonly<{occurrences?:number;bytes?:number}>={},identifiers:ReadonlyMap<string,string>=new Map(),family?:string):MigrationOccurrenceLayout {
    const locations=new Map<MigrationOutputOccurrence,SourceLocation>(),bases=new Map<MigrationOutputOccurrence,string>(),resourcePointers=new Map<MigrationOutputOccurrence,string>(),origins:MigrationOccurrenceOrigin[]=[],originIndex=new Map<string,MigrationOccurrenceOrigin[]>(),documentsByResource=new Map(roots.map(root=>[identifiers.get(root.resource??root.source.id)??root.resource??root.source.id,root.source]));
    let work=0;
    const maximum=limits.occurrences??400000,maximumBytes=limits.bytes??128*1024*1024;
    const inspect=()=>{if(++work>maximum)throw new SourceError('limit.migration.output','Final conversion occurrence layout exceeds its bounded work');};
    const record=(origin:MigrationOccurrenceOrigin,namespaces:ReadonlySet<string>)=>{
        origins.push(origin);
        for(const id of [JSON.stringify(['output',origin.location.resource,origin.location.pointer]),JSON.stringify(['source',undefined,origin.document.id,undefined,origin.pointer]),...(origin.context&&!origin.opaque?[...new Set([origin.context.root,...namespaces])].map(namespace=>JSON.stringify(['source',namespace,origin.document.id,origin.scope?.kind,origin.pointer])):[])]){
            const values=originIndex.get(id)??[];values.push(origin);originIndex.set(id,values);
        }
    };
    const child=(parent:SourceLocation,name:string):SourceLocation=>({resource:parent.resource,pointer:parent.pointer+'/'+escape(name)});
    // Untouched captured descendants stay in their original CST. A sparse
    // occurrence owns their prefix relation; only explicit changed/copied
    // children become additional plan records.
    const place=(occurrence:MigrationOutputOccurrence,location:SourceLocation,depth:number,inheritedBase=location.resource,inheritedKind?:string,inheritedResourcePointer='',inheritedNamespaces:ReadonlySet<string>=new Set())=>{
        inspect();if(depth>128)throw new SourceError('limit.migration.output','Final conversion containment exceeds 128 levels');
        const known=locations.get(occurrence);
        if(known){if(known.resource===location.resource&&known.pointer===location.pointer)return;
            throw new SourceError('migration.output.shared-occurrence','An inline occurrence needs one final placement; make an explicit copy or reference');}
        locations.set(occurrence,location);
        const kind=occurrence.nativeKind??(occurrence.kind==='captured'&&occurrence.scope?.pointer===occurrence.pointer?occurrence.scope.kind:
            (occurrence.kind==='mapping'||occurrence.kind==='array')&&occurrence.origin?.scope?.pointer===occurrence.origin?.pointer?occurrence.origin?.scope?.kind:inheritedKind);
        let base=inheritedBase,resourcePointer=inheritedResourcePointer;
        if(kind==='schema'&&['3.1','3.2'].includes(family??'')||kind==='root'&&family==='3.2'){
            const keyword=kind==='root'?'$self':'$id';
            const selected=occurrence.kind==='captured'?occurrence.omitted?.has(keyword)?undefined:occurrence.fields?.get(keyword):occurrence.kind==='mapping'?occurrence.fields.get(keyword):undefined;
            const declared=selected?.kind==='value'?selected.value:selected?.kind==='captured'?selected.document.dataNode(selected.pointer)?.value:
                occurrence.kind==='captured'&&!occurrence.omitted?.has(keyword)?occurrence.document.dataNode(occurrence.pointer+'/'+keyword)?.value:undefined;
            if(typeof declared==='string')try{const uri=resolveUri(declared,base);uri.hash='';base=uri.href;resourcePointer=location.pointer;}catch{/* Actual emitted metadata validation reports an invalid declaration. */}
        }
        bases.set(occurrence,base);resourcePointers.set(occurrence,resourcePointer);
        const namespaces=new Set([...inheritedNamespaces,...occurrence.namespaces??[]]);
        let children:ReadonlyMap<string,MigrationOutputOccurrence>|undefined;
        if(occurrence.kind==='captured'){
            const original=occurrence.document.dataNode(occurrence.pointer);
            if(!original)throw new SourceError('migration.output.capture','A final occurrence has no captured input');
            if(original.kind==='array'&&(occurrence.fields?.size||occurrence.omitted?.size)&&!occurrence.members)
                throw new SourceError('migration.output.membership','Changed arrays require explicit final member occurrences');
            record({document:occurrence.document,pointer:occurrence.pointer,context:occurrence.context,scope:occurrence.scope,
                opaque:occurrence.opaque===true,location,kind,base,shallow:false,excluded:new Set([...occurrence.omitted??[],...occurrence.fields?.keys()??[],...(occurrence.members?[...original.children.keys()]:[])]),names:occurrence.names??new Map()},namespaces);
            if(occurrence.members)children=new Map(occurrence.members.map((member,index)=>[String(index),member]));
            else children=new Map([...occurrence.fields??[]].filter(([name])=>!occurrence.omitted?.has(name)));
        }else{
            if(occurrence.origin)record({...occurrence.origin,opaque:occurrence.origin.opaque===true,location,kind,base,shallow:true,excluded:new Set(),names:new Map()},namespaces);
            if(occurrence.kind==='mapping')children=occurrence.fields;
        else if(occurrence.kind==='array')children=new Map(occurrence.members.map((member,index)=>[String(index),member]));
        }
        for(const origin of occurrence.origins??[])record({...origin,opaque:origin.opaque===true,location,kind,base,shallow:true,excluded:new Set(),names:new Map()},namespaces);
        if(!children)return;
        const names=new Set<string>();
        for(const [name,value]of children){
            const finalName=occurrence.kind==='captured'?occurrence.names?.get(name)??name:name;
            if(names.has(finalName))throw new SourceError('migration.output.member-collision','Two final members have the same native name');
            names.add(finalName);place(value,child(location,finalName),depth+1,base,kind,resourcePointer,namespaces);
        }
    };
    for(const root of roots)place(root.occurrence,{resource:identifiers.get(root.resource??root.source.id)??root.resource??root.source.id,pointer:''},0);
    for(const placement of placements){const at=locations.get(placement.occurrence);
        if(!at||at.resource!==placement.location.resource||at.pointer!==placement.location.pointer)
            throw new SourceError('migration.output.unbound-placement','A reserved final occurrence is absent from its emitted native membership');}
    const location=(occurrence:MigrationOutputOccurrence):SourceLocation=>{
        const selected=locations.get(occurrence);if(!selected)throw new SourceError('migration.output.reference','A final reference has no delivered occurrence');return selected;
    };
    const emit=(overrides:ReadonlyMap<string,unknown>=new Map()):readonly Readonly<{resource:string;text:string}>[]=>{
    let bytes=0;
    const rendered=new Map<MigrationOutputOccurrence,ReturnType<typeof capturedMigrationSyntax>|unknown>();
    const raw=migrationValueJson;
    const render=(occurrence:MigrationOutputOccurrence):unknown=>{
        if(rendered.has(occurrence))return rendered.get(occurrence);
        const overridden=overrides.get(JSON.stringify([location(occurrence).resource,location(occurrence).pointer]));
        if(overrides.has(JSON.stringify([location(occurrence).resource,location(occurrence).pointer]))){
            const result=occurrence.kind==='captured'?plannedMigrationSyntax(occurrence.document,occurrence.pointer,new Map([[occurrence.pointer,overridden]]),new Map(),new Set(),migrationValueJson(overridden)):overridden;
            rendered.set(occurrence,result);return result;
        }
        let value:unknown;
        if(occurrence.kind==='value')value=occurrence.value;
        else if(occurrence.kind==='reference'||occurrence.kind==='address'){
            const address=reference(location(occurrence.target),location(occurrence),occurrence.keyword??'$ref',occurrence.target,occurrence);
            value=occurrence.kind==='address'?address:{[occurrence.keyword??'$ref']:address};
        }
        else if(occurrence.kind==='array'){
            const doc=documentsByResource.get(location(occurrence).resource);
            value=migrationArraySyntax(occurrence.members.map(render),doc?.format??'json',doc?.newline??'\n');
        }else if(occurrence.kind==='mapping'){
            const doc=documentsByResource.get(location(occurrence).resource);
            value=migrationMappingSyntax(new Map([...occurrence.fields].map(([name,value])=>[name,render(value)])),doc?.format??'json',doc?.newline??'\n');
        }else{
            const doc=occurrence.document,node=doc.dataNode(occurrence.pointer)!;
            const childOverrides=new Map([...node.children.keys()].flatMap(name=>{const at=location(occurrence),field=JSON.stringify([at.resource,at.pointer+'/'+escape(occurrence.names?.get(name)??name)]);return overrides.has(field)?[[name,overrides.get(field)] as const]:[]}));
            if(!occurrence.fields?.size&&!occurrence.names?.size&&!occurrence.omitted?.size&&!occurrence.members&&!childOverrides.size)value=capturedMigrationSyntax(doc,occurrence.pointer);
            else if(occurrence.members)value=migrationArraySyntax(occurrence.members.map(render),doc.format,doc.newline);
            else{
                const values=new Map<string,unknown>(),names=new Map<string,string>(),omitted=new Set<string>();
                for(const [name,value]of childOverrides)values.set(occurrence.pointer+'/'+escape(name),value);
                for(const [name,member]of occurrence.fields??[])if(!occurrence.omitted?.has(name)){
                    const rendered=render(member),originalChild=member.kind==='captured'&&member.document===doc&&member.pointer===occurrence.pointer+'/'+escape(name);
                    values.set(occurrence.pointer+'/'+escape(name),originalChild?migrationInPlaceSyntax(rendered):rendered);
                }
                for(const [before,after]of occurrence.names??[])names.set(occurrence.pointer+'/'+escape(before),after);
                for(const name of occurrence.omitted??[])omitted.add(occurrence.pointer+'/'+escape(name));
                const retained=[...node.children.keys()].filter(name=>!occurrence.omitted?.has(name));
                const valueAt=(name:string)=>occurrence.fields?.has(name)?raw(render(occurrence.fields.get(name)!)):childOverrides.has(name)?raw(childOverrides.get(name)):doc.dataJson(occurrence.pointer+'/'+escape(name));
                const added=[...occurrence.fields?.keys()??[]].filter(name=>!node.children.has(name)&&!occurrence.omitted?.has(name));
                const json=node.kind==='array'?'['+retained.map(valueAt).join(',')+']':
                    node.kind==='object'?'{'+[...retained,...added].map(name=>JSON.stringify(occurrence.names?.get(name)??name)+':'+valueAt(name)).join(',')+'}':doc.dataJson(occurrence.pointer);
                value=plannedMigrationSyntax(doc,occurrence.pointer,values,names,omitted,json);
            }
        }
        rendered.set(occurrence,value);return value;
    };
    const documents=roots.map(root=>{
        const result=render(root.occurrence),body=migrationValueText(result,root.source.newline,root.resource!==undefined&&root.resource!==root.source.id,root.resource!==undefined&&root.resource!==root.source.id),text=root.resource!==undefined&&root.resource!==root.source.id?body+(body.endsWith('\n')?'':root.source.newline):root.source.replace(...root.source.root.range,body);
        bytes+=Buffer.byteLength(text);if(bytes>maximumBytes)throw new SourceError('limit.migration.output','Final conversion output exceeds its byte bound');
        return {resource:identifiers.get(root.resource??root.source.id)??root.resource??root.source.id,text};
    });
    return Object.freeze(documents);
    };
    const capturedBindings=(namespace:string|undefined,source:SourceLocation,scope?:GraphScope):readonly Readonly<{location:SourceLocation;kind?:string;base:string}>[]=>{
        const selected=new Map<string,{location:SourceLocation;kind?:string;base:string}>();let pointer=source.pointer;
        while(true){
            for(const origin of originIndex.get(JSON.stringify(['source',namespace,source.resource,scope?.kind,pointer]))??[]){
                if(scope&&origin.scope&&scope.resource===origin.scope.resource&&scope.pointer===origin.scope.pointer&&
                    (schemaResourceContextIdentity(scope)!==schemaResourceContextIdentity(origin.scope)||scope.baseOrigin!==origin.scope.baseOrigin||
                     scope.schemaParent!==origin.scope.schemaParent||scope.sourceKind!==origin.scope.sourceKind))continue;
                if(source.pointer!==origin.pointer&&origin.shallow)continue;
                const tail=segments(source.pointer.slice(origin.pointer.length));
                if(tail.length&&origin.excluded.has(tail[0]))continue;
                if(tail.length)tail[0]=origin.names.get(tail[0])??tail[0];
                const at={resource:origin.location.resource,pointer:origin.location.pointer+(tail.length?'/'+tail.map(escape).join('/'):'')};
                selected.set(JSON.stringify([at.resource,at.pointer]),{location:at,kind:origin.kind,base:origin.base});
            }
            if(!pointer)break;pointer=pointer.slice(0,pointer.lastIndexOf('/'));
        }
        return [...selected.values()];
    };
    const sourceLocation=(location:SourceLocation):SourceLocation|undefined=>{
        let pointer=location.pointer,fallback:MigrationOccurrenceOrigin|undefined;
        while(true){
            for(const origin of originIndex.get(JSON.stringify(['output',location.resource,pointer]))??[]){
                fallback??=origin;
                if(origin.shallow&&location.pointer!==pointer)continue;
                const tail=segments(location.pointer.slice(pointer.length));
                if(tail.length){const name=[...origin.names].find(([,after])=>after===tail[0])?.[0]??tail[0];if(origin.excluded.has(name))continue;tail[0]=name;}
                return {resource:origin.document.id,pointer:origin.pointer+(tail.length?'/'+tail.map(escape).join('/'):'')};
            }
            if(!pointer)break;pointer=pointer.slice(0,pointer.lastIndexOf('/'));
        }
        return fallback?{resource:fallback.document.id,pointer:fallback.pointer}:undefined;
    };
    return Object.freeze({emit,origins:Object.freeze(origins),location,capturedBindings,sourceLocation,semanticAddress:(occurrence:MigrationOutputOccurrence)=>({resource:bases.get(occurrence)??location(occurrence).resource,pointer:location(occurrence).pointer.slice((resourcePointers.get(occurrence)??'').length)}),base:(occurrence:MigrationOutputOccurrence)=>bases.get(occurrence)??location(occurrence).resource,capturedLocations:(namespace:string|undefined,source:SourceLocation,scope?:GraphScope)=>capturedBindings(namespace,source,scope).map(binding=>binding.location)});
}
