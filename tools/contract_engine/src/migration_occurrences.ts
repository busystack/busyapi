import {escape,segments,SourceError,type SourceDocument} from './document';
import {resolveUri,schemaResourceContextIdentity,type GraphScope,type GraphReference,type ReferenceGraph} from './reference_graph';
import type {SourceLocation} from './source_plan';
import type {GuardProjection} from './migration_guard_projection';
import {capturedMigrationSyntax,migrationArraySyntax,migrationMappingSyntax,plannedMigrationSyntax,migrationValueJson,migrationValueText,migrationInPlaceSyntax,migrationSyntaxUnchanged,migrationCapturedComments,migrationJoinedSyntax} from './migration_emission';

/** A conversion occurrence names its immutable input and intended output
 * members. A source child is read only when retained; generated children and
 * references already name their final occurrence, never a preparation slot. */
export type MigrationSchemaProjection=Readonly<{identity:string;guard?:GuardProjection;omitBodyExamples?:true;flatItems?:true;omitted?:readonly string[];omittedConjunct?:GraphScope;fields?:ReadonlyMap<string,MigrationOutputOccurrence>}>;
export type MigrationOutputSource=Readonly<{document:SourceDocument;pointer:string;context?:ReferenceGraph;scope?:GraphScope;opaque?:true;complete?:boolean}>;
export type MigrationOutputName=string|Extract<MigrationOutputOccurrence,{kind:'address'}>;
export type MigrationOutputOccurrence=Readonly<(
    {kind:'captured';document:SourceDocument;pointer:string;context?:ReferenceGraph;scope?:GraphScope;
        view?:Readonly<{subject:'request'|'response';property:boolean}>;opaque?:true;
        fields?:ReadonlyMap<string,MigrationOutputOccurrence>;names?:ReadonlyMap<string,MigrationOutputName>;
        omitted?:ReadonlySet<string>;members?:readonly MigrationOutputOccurrence[]}|
    {kind:'mapping';fields:ReadonlyMap<string,MigrationOutputOccurrence>}|
    {kind:'array';members:readonly MigrationOutputOccurrence[]}|
    {kind:'value';value:unknown}|
    {kind:'reference';target:MigrationOutputOccurrence;keyword?:'$ref'|'$dynamicRef';anchor?:string}|
    {kind:'address';target:MigrationOutputOccurrence;keyword?:'$ref'|'$dynamicRef';anchor?:string;binding?:string}
)&{origin?:MigrationOutputSource;origins?:readonly MigrationOutputSource[];nativeKind?:string;namespaces?:ReadonlySet<string>;application?:MigrationSchemaProjection;metadataOnly?:true}>;
export type MigrationOutputRoot=Readonly<{source:SourceDocument;resource?:string;occurrence:MigrationOutputOccurrence}>;
export type MigrationOccurrenceRetrieval=Readonly<{target:SourceLocation;source:SourceLocation}>;
export type MigrationOccurrenceOrigin=Readonly<{
    document:SourceDocument;pointer:string;context?:ReferenceGraph;scope?:GraphScope;opaque:boolean;
    location:SourceLocation;kind?:string;base:string;excluded:ReadonlySet<string>;names:ReadonlyMap<string,string>;shallow:boolean;complete:boolean;metadataOnly?:true;
}>;
export type MigrationOccurrenceSourceView=Omit<MigrationOccurrenceOrigin,'location'|'kind'|'base'|'names'>&Readonly<{names:ReadonlyMap<string,MigrationOutputName>}>;
export type MigrationSchemaReferenceBinding=Readonly<{field:SourceLocation;target:SourceLocation}>;
type IndexedOrigin=MigrationOccurrenceOrigin&Readonly<{addressTarget?:MigrationOutputOccurrence}>;

/** These are the source views owned by this output occurrence. Literal,
 * application and complete-target views remain distinct; final coordinates
 * are added only by layout. Metadata delivery uses this same relation. */
export function migrationOccurrenceSources(occurrence:MigrationOutputOccurrence):readonly MigrationOccurrenceSourceView[] {
    const common={complete:occurrence.application===undefined,...(occurrence.metadataOnly?{metadataOnly:true as const}:{})},views:MigrationOccurrenceSourceView[]=[];
    if(occurrence.kind==='captured'){
        const original=occurrence.document.dataNode(occurrence.pointer);
        if(!original)throw new SourceError('migration.output.capture','A final occurrence has no captured input');
        views.push({document:occurrence.document,pointer:occurrence.pointer,context:occurrence.context,scope:occurrence.scope,opaque:occurrence.opaque===true,
            shallow:false,excluded:new Set([...occurrence.omitted??[],...occurrence.fields?.keys()??[],...(occurrence.members?[...original.children.keys()]:[])]),names:occurrence.names??new Map(),...common});
    }else if(occurrence.origin)views.push({...occurrence.origin,opaque:occurrence.origin.opaque===true,shallow:true,excluded:new Set(),names:new Map(),...common,complete:occurrence.origin.complete??common.complete});
    for(const origin of occurrence.origins??[])views.push({...origin,opaque:origin.opaque===true,shallow:true,excluded:new Set(),names:new Map(),...common,complete:origin.complete??common.complete});
    return views;
}

/** Match only the relation actually retained by a source view. Independently
 * entered roles in literal data cannot be inferred from a physical prefix. */
export function migrationOccurrenceSourceTail(view:MigrationOccurrenceSourceView,source:SourceLocation,scope?:GraphScope):readonly string[]|undefined {
    if(view.document.id!==source.resource||source.pointer!==view.pointer&&!source.pointer.startsWith(view.pointer+'/'))return;
    if(scope&&view.scope&&scope.kind!==view.scope.kind)return;
    if(scope&&view.scope&&scope.resource===view.scope.resource&&scope.pointer===view.scope.pointer&&
        (schemaResourceContextIdentity(scope)!==schemaResourceContextIdentity(view.scope)||scope.baseOrigin!==view.scope.baseOrigin||
         scope.schemaParent!==view.scope.schemaParent||scope.sourceKind!==view.scope.sourceKind))return;
    if(scope?.kind==='schema'&&view.scope?.kind==='schema'&&view.context&&scope.resource===view.scope.resource&&
        scope.pointer.startsWith(view.scope.pointer+'/')){
        const pending=[scope],seen=new Set<GraphScope>();let intrinsic=false;
        while(pending.length){
            const child=pending.pop()!;if(seen.has(child))continue;seen.add(child);
            if(child===view.scope){intrinsic=true;break;}
            pending.push(...view.context.schemaParentsOf(child).filter(parent=>parent===view.scope||parent.pointer.startsWith(view.scope!.pointer+'/')));
        }
        if(!intrinsic)return;
    }
    if(source.pointer!==view.pointer&&view.shallow)return;
    if(scope&&source.pointer===scope.pointer&&source.pointer===view.pointer&&!view.complete&&
        !(view.metadataOnly&&view.context&&!view.context.isEntryUse(scope)))return;
    const tail=segments(source.pointer.slice(view.pointer.length));
    if(tail.length&&view.excluded.has(tail[0]))return;
    return tail;
}
export type MigrationOccurrenceLayout=Readonly<{
    emit:(values?:ReadonlyMap<string,unknown>,presentation?:(location:SourceLocation)=>void)=>readonly Readonly<{resource:string;text:string}>[];
    location:(occurrence:MigrationOutputOccurrence)=>SourceLocation;
    placed:(occurrence:MigrationOutputOccurrence)=>boolean;
    base:(occurrence:MigrationOutputOccurrence)=>string;
    semanticAddress:(occurrence:MigrationOutputOccurrence)=>SourceLocation;
    sourceLocation:(location:SourceLocation)=>SourceLocation|undefined;
    capturedLocations:(namespace:string|undefined,source:SourceLocation,scope?:GraphScope)=>readonly SourceLocation[];
    capturedBindings:(namespace:string|undefined,source:SourceLocation,scope?:GraphScope)=>readonly Readonly<{location:SourceLocation;kind?:string;base:string;literal:boolean}>[];
    schemaReferenceBindings:(context:ReferenceGraph,reference:GraphReference)=>readonly MigrationSchemaReferenceBinding[];
}>;

const captured=(document:SourceDocument,pointer:string,owner?:Pick<Extract<MigrationOutputOccurrence,{kind:'captured'}>,'context'|'scope'|'view'|'opaque'>):MigrationOutputOccurrence=>
    Object.freeze({kind:'captured',document,pointer,...owner});
export {captured as capturedMigrationOccurrence};
export const migrationValueOccurrence=(value:unknown):MigrationOutputOccurrence=>Object.freeze({kind:'value',value});
export const migrationAddressOccurrence=(target:MigrationOutputOccurrence,origin?:MigrationOutputSource,keyword:'$ref'|'$dynamicRef'='$ref',anchor?:string):Extract<MigrationOutputOccurrence,{kind:'address'}>=>Object.freeze({kind:'address' as const,target,keyword,...(anchor?{anchor}:{}),...(origin?{origin}:{})});
export const migrationReferenceOccurrence=(target:MigrationOutputOccurrence,keyword:'$ref'|'$dynamicRef'='$ref',anchor?:string):MigrationOutputOccurrence=>Object.freeze({kind:'reference',target,keyword,...(anchor?{anchor}:{})});

/** Resolve output membership once, then emit from original CST fragments.
 * The local layout table is solely final output addressing: it contains no
 * captured-to-current aliases, transition chains or rewritten source trees.
 * Reusing an asserting occurrence inline is an error; share it by reference. */
export function layoutMigrationOccurrences(roots:readonly MigrationOutputRoot[],
    reference:(target:SourceLocation,from:SourceLocation,keyword:'$ref'|'$dynamicRef',occurrence:MigrationOutputOccurrence,source:MigrationOutputOccurrence,retrieval:MigrationOccurrenceRetrieval)=>string,
    limits:Readonly<{occurrences?:number;bytes?:number}>={},identifiers:ReadonlyMap<string,string>=new Map(),family?:string,
    interpretations?:(view:MigrationOccurrenceSourceView,namespaces:ReadonlySet<string>)=>readonly MigrationOccurrenceSourceView[]):MigrationOccurrenceLayout {
    const locations=new Map<MigrationOutputOccurrence,SourceLocation>(),bases=new Map<MigrationOutputOccurrence,string>(),resourcePointers=new Map<MigrationOutputOccurrence,string>(),originIndex=new Map<string,IndexedOrigin[]>(),documentsByResource=new Map(roots.map(root=>[identifiers.get(root.resource??root.source.id)??root.resource??root.source.id,root.source]));
    const transferredComments=new Map<SourceDocument,Set<number>>(),finalNames=new Map<Exclude<MigrationOutputName,string>,string>();
    const originalDocumentMembers=new Set(roots.filter(root=>root.occurrence.kind==='captured'&&root.occurrence.pointer==='').map(root=>root.occurrence));
    const pendingOrigins:Readonly<{occurrence:MigrationOutputOccurrence;location:SourceLocation;kind?:string;base:string;namespaces:ReadonlySet<string>}>[]=[],pendingNames:{parent:MigrationOutputOccurrence;member:MigrationOutputOccurrence;name:string;expression:Exclude<MigrationOutputName,string>;location:SourceLocation;depth:number;base:string;kind?:string;resourcePointer:string;namespaces:ReadonlySet<string>;names:Set<string>}[]=[];
    const semanticAddress=(occurrence:MigrationOutputOccurrence):SourceLocation=>{const at=locations.get(occurrence);if(!at)throw new SourceError('migration.output.reference','A final address has no delivered occurrence');return {resource:bases.get(occurrence)??at.resource,pointer:at.pointer.slice((resourcePointers.get(occurrence)??'').length)};};
    const nameOf=(name:MigrationOutputName,parent:MigrationOutputOccurrence):string=>{
        if(typeof name==='string')return name;
        const known=finalNames.get(name);if(known!==undefined)return known;
        const value=reference(semanticAddress(name.target),{resource:bases.get(parent)!,pointer:locations.get(parent)!.pointer},name.keyword??'$ref',name.target,name,
            {target:locations.get(name.target)!,source:locations.get(parent)!});
        finalNames.set(name,value);return value;
    };
    const memberName=(occurrence:MigrationOutputOccurrence,name:string)=>occurrence.kind==='captured'?nameOf(occurrence.names?.get(name)??name,occurrence):name;
    let work=0;
    const maximum=limits.occurrences??400000,maximumBytes=limits.bytes??128*1024*1024;
    const inspect=()=>{if(++work>maximum)throw new SourceError('limit.migration.output','Final conversion occurrence layout exceeds its bounded work');};
    const record=(origin:IndexedOrigin)=>{
        for(const id of [JSON.stringify(['output',origin.location.resource,origin.location.pointer]),JSON.stringify(['source',undefined,origin.document.id,undefined,origin.pointer]),...(origin.context&&!origin.opaque?[JSON.stringify(['source',origin.context.root,origin.document.id,undefined,origin.pointer]),...(origin.scope?[JSON.stringify(['source',origin.context.root,origin.document.id,origin.scope.kind,origin.pointer])]:[])]:[])]){
            const values=originIndex.get(id)??[];values.push(origin);originIndex.set(id,values);
        }
    };
    const child=(parent:SourceLocation,name:string):SourceLocation=>({resource:parent.resource,pointer:parent.pointer+'/'+escape(name)});
    // Untouched captured descendants stay in their original CST. A sparse
    // occurrence owns their prefix relation; only explicit changed/copied
    // children become additional plan records.
    const place=(occurrence:MigrationOutputOccurrence,location:SourceLocation,depth:number,inheritedBase=location.resource,inheritedKind?:string,inheritedResourcePointer='',inheritedNamespaces:ReadonlySet<string>=new Set(),parent?:MigrationOutputOccurrence,member?:string)=>{
        inspect();if(depth>128)throw new SourceError('limit.migration.output','Final conversion containment exceeds 128 levels');
        const known=locations.get(occurrence);
        if(known){if(known.resource===location.resource&&known.pointer===location.pointer)return;
            throw new SourceError('migration.output.shared-occurrence','An inline occurrence needs one final placement; make an explicit copy or reference');}
        locations.set(occurrence,location);
        if(parent?.kind==='captured'&&occurrence.kind==='captured'&&originalDocumentMembers.has(parent)&&
            occurrence.document===parent.document&&occurrence.pointer===parent.pointer+'/'+escape(member!)&&occurrence.pointer===location.pointer)originalDocumentMembers.add(occurrence);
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
            if(occurrence.pointer&&!(parent?.kind==='captured'&&parent.document===occurrence.document&&occurrence.pointer===parent.pointer+'/'+escape(member!))){
                const comments=transferredComments.get(occurrence.document)??new Set<number>();
                for(const range of migrationCapturedComments(occurrence.document,occurrence.pointer))comments.add(range[0]);
                transferredComments.set(occurrence.document,comments);
            }
            if(original.kind==='array'&&(occurrence.fields?.size||occurrence.omitted?.size)&&!occurrence.members)
                throw new SourceError('migration.output.membership','Changed arrays require explicit final member occurrences');
            if(occurrence.members)children=new Map(occurrence.members.map((member,index)=>[String(index),member]));
            else children=new Map([...occurrence.fields??[]].filter(([name])=>!occurrence.omitted?.has(name)));
        }else{
            if(occurrence.kind==='mapping')children=occurrence.fields;
        else if(occurrence.kind==='array')children=new Map(occurrence.members.map((member,index)=>[String(index),member]));
        }
        pendingOrigins.push({occurrence,location,kind,base,namespaces});
        if(!children)return;
        const names=new Set<string>();
        for(const [name,value]of children){
            const expression=occurrence.kind==='captured'?occurrence.names?.get(name):undefined;
            if(expression!==undefined&&typeof expression!=='string'){
                pendingNames.push({parent:occurrence,member:value,name,expression,location,depth,base,kind,resourcePointer,namespaces,names});continue;
            }
            const finalName=typeof expression==='string'?expression:name;
            if(names.has(finalName))throw new SourceError('migration.output.member-collision','Two final members have the same native name');
            names.add(finalName);place(value,child(location,finalName),depth+1,base,kind,resourcePointer,namespaces,occurrence,name);
        }
    };
    for(const root of roots)place(root.occurrence,{resource:identifiers.get(root.resource??root.source.id)??root.resource??root.source.id,pointer:''},0);
    // Native URI keys are addresses of actual final targets. Their children
    // receive their sole coordinate only after those targets are placed.
    for(let index=0;index<pendingNames.length;index++){
        const item=pendingNames[index],name=nameOf(item.expression,item.parent);
        if(item.names.has(name))throw new SourceError('migration.output.member-collision','Two final members have the same native name');item.names.add(name);
        place(item.member,child(item.location,name),item.depth+1,item.base,item.kind,item.resourcePointer,item.namespaces,item.parent,item.name);
    }
    const exampleOnly=(projection:MigrationSchemaProjection|undefined)=>projection?.omitBodyExamples===true&&!projection.flatItems&&
        !projection.omitted?.length&&!projection.omittedConjunct&&!projection.fields?.size;
    for(const item of pendingOrigins){
        // Only duplicate suppression is local to this occurrence. Every
        // qualified original view enters the same existing origin index;
        // no output leaf or frozen composer result acquires mutable aliases.
        const seen=new Map<ReferenceGraph|undefined,Map<SourceDocument,Map<string,MigrationOccurrenceOrigin[]>>>();
        const add=(view:MigrationOccurrenceSourceView)=>{
            const address=item.occurrence.kind==='address'?item.occurrence:undefined;
            const guard=address?.application?.guard,targetGuard=address?.target.application?.guard;
            const guarded=guard&&targetGuard&&view.scope===guard.scope&&guard.references.some(reference=>
                reference.field===view.pointer&&reference.target===targetGuard);
            const addressTarget=(exampleOnly(address?.application)&&exampleOnly(address?.target.application)||guarded)&&
                !view.opaque&&view.scope?.kind==='schema'&&view.pointer===view.scope.pointer+'/$ref'?address!.target:undefined;
            const origin:IndexedOrigin={...view,names:new Map([...view.names].map(([before,after])=>[before,nameOf(after,item.occurrence)])),location:item.location,kind:item.kind,base:item.base,
                ...(addressTarget?{addressTarget}:{})};
            const documents=seen.get(origin.context)??new Map<SourceDocument,Map<string,MigrationOccurrenceOrigin[]>>(),
                pointers=documents.get(origin.document)??new Map<string,MigrationOccurrenceOrigin[]>(),previous=pointers.get(origin.pointer)??[];
            const sameScope=(other:GraphScope|undefined)=>other===origin.scope||!!other&&!!origin.scope&&
                other.resource===origin.scope.resource&&other.pointer===origin.scope.pointer&&other.kind===origin.scope.kind&&
                schemaResourceContextIdentity(other)===schemaResourceContextIdentity(origin.scope)&&other.baseOrigin===origin.scope.baseOrigin&&
                other.schemaParent===origin.scope.schemaParent&&other.sourceKind===origin.scope.sourceKind;
            if(previous.some(other=>sameScope(other.scope)&&other.opaque===origin.opaque&&other.shallow===origin.shallow&&
                other.complete===origin.complete&&other.metadataOnly===origin.metadataOnly&&
                other.excluded.size===origin.excluded.size&&[...other.excluded].every(name=>origin.excluded.has(name))&&
                other.names.size===origin.names.size&&[...other.names].every(([before,after])=>origin.names.get(before)===after)))return;
            previous.push(origin);pointers.set(origin.pointer,previous);documents.set(origin.document,pointers);seen.set(origin.context,documents);
            record(origin);
        };
        for(const view of migrationOccurrenceSources(item.occurrence)){
            add(view);
            for(const qualified of interpretations?.(view,item.namespaces)??[])add(qualified);
        }
    }
    const location=(occurrence:MigrationOutputOccurrence):SourceLocation=>{
        const selected=locations.get(occurrence);if(!selected)throw new SourceError('migration.output.reference','A final reference has no delivered occurrence');return selected;
    };
    const emit=(overrides:ReadonlyMap<string,unknown>=new Map(),presentation?:(location:SourceLocation)=>void):readonly Readonly<{resource:string;text:string}>[]=>{
    let bytes=0;
    const rendered=new Map<MigrationOutputOccurrence,ReturnType<typeof capturedMigrationSyntax>|unknown>();
    const raw=migrationValueJson;
    const render=(occurrence:MigrationOutputOccurrence):unknown=>{
        if(rendered.has(occurrence))return rendered.get(occurrence);
        const overridden=overrides.get(JSON.stringify([location(occurrence).resource,location(occurrence).pointer]));
        if(overrides.has(JSON.stringify([location(occurrence).resource,location(occurrence).pointer]))){
            const result=occurrence.kind==='captured'?plannedMigrationSyntax(occurrence.document,occurrence.pointer,new Map([[occurrence.pointer,overridden]]),new Map(),new Set(),migrationValueJson(overridden),undefined,originalDocumentMembers.has(occurrence),pointer=>presentation?.({resource:occurrence.document.id,pointer})):overridden;
            rendered.set(occurrence,result);return result;
        }
        let value:unknown;
        if(occurrence.kind==='value')value=occurrence.value;
        else if(occurrence.kind==='reference'||occurrence.kind==='address'){
            const address=reference(semanticAddress(occurrence.target),{resource:bases.get(occurrence)!,pointer:location(occurrence).pointer},occurrence.keyword??'$ref',occurrence.target,occurrence,
                {target:location(occurrence.target),source:location(occurrence)});
            value=occurrence.kind==='address'?address:{[occurrence.keyword??'$ref']:address};
        }
        else if(occurrence.kind==='array'){
            const doc=documentsByResource.get(location(occurrence).resource);
            value=migrationArraySyntax(occurrence.members.map(render),doc?.format??'json',doc?.newline??'\n',maximumBytes);
        }else if(occurrence.kind==='mapping'){
            const doc=documentsByResource.get(location(occurrence).resource);
            value=migrationMappingSyntax(new Map([...occurrence.fields].map(([name,value])=>[name,render(value)])),doc?.format??'json',doc?.newline??'\n',maximumBytes);
        }else{
            const doc=occurrence.document,node=doc.dataNode(occurrence.pointer)!;
            const childOverrides=new Map([...node.children.keys()].flatMap(name=>{const at=location(occurrence),field=JSON.stringify([at.resource,at.pointer+'/'+escape(memberName(occurrence,name))]);return overrides.has(field)?[[name,overrides.get(field)] as const]:[]}));
            if(!occurrence.fields?.size&&!occurrence.names?.size&&!occurrence.omitted?.size&&!occurrence.members&&!childOverrides.size)value=capturedMigrationSyntax(doc,occurrence.pointer,originalDocumentMembers.has(occurrence),pointer=>presentation?.({resource:doc.id,pointer}));
            else if(occurrence.members){
                const members=occurrence.members.map(render),original=[...node.children.keys()];
                const prefix=occurrence.members.length>=original.length&&original.every((name,index)=>{
                    const member=occurrence.members![index];
                    return member.kind==='captured'&&member.document===doc&&member.pointer===occurrence.pointer+'/'+escape(name)&&
                        migrationSyntaxUnchanged(members[index]);
                });
                if(prefix&&(members.length===original.length||doc.nodes.get(occurrence.pointer)===node)){
                    if(members.length===original.length)value=capturedMigrationSyntax(doc,occurrence.pointer,originalDocumentMembers.has(occurrence),pointer=>presentation?.({resource:doc.id,pointer}));
                    else{
                        const values=new Map(members.slice(original.length).map((member,index)=>[occurrence.pointer+'/'+(original.length+index),member]));
                        const json=migrationJoinedSyntax(['[',migrationJoinedSyntax(members.map(raw),',',maximumBytes),']'],'',maximumBytes);
                        value=plannedMigrationSyntax(doc,occurrence.pointer,values,new Map(),new Set(),json,transferredComments.get(doc),originalDocumentMembers.has(occurrence),pointer=>presentation?.({resource:doc.id,pointer}));
                    }
                }else value=migrationArraySyntax(members,doc.format,doc.newline,maximumBytes);
            }
            else{
                const values=new Map<string,unknown>(),names=new Map<string,string>(),omitted=new Set<string>();
                for(const [name,value]of childOverrides)values.set(occurrence.pointer+'/'+escape(name),value);
                for(const [name,member]of occurrence.fields??[])if(!occurrence.omitted?.has(name)){
                    const rendered=render(member),originalChild=member.kind==='captured'&&member.document===doc&&member.pointer===occurrence.pointer+'/'+escape(name);
                    if(originalChild&&migrationSyntaxUnchanged(rendered))continue;
                    values.set(occurrence.pointer+'/'+escape(name),originalChild?migrationInPlaceSyntax(rendered):rendered);
                }
                for(const [before,after]of occurrence.names??[])if(!occurrence.omitted?.has(before))names.set(occurrence.pointer+'/'+escape(before),nameOf(after,occurrence));
                for(const name of occurrence.omitted??[])omitted.add(occurrence.pointer+'/'+escape(name));
                for(const [pointer,value]of values)if(doc.dataNode(pointer)?.value===value&&!doc.nodes.get(pointer)?.alias)values.delete(pointer);
                for(const [pointer,name]of names)if(segments(pointer).at(-1)===name)names.delete(pointer);
                for(const pointer of omitted)if(!doc.dataNode(pointer))omitted.delete(pointer);
                if(!values.size&&!names.size&&!omitted.size){
                    value=capturedMigrationSyntax(doc,occurrence.pointer,originalDocumentMembers.has(occurrence),pointer=>presentation?.({resource:doc.id,pointer}));
                    rendered.set(occurrence,value);return value;
                }
                const retained=[...node.children.keys()].filter(name=>!occurrence.omitted?.has(name));
                const valueAt=(name:string)=>occurrence.fields?.has(name)?raw(render(occurrence.fields.get(name)!)):childOverrides.has(name)?raw(childOverrides.get(name)):doc.dataJson(occurrence.pointer+'/'+escape(name));
                const added=[...occurrence.fields?.keys()??[]].filter(name=>!node.children.has(name)&&!occurrence.omitted?.has(name));
                const json=node.kind==='array'?migrationJoinedSyntax(['[',migrationJoinedSyntax((function*(){for(const name of retained)yield valueAt(name);})(),',',maximumBytes),']'],'',maximumBytes):
                    node.kind==='object'?migrationJoinedSyntax(['{',migrationJoinedSyntax((function*(){for(const name of [...retained,...added])yield JSON.stringify(memberName(occurrence,name))+':'+valueAt(name);})(),',',maximumBytes),'}'],'',maximumBytes):doc.dataJson(occurrence.pointer);
                value=plannedMigrationSyntax(doc,occurrence.pointer,values,names,omitted,json,transferredComments.get(doc),originalDocumentMembers.has(occurrence),pointer=>presentation?.({resource:doc.id,pointer}));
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
    const capturedBindings=(namespace:string|undefined,source:SourceLocation,scope?:GraphScope):readonly Readonly<{location:SourceLocation;kind?:string;base:string;literal:boolean}>[]=>{
        const selected=new Map<string,{location:SourceLocation;kind?:string;base:string;literal:boolean}>();let pointer=source.pointer;
        while(true){
            for(const origin of originIndex.get(JSON.stringify(['source',namespace,source.resource,scope?.kind,pointer]))??[]){
                const originalTail=migrationOccurrenceSourceTail(origin,source,scope);if(!originalTail)continue;
                const tail=[...originalTail];if(tail.length)tail[0]=origin.names.get(tail[0])??tail[0];
                const at={resource:origin.location.resource,pointer:origin.location.pointer+(tail.length?'/'+tail.map(escape).join('/'):'')};
                selected.set(JSON.stringify([at.resource,at.pointer]),{location:at,kind:origin.kind,base:origin.base,literal:origin.opaque});
            }
            if(!pointer)break;pointer=pointer.slice(0,pointer.lastIndexOf('/'));
        }
        return [...selected.values()];
    };
    /** A proved application keeps a partial target view. Its actual
     * original reference field still names exactly the selected program; no
     * independent Schema target acquires that partial representation. */
    const schemaReferenceBindings=(context:ReferenceGraph,reference:GraphReference):readonly MigrationSchemaReferenceBinding[]=>{
        if(reference.kind!=='schema'||reference.keyword!=='$ref'||reference.connection||reference.resolution!=='resolved'||
            context.referenceAs(reference.resource,reference.pointer,'$ref','schema')!==reference)return [];
        const owner=context.referenceOwner(reference),captured=context.scopeAs(reference.targetResource!,reference.targetPointer!,'schema');
        if(!owner||!captured)return [];
        const pointer=reference.pointer+'/$ref',bindings:MigrationSchemaReferenceBinding[]=[];
        for(const origin of originIndex.get(JSON.stringify(['source',context.root,reference.resource,'schema',pointer]))??[]){
            if(origin.context!==context||origin.scope!==owner||origin.pointer!==pointer||origin.opaque||!origin.addressTarget)continue;
            const destination=locations.get(origin.addressTarget);if(!destination)continue;
            const targets=originIndex.get(JSON.stringify(['output',destination.resource,destination.pointer]))??[];
            if(!targets.some(target=>target.context===context&&target.scope===captured&&target.document===context.docs.get(captured.resource)&&
                target.pointer===captured.pointer&&target.kind==='schema'&&!target.opaque&&!target.complete))continue;
            bindings.push({field:origin.location,target:destination});
        }
        return bindings;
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
    return Object.freeze({emit,location,placed:(occurrence:MigrationOutputOccurrence)=>locations.has(occurrence),capturedBindings,schemaReferenceBindings,sourceLocation,semanticAddress,base:(occurrence:MigrationOutputOccurrence)=>bases.get(occurrence)??location(occurrence).resource,capturedLocations:(namespace:string|undefined,source:SourceLocation,scope?:GraphScope)=>capturedBindings(namespace,source,scope).map(binding=>binding.location)});
}
