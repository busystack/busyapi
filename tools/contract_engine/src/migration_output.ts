import {createHash} from 'node:crypto';
import {children,referenceKinds} from './contexts';
import {escape,segments,RawJsonValue,SourceError,type SourceDocument} from './document';
import {defaultSchemaDialect,modernFamily} from './specification';
import {schemaResourceContextIdentity,type GraphScope,type GraphReference,type ReferenceGraph} from './reference_graph';
import {migrationPrimitiveSchema,type MigrationPrimitiveSchema,type MigrationIssue} from './migration_schema';
import type {MigrationSwaggerUpgradePlan,MigrationSwaggerFlat} from './migration_swagger';
import type {SwaggerDispatch,SwaggerDispatchState} from './migration_discriminator';
import {BinaryUses,migrationBinaryRepresentation,type MigrationBinaryRepresentation} from './migration_binary';
import {rawConstraintBlocker,rawConstraintProjection,rawConstraintReason} from './migration_binary_constraints';
import {migrationReferenceAddress} from './migration_relocation';
import {runtimeMediaKind} from './runtime_media';
import {SchemaPropertyRequirements} from './schema_property_requirements';
import {migrationDirectionRequirements} from './migration_direction';
import {migrationContextDifferences} from './migration_documents';
import {planNewerObjects} from './migration_newer_objects';
import {compileMigrationNewerOutput,type MigrationNewerOutputEffect} from './migration_newer_output';
import {migrationMediaOccurrences,type MigrationMediaOccurrence} from './migration_media_objects';
import {MigrationArrayBounds} from './migration_schema_arrays';
import {migrationSchemaTuple} from './migration_schema_tuples';
import {compileMigrationTupleOutput} from './migration_tuple_output';
import {documentUriOccurrences} from './document_uris';
import {capturedSchemaResources,type CapturedSchemaResource} from './migration_schema_resource_contexts';
import {documentUriBase,resolveUri} from './reference_graph';
import type {MigrationFieldPlan} from './migration_emission';
import {capturedMigrationOccurrence,layoutMigrationOccurrences,migrationAddressOccurrence,migrationReferenceOccurrence,migrationValueOccurrence,
    type MigrationOutputOccurrence,type MigrationOutputRoot,type MigrationOutputSource,type MigrationOccurrenceLayout,type MigrationSchemaProjection} from './migration_occurrences';

const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,24);
const scopeIdentity=(scope:GraphScope)=>JSON.stringify([scope.resource,scope.pointer,scope.kind,schemaResourceContextIdentity(scope),scope.baseOrigin,scope.schemaParent,scope.sourceKind]);
const key=(context:ReferenceGraph,scope:GraphScope)=>JSON.stringify([context.root,scopeIdentity(scope)]);
const useIdentity=(scope:GraphScope)=>JSON.stringify([scope.resource,scope.pointer,scope.kind]);
type Captured=Extract<MigrationOutputOccurrence,{kind:'captured'}>;
type Subject='request'|'response';
type MutableCaptured=Captured&{fields:Map<string,MigrationOutputOccurrence>;names:Map<string,string>;omitted:Set<string>;origins:MigrationOutputSource[]};
const source=(context:ReferenceGraph,scope:GraphScope,pointer=scope.pointer):MigrationOutputSource=>({document:context.docs.get(scope.resource)!,pointer,context,scope});
const mapping=(fields:Iterable<readonly [string,MigrationOutputOccurrence]>,origin?:MigrationOutputSource):MigrationOutputOccurrence=>({kind:'mapping',fields:new Map(fields),...(origin?{origin}:{})});
const array=(members:readonly MigrationOutputOccurrence[],origin?:MigrationOutputSource):MigrationOutputOccurrence=>({kind:'array',members,...(origin?{origin}:{})});
const value=(value:unknown,origin?:MigrationOutputSource):MigrationOutputOccurrence=>({...migrationValueOccurrence(value),...(origin?{origin}:{})});

function discriminatorWitnessRequired(dispatch:SwaggerDispatch,contexts:readonly ReferenceGraph[],target:string):boolean {
    if(target!=='3.2')return false;
    const requirements=new Map<ReferenceGraph,SchemaPropertyRequirements>();
    for(const state of dispatch.states){
        if(!state.dispatcher||state.dispatcher.suppressed)continue;
        let proof=requirements.get(state.context);if(!proof){proof=new SchemaPropertyRequirements(state.context);requirements.set(state.context,proof);}
        if(!proof.requires(state.scope,state.dispatcher.propertyName)||proof.exhausted)return true;
    }
    for(const context of contexts)for(const scope of context.entryScopes()){
        const raw=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        if(scope.kind!=='schema'||scope.family==='2.0'||typeof raw?.discriminator?.propertyName!=='string'||raw.discriminator.defaultMapping!==undefined||context.referenceObject(raw,scope))continue;
        let proof=requirements.get(context);if(!proof){proof=new SchemaPropertyRequirements(context);requirements.set(context,proof);}
        if(!proof.requires(scope,raw.discriminator.propertyName)||proof.exhausted)return true;
    }
    return false;
}

/** Compile Swagger's native objects and instance-scoped Schema states from
 * their original interpretation. All references name output occurrences.
 * Names/array indices are assigned only by final native membership, and the
 * renderer derives source associations from those same occurrences. */
export async function compileMigrationOutput(contexts:readonly ReferenceGraph[],sourceRoots:readonly Readonly<{context:ReferenceGraph;scope:GraphScope}>[],plan:MigrationSwaggerUpgradePlan,dispatch:SwaggerDispatch,target:string,declaredVersion:string,
    issue:MigrationIssue,destination?:string):Promise<MigrationOccurrenceLayout&Readonly<{paths:ReadonlyMap<string,string>;identifiers:ReadonlyMap<string,string>;roots:readonly MigrationOutputRoot[];discriminatorWitness:boolean;schemaResources:readonly string[];createdResources:ReadonlyMap<string,string>;referenceKind:(context:ReferenceGraph,reference:GraphReference)=>string}>> {
    const primary=contexts[0],discriminatorWitness=discriminatorWitnessRequired(dispatch,contexts,target);
    const nativeRoots=sourceRoots.map(root=>({...root,servers:plan.roots.find(fact=>fact.context===root.context&&fact.root===root.scope)?.servers}));
    if(discriminatorWitness)destination=undefined;
    if(!contexts.length||target==='2.0')
        throw new SourceError('migration.output.family','Native output compilation requires a supported target family');
    const nodes=new Map<string,MutableCaptured>(),schemas=new Map<string,MigrationOutputOccurrence>(),roots:MigrationOutputRoot[]=[];
    const nativeChildren=new Set<MigrationOutputOccurrence>(),nativeCreated=new Map<MigrationOutputOccurrence,{context:ReferenceGraph;scope:GraphScope}>();
    const registryMembers:MigrationOutputOccurrence[]=[],history=new Map<SourceDocument,Map<string,MigrationOutputOccurrence>>();
    const physical=new Map<string,MigrationOutputOccurrence>();
    const reserved=new Set([...primary.docs.keys()]),generated=new Map<string,string>(),schemaResources:string[]=[];
    const resources=new Map(primary.docs),registrySource=primary.docs.get(primary.root)!;
    const resourceViews=new Map(contexts.map(context=>[context,capturedSchemaResources(context)]));
    type Frame={context:ReferenceGraph;resource:CapturedSchemaResource;node:MigrationOutputOccurrence;pointer:string;members?:MigrationOutputOccurrence[]};
    const frames=new Map<string,Frame>();
    const newResource=(label:string,identity:unknown,doc:SourceDocument)=>{
        const stem='migration-'+label+'-'+digest(identity);let id=new URL(stem+'.'+doc.format,primary.root).href,index=0;
        while(reserved.has(id))id=new URL(stem+'-'+(++index)+'.'+doc.format,primary.root).href;
        reserved.add(id);generated.set(id,doc.id);if(reserved.size>256)throw new SourceError('limit.migration.resources','Final conversion output exceeds 256 captured and generated resources');return id;
    };
    const retain=(context:ReferenceGraph,scope:GraphScope,pointer=scope.pointer)=>{
        // Unversioned original fragments already survive byte-for-byte as
        // opaque data. A second history copy would add no preserved meaning.
        if(!nativeRoots.some(root=>root.scope.resource===scope.resource))return;
        const doc=context.docs.get(scope.resource)!,fields=history.get(doc)??new Map<string,MigrationOutputOccurrence>(),name='_migrated_history_'+digest([scope.resource,pointer]);
        if(!fields.has(name))fields.set(name,capturedMigrationOccurrence(doc,pointer,{opaque:true}));history.set(doc,fields);
    };
    const mutable=(context:ReferenceGraph,scope:GraphScope):MutableCaptured=>({...capturedMigrationOccurrence(context.docs.get(scope.resource)!,scope.pointer,{context,scope}) as Captured,
        fields:new Map(),names:new Map(),omitted:new Set(),origins:[]});
    const capturedField=(context:ReferenceGraph,scope:GraphScope,pointer:string)=>capturedMigrationOccurrence(context.docs.get(scope.resource)!,pointer,{context,scope});
    const childPlan=(at:MutableCaptured,name:string):MigrationOutputOccurrence=>{
        const pointer=at.pointer+'/'+escape(name),node=at.document.dataNode(pointer);
        if(node?.kind==='array')return {kind:'array',members:[...node.children.keys()].map(index=>capturedMigrationOccurrence(at.document,pointer+'/'+index,{context:at.context,scope:at.scope})),origin:{document:at.document,pointer,context:at.context,scope:at.scope}};
        return {...capturedMigrationOccurrence(at.document,pointer,{context:at.context,scope:at.scope}) as Captured,fields:new Map(),names:new Map(),omitted:new Set()};
    };
    const put=(node:MutableCaptured,relative:string,member:MigrationOutputOccurrence)=>{
        const names=segments(relative);let at:MigrationOutputOccurrence=node;
        for(const [index,name]of names.entries()){
            const last=index===names.length-1;
            if(at.kind==='array'){
                const members=at.members as MigrationOutputOccurrence[],position=Number(name);
                if(!Number.isInteger(position)||position<0||position>=members.length)throw new SourceError('migration.output.membership','A planned field is outside its captured array membership');
                if(last){members[position]=member;return;}
                let nested=members[position];
                if(nested.kind==='captured'&&!nested.fields)members[position]=nested={...nested,fields:new Map(),names:new Map(),omitted:new Set()};
                at=nested;
            }else if(at.kind==='captured'){
                const parent=at as MutableCaptured;if(last){parent.fields.set(name,member);return;}
                let nested=parent.fields.get(name);if(!nested){nested=childPlan(parent,name);parent.fields.set(name,nested);}at=nested;
            }else throw new SourceError('migration.output.field','A final source effect crosses a generated native value');
        }
    };
    const omit=(node:MutableCaptured,relative:string)=>{
        const names=segments(relative);if(names.length===1){node.omitted.add(names[0]);node.fields.delete(names[0]);return;}
        const name=names.shift()!;let nested=node.fields.get(name);
        if(!nested){nested={...capturedMigrationOccurrence(node.document,node.pointer+'/'+escape(name),{context:node.context,scope:node.scope}) as Captured,fields:new Map(),names:new Map(),omitted:new Set()};node.fields.set(name,nested);}
        if(nested.kind!=='captured')throw new SourceError('migration.output.field','A final omission crosses generated native structure');omit(nested as MutableCaptured,'/'+names.map(escape).join('/'));
    };
    const effects=(node:MutableCaptured,facts:MigrationPrimitiveSchema|{scope:GraphScope;fields:readonly MigrationFieldPlan[]},selected:(name:string)=>boolean=()=>true)=>{
        for(const field of facts.fields){
            if('source'in field&&!selected(segments(field.source.pointer.slice(facts.scope.pointer.length))[0]))continue;
            if(field.kind==='value')put(node,field.source.pointer.slice(node.pointer.length),value(field.value,source(node.context!,facts.scope,field.source.pointer)));
            else if(field.kind==='omit')omit(node,field.source.pointer.slice(node.pointer.length));
            else if(field.kind==='copy')put(node,field.output.pointer.slice(node.pointer.length),capturedField(node.context!,facts.scope,field.source.pointer));
            else if(field.kind==='rename')node.names.set(segments(field.source.pointer).at(-1)!,field.name);
            else throw new SourceError('migration.output.effect','Primitive Schema analysis returned a non-field effect');
        }
        if('arrayItemsRequired'in facts&&facts.arrayItemsRequired&&selected('type')&&!node.document.dataNode(node.pointer+'/items'))node.fields.set('items',mapping([]));
        if('typeAlternatives'in facts&&facts.typeAlternatives&&selected('type')){
            const alternatives=array(facts.typeAlternatives.map(atom=>value(atom)));
            if(node.document.dataNode(node.pointer+'/anyOf')){
                const existing=node.fields.get('allOf')??capturedField(node.context!,facts.scope,node.pointer+'/allOf');
                const members=existing.kind==='captured'?[...existing.document.dataNode(existing.pointer)?.children.keys()??[]].map(index=>capturedField(node.context!,facts.scope,existing.pointer+'/'+index)):existing.kind==='array'?[...existing.members]:[];
                members.push(mapping([['anyOf',node.fields.get('anyOf')??capturedField(node.context!,facts.scope,node.pointer+'/anyOf')]]));node.fields.set('allOf',array(members));
            }
            node.fields.set('anyOf',alternatives);
        }
    };
    const dispatchByScope=new Map<string,SwaggerDispatchState>();
    for(const state of dispatch.states)if(!state.active.length)dispatchByScope.set(key(state.context,state.scope),state);
    const uris=new Map<string,ReturnType<typeof documentUriOccurrences> extends Iterable<infer T>?T[]:never>();
    for(const context of contexts)for(const uri of documentUriOccurrences(context)){
        const id=key(context,uri.scope),fields=uris.get(id)??[];fields.push(uri);uris.set(id,fields);
    }
    const uriEffects=(node:MutableCaptured,context:ReferenceGraph,scope:GraphScope)=>{
        for(const uri of uris.get(key(context,scope))??[])node.fields.set(uri.field,value(resolveUri(uri.value,documentUriBase(context,uri.scope)).href,source(context,scope,uri.pointer)));
    };
    const requirements=migrationDirectionRequirements(contexts,[...new Set(contexts.flatMap(context=>[...context.entryScopes()].map(scope=>scope.family)))],target,issue);
    const inventory=new Map(contexts.map(context=>[context,[...migrationMediaOccurrences(context)]]));
    const newerFacts=planNewerObjects(contexts,[...new Set(contexts.flatMap(context=>[...context.entryScopes()].map(scope=>scope.family)))],target,inventory,issue);
    const varying=new Set<string>(),incoming=new Map<string,Set<string>>();let variationWork=0;
    const connect=(parent:GraphScope,child:GraphScope)=>{
        if(++variationWork>2000000)throw new SourceError('limit.migration.uses','Original representation qualification exceeds 2000000 typed edges');
        const id=useIdentity(child),parents=incoming.get(id)??new Set<string>();parents.add(useIdentity(parent));incoming.set(id,parents);
    };
    for(const scopes of migrationContextDifferences(contexts.map(graph=>({graph}))).values())for(const scope of scopes.values())
        if(scope.kind==='schema'&&(!modernFamily(scope.family)||!modernFamily(target)))varying.add(useIdentity(scope));
    const fallbackPrograms=new Map<string,string>();
    for(const fact of newerFacts.discriminators){
        const parent=fact.context.scopeAs(fact.scope.resource,fact.scope.pointer.slice(0,-'/discriminator'.length),'schema');if(!parent)continue;
        const id=useIdentity(parent),program=JSON.stringify([fact.names,fact.explicitNames,fact.target&&scopeIdentity(fact.target)]),prior=fallbackPrograms.get(id);
        if(prior!==undefined&&prior!==program)varying.add(id);else fallbackPrograms.set(id,program);
    }
    for(const context of contexts){
        for(const scope of context.entryScopes())if(scope.kind==='schema')for(const parent of context.schemaParentsOf(scope))connect(parent,scope);
        for(const reference of context.entryReferences())if(reference.kind==='schema'&&!reference.connection&&reference.resolution==='resolved'){
            const parent=context.scopeAs(reference.resource,reference.pointer,'schema'),child=context.scopeAs(reference.targetResource!,reference.targetPointer!,'schema');if(parent&&child)connect(parent,child);
        }
    }
    const changed=[...varying];for(let index=0;index<changed.length;index++)for(const parent of incoming.get(changed[index])??[]){
        if(++variationWork>2000000)throw new SourceError('limit.migration.uses','Original representation qualification exceeds 2000000 typed edges');
        if(!varying.has(parent)){varying.add(parent);changed.push(parent);}
    }
    const tupleBounds=new Map(contexts.map(context=>[context,new MigrationArrayBounds(context)]));
    const requirementsByScope=new Map(requirements.map(requirement=>[key(requirement.context,requirement.scope),requirement]));
    const directed=new Set(requirements.filter(requirement=>requirement.affected).map(requirement=>key(requirement.context,requirement.scope)));
    const sensitive=new Set<SwaggerDispatchState>(),incomingStates=new Map<SwaggerDispatchState,Set<SwaggerDispatchState>>();
    for(const state of dispatch.states){if(directed.has(key(state.context,state.scope)))sensitive.add(state);
        for(const child of [...state.children.map(child=>child.target),...(state.reference?[state.reference.target]:[]),...state.dispatcher?.choices.map(choice=>choice.target)??[]]){
            const parents=incomingStates.get(child)??new Set<SwaggerDispatchState>();parents.add(state);incomingStates.set(child,parents);}}
    const changedStates=[...sensitive];for(let index=0;index<changedStates.length;index++)for(const parent of incomingStates.get(changedStates[index])??[])if(!sensitive.has(parent)){sensitive.add(parent);changedStates.push(parent);}
    let specialized=0;
    const binaries=new Map<ReferenceGraph,BinaryUses>();
    for(const context of contexts){
        const rawMedia=[...plan.media.bodies,...plan.media.responses].filter(fact=>fact.context===context).some(fact=>fact.media.some(media=>runtimeMediaKind(media)==='opaque'));
        const annotated=[...context.entryScopes()].some(scope=>scope.kind==='schema'&&['file','binary','byte'].some(keyword=>{
            const raw=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;return keyword==='file'?raw?.type==='file':raw?.format===keyword;}));
        if(!rawMedia&&!annotated)continue;
        const analysis=new BinaryUses(context,[context]);await analysis.prepare([...context.entryScopes()].filter(scope=>scope.kind==='schema'&&scope.family==='2.0'));binaries.set(context,analysis);
    }
    const binaryEffects=(node:MutableCaptured,context:ReferenceGraph,scope:GraphScope)=>{
        const analysis=binaries.get(context);if(!analysis)return;
        const doc=context.docs.get(scope.resource)!,raw=doc.dataNode(scope.pointer)!.value;
        if(!raw||typeof raw!=='object'||Array.isArray(raw)||context.referenceObject(raw,scope)||scope.family!=='2.0')return;
        const file=raw.type==='file',fact=migrationBinaryRepresentation(analysis,context,scope,file?'3.0':target);
        const fail=(name:string,message:string,reason:'target-representation'|'unavailable-proof'='unavailable-proof')=>issue({...scope,pointer:scope.pointer+'/'+escape(name)},'migration.schema.binary-context',message,reason);
        if(file){
            if(!fact.rawCompatible){fail('type','Swagger file bypasses data decoding; every occurrence needs captured raw-media evidence to preserve arbitrary entity bytes',fact.hasData?'target-representation':'unavailable-proof');return;}
            if(Object.hasOwn(raw,'format'))retain(context,scope,scope.pointer+'/format');
            if(modernFamily(target)){node.omitted.add('type');node.fields.delete('type');node.omitted.add('format');node.fields.delete('format');}
            return;
        }
        if(!modernFamily(target))return;
        if(raw.format==='byte'){
            if(fact.hasUnknown||fact.hasRawBody){fail('format','A whole encoded binary body needs its media-aware encoded-string interpretation before conversion');return;}
            node.omitted.add('format');node.fields.delete('format');node.fields.set('contentEncoding',value('base64'));return;
        }
        const sensitive=['type','minLength','pattern','enum','const'].some(name=>Object.hasOwn(raw,name))||raw.format==='binary';if(!sensitive)return;
        if(!fact.rawUses.length){if(raw.format==='binary'&&(!fact.uses.length||fact.hasUnknown))fail('format','The binary schema needs a captured concrete raw or modeled-data media binding');return;}
        const blocker=rawConstraintBlocker(raw);
        if(blocker&&fact.scalarEquivalent===undefined){issue({...scope,pointer:scope.pointer+'/'+escape(blocker)},'migration.schema.binary-constraint',blocker==='pattern'?'No length-language or redundant-constraint certificate establishes this octet-string pattern; the target has no direct raw-byte pattern assertion':'Nonempty octet literals have no JSON literal spelling for equality with modern raw instances',rawConstraintReason(raw,blocker));return;}
        if(fact.rawUses.length!==fact.uses.length){fail('format','This raw/data occurrence still needs independent schema ownership for its applicable assertions');return;}
        if(!fact.rawCompatible){fail('format','A containing literal assertion or referenced constraint lacks a complete raw-instance mapping');return;}
        const projection=rawConstraintProjection(doc,scope.pointer,fact.scalarEquivalent);
        for(const name of projection.omitted){node.omitted.add(name);node.fields.delete(name);}
        for(const name of projection.retained){retain(context,scope,scope.pointer+'/'+escape(name));node.omitted.add(name);node.fields.delete(name);}
        if(projection.assertions.length){
            const authored=node.fields.get('allOf'),members=authored?.kind==='array'?[...authored.members]:authored?.kind==='captured'?[...authored.document.dataNode(authored.pointer)!.children.keys()].map(index=>capturedField(context,scope,authored.pointer+'/'+index)):
                [...doc.dataNode(scope.pointer+'/allOf')?.children.keys()??[]].map(index=>capturedField(context,scope,scope.pointer+'/allOf/'+index));
            members.push(...projection.assertions.map(raw=>value(new RawJsonValue(raw))));node.fields.set('allOf',array(members));
        }
    };
    const frameKey=(context:ReferenceGraph,scope:GraphScope)=>JSON.stringify([resourceViews.get(context)!.get(schemaResourceContextIdentity(scope))?.members.some(member=>varying.has(useIdentity(member)))?context.root:null,schemaResourceContextIdentity(scope)]);
    const frameFor=(context:ReferenceGraph,scope:GraphScope):Frame|undefined=>{
        if(!modernFamily(scope.family)||!modernFamily(target))return;
        const resource=resourceViews.get(context)!.get(schemaResourceContextIdentity(scope));if(!resource)return;
        const document=context.docs.get(scope.resource)!,loweredSelf=scope.resourcePointer===''&&
            context.specifications.get(scope.resource)?.family==='3.2'&&target!=='3.2'&&typeof document.dataNode('/$self')?.value==='string';
        if(context.specifications.has(scope.resource)&&!loweredSelf)return;
        if(!loweredSelf&&!resource.anchors.size&&!resource.dynamicAnchors.size&&
            typeof document.dataNode(scope.resourcePointer+'/$id')?.value!=='string')return;
        const id=frameKey(context,scope),known=frames.get(id);if(known){(known.node.namespaces as Set<string>).add(context.root);return known;}
        const boundary=resource.boundary;
        let node:MigrationOutputOccurrence,members:MigrationOutputOccurrence[]|undefined;
        if(loweredSelf&&!boundary){
            members=[];node={kind:'mapping',nativeKind:'schema',fields:new Map([['$id',value(scope.base)],['allOf',array(members)]])};
        }else{
            node=boundary?mutable(context,boundary):{...capturedMigrationOccurrence(document,scope.resourcePointer,{context}) as Captured,
                nativeKind:'schema',fields:new Map(),names:new Map(),omitted:new Set(),origins:[]};
            if(loweredSelf||typeof document.dataNode(scope.resourcePointer+'/$id')?.value==='string')
                (node.fields as Map<string,MigrationOutputOccurrence>).set('$id',value(scope.base));
        }
        Object.assign(node,{nativeKind:'schema',namespaces:new Set([context.root])});
        const frame={context,resource,node,pointer:scope.resourcePointer,members};frames.set(id,frame);
        if(!members)for(const anchor of new Set([...resource.anchors.values(),...resource.dynamicAnchors.values()]))
            if(anchor.pointer!==frame.pointer)put(node as MutableCaptured,anchor.pointer.slice(frame.pointer.length),capturedMigrationOccurrence(document,anchor.pointer,{context,scope:anchor}));
        return frame;
    };
    const bindFrame=(context:ReferenceGraph,scope:GraphScope,node:MigrationOutputOccurrence)=>{
        const frame=frameFor(context,scope);if(!frame)return;
        if(frame.members){
            const root=frame.resource.roots.find(root=>scope.pointer===root.pointer||scope.pointer.startsWith(root.pointer+'/'))??scope;
            const member=root===scope?node:schema(context,root);
            if(!frame.members.includes(member))frame.members.push(member);
        }else if(scope.pointer===frame.pointer){
            if(frame.node!==node){
                const old=frame.node as MutableCaptured,current=node as MutableCaptured;
                for(const [name,member]of old.fields)if(!current.fields.has(name))current.fields.set(name,member);
                for(const namespace of frame.node.namespaces??[])(node.namespaces as Set<string>).add(namespace);
                frame.node=node;
            }
        }else put(frame.node as MutableCaptured,scope.pointer.slice(frame.pointer.length),node);
    };
    const stateKey=(context:ReferenceGraph,scope:GraphScope,state:SwaggerDispatchState|undefined,subject?:Subject,property=false,projection?:MigrationSchemaProjection)=>
        JSON.stringify([scopeIdentity(scope),varying.has(useIdentity(scope))?context.root:null,state?.active.map(scopeIdentity),subject??null,subject!==undefined&&(property||/\/properties\/[^/]+$/.test(scope.pointer)),projection?.identity]);
    const schema=(context:ReferenceGraph,scope:GraphScope,subject?:Subject,property=false,state=dispatchByScope.get(key(context,scope)),projection?:MigrationSchemaProjection):MigrationOutputOccurrence=>{
        if(scope.family==='2.0'&&subject==='response'){subject=undefined;property=false;}
        if(subject&&!(state?sensitive.has(state):directed.has(key(context,scope)))){subject=undefined;property=false;}
        const identity=stateKey(context,scope,state,subject,property,projection),known=schemas.get(identity);if(known){
            const namespaces=known.namespaces as Set<string>;namespaces.add(context.root);bindFrame(context,scope,known);return known;
        }
        if((subject||state?.active.length)&&++specialized>2048)throw new SourceError('limit.migration.output','Final Schema specialization exceeds 2048 generated output occurrences');
        const doc=context.docs.get(scope.resource)!,original=doc.dataNode(scope.pointer)!,raw=original.value,referenceObject=context.referenceObject(raw,scope);
        if(typeof raw==='boolean'){
            const result=modernFamily(target)?value(raw,source(context,scope)):raw?mapping([],source(context,scope)):mapping([['not',mapping([])]],source(context,scope));
            Object.assign(result,{namespaces:new Set([context.root])});Object.assign(result,{nativeKind:'schema'});schemas.set(identity,result);bindFrame(context,scope,result);return result;
        }
        if(!referenceObject&&scope.family==='2.0'&&subject==='request'&&raw?.readOnly===true&&(property||/\/properties\/[^/]+$/.test(scope.pointer))){
            const denied=mapping([['not',mapping([])]],source(context,scope));Object.assign(denied,{namespaces:new Set([context.root])});Object.assign(denied,{nativeKind:'schema'});schemas.set(identity,denied);return denied;
        }
        const node=mutable(context,scope),wrapperFields=new Map<string,MigrationOutputOccurrence>();
        const result:MigrationOutputOccurrence=subject&&scope.family==='2.0'?{kind:'mapping',fields:wrapperFields,origin:source(context,scope)}:node;
        Object.assign(result,{namespaces:new Set([context.root])});Object.assign(result,{nativeKind:'schema'});schemas.set(identity,result);
        bindFrame(context,scope,result);
        if(modernFamily(scope.family)&&typeof raw?.$id==='string')node.fields.set('$id',value(scope.base,source(context,scope,scope.pointer+'/$id')));
        if(subject&&scope.family==='2.0'){
            wrapperFields.set('allOf',array([migrationReferenceOccurrence(schema(context,scope,undefined,false,dispatchByScope.get(key(context,scope)))),node]));
            for(const name of ['example','examples','default','readOnly'])if(original.children.has(name))node.omitted.add(name);
        }
        for(const name of projection?.omitted??[])node.omitted.add(name);
        const tuple=projection?.omitted?.some(name=>name==='items'||name==='prefixItems')?undefined:migrationSchemaTuple(context,scope,target,tupleBounds.get(context)!,issue);
        if(referenceObject&&modernFamily(target)){
            const siblings=[...original.children.keys()].filter(name=>name!=='$ref');
            if(siblings.length&&issue(scope,'migration.reference.ignored-siblings','The target would activate ignored Reference Object siblings; explicitly discard those preserved values or revise the source','decision',['discard-ignored-siblings'])){
                for(const name of siblings){node.omitted.add(name);node.fields.delete(name);}retain(context,scope);
            }
        }
        const childrenByPointer=new Map(state?.children.map(child=>[child.scope.pointer,child.target])??[]);
        const visit=(originalValue:unknown,kind:string,pointer:string,field='')=>{
            for(const [name,item,next]of children(originalValue,kind,scope.family)){
                const at=pointer+'/'+escape(name),keyword=field||name;
                if(pointer===scope.pointer&&(tuple&&name===tuple.keyword||projection?.omitted?.includes(name)))continue;
                if(next==='schema'){
                    const nested=context.scopeAs(scope.resource,at,'schema');if(!nested)throw new SourceError('migration.output.schema','A typed Schema child is missing from its original capture');
                    const childState=childrenByPointer.get(at),childProperty=keyword==='properties'||['allOf','anyOf','oneOf','not','if','then','else'].includes(keyword)&&property;
                    put(node,at.slice(scope.pointer.length),schema(context,nested,subject,childProperty,childState));
                }else if(next==='schema-map'||next==='schema-array')visit(item,next,at,keyword);
                else{
                    const nested=context.scopeAs(scope.resource,at,next);
                    if(nested)put(node,at.slice(scope.pointer.length),native(context,nested));
                }
            }
        };
        if(!referenceObject&&raw&&typeof raw==='object'&&!Array.isArray(raw))visit(raw,'schema',scope.pointer);
        const reference=state?.reference?.source??context.referenceAs(scope.resource,scope.pointer,'$ref','schema');
        if(reference?.resolution==='resolved'){
            const reached=context.scopeAs(reference.targetResource!,reference.targetPointer!,'schema');if(!reached)throw new SourceError('migration.output.reference','A typed Schema reference lost its original target');
            node.fields.set('$ref',migrationAddressOccurrence(schema(context,reached,subject,property,state?.reference?.target),source(context,scope,scope.pointer+'/$ref')));
        }
        const primitive=migrationPrimitiveSchema(context,scope,target),selected=(name:string)=>!projection?.omitted?.includes(name);
        effects(node,primitive,selected);
        if(primitive.constantAssertion&&selected('const')){
            const assertion=value(new RawJsonValue('['+primitive.constantAssertion.raw+']'),source(context,scope,primitive.constantAssertion.source.pointer));
            if(!primitive.enumeration){node.names.set('const','enum');node.fields.set('const',assertion);}
            else{
                node.omitted.add('const');node.fields.delete('const');
                const branch=mapping([['enum',assertion]]),authored=node.fields.get('allOf'),members=authored?.kind==='array'?[...authored.members]:authored?.kind==='captured'?[...authored.document.dataNode(authored.pointer)!.children.keys()].map(index=>capturedField(context,scope,authored.pointer+'/'+index)):
                    [...doc.dataNode(scope.pointer+'/allOf')?.children.keys()??[]].map(index=>capturedField(context,scope,scope.pointer+'/allOf/'+index));
                node.fields.set('allOf',array([...members,branch]));
            }
        }
        if(tuple){
            const output=compileMigrationTupleOutput(tuple,(context,scope,factor)=>schema(context,scope,subject,false,childrenByPointer.get(scope.pointer),factor?{identity:JSON.stringify(['tuple-tail-factor',factor.conjunct?.resource,factor.conjunct?.pointer,factor.fields]),omitted:factor.fields,omittedConjunct:factor.conjunct}:undefined));
            for(const [name,member]of output.fields)node.fields.set(name,member);
            for(const [before,after]of output.names)node.names.set(before,after);
            for(const name of output.omitted){node.omitted.add(name);node.fields.delete(name);}
            if(output.conjunctions.length){
                const existing=node.fields.get('allOf'),members=existing?.kind==='array'?[...existing.members]:existing?.kind==='captured'?[...existing.document.dataNode(existing.pointer)!.children.keys()].map(index=>capturedField(context,scope,existing.pointer+'/'+index)):
                    [...doc.dataNode(scope.pointer+'/allOf')?.children.keys()??[]].map(index=>capturedField(context,scope,scope.pointer+'/allOf/'+index));
                node.fields.set('allOf',array([...members,...output.conjunctions]));
            }
            if(tuple.uniform?.selected){
                const selected=output.fields.get('items')!;
                Object.assign(selected,{origins:[...selected.origins??[],...tuple.uniform.applications.filter(application=>application!==tuple.uniform!.selected).map(application=>source(context,application))]});
                const field=selected.kind==='captured'?selected.fields?.get('$ref'):undefined;
                if(field)Object.assign(field,{origins:[...field.origins??[],...tuple.uniform.aliases.map(alias=>source(context,alias,alias.pointer+'/$ref'))]});
            }
        }
        const required=subject&&selected('required')?requirementsByScope.get(key(context,scope))?.required?.[subject]:undefined;
        if(required&&Array.isArray(raw.required)&&required.length!==raw.required.length){
            if(required.length)node.fields.set('required',{...capturedMigrationOccurrence(doc,scope.pointer+'/required',{context,scope}) as Captured,
                members:required.map(index=>capturedField(context,scope,scope.pointer+'/required/'+index))});
            else node.omitted.add('required');
        }
        binaryEffects(node,context,scope);
        uriEffects(node,context,scope);
        const dispatcher=state?.dispatcher;
        if(dispatcher?.suppressed)node.omitted.add('discriminator');
        else if(dispatcher){
            const nonObject={...mapping([['not',value({type:'object'})]]),nativeKind:'schema'};
            const choices:MigrationOutputOccurrence[]=[migrationReferenceOccurrence(nonObject)],bindings:[string,MigrationOutputOccurrence][]=[];
            for(const choice of dispatcher.choices){
                const targetOccurrence=schema(context,choice.model,subject,false,choice.target);
                const selected=mapping([['type',value('object')],['properties',mapping([[dispatcher.propertyName,mapping([['enum',value([choice.name])]])]])],['allOf',array([migrationReferenceOccurrence(targetOccurrence)])]],source(context,choice.model));
                Object.assign(selected,{nativeKind:'schema'});choices.push(migrationReferenceOccurrence(selected));bindings.push([choice.name,migrationAddressOccurrence(selected)]);
            }
            node.fields.set('discriminator',mapping([['propertyName',value(dispatcher.propertyName)],['mapping',mapping(bindings)]],source(context,scope,scope.pointer+'/discriminator')));
            if(raw?.anyOf){
                const allOf=node.fields.get('allOf'),members=allOf?.kind==='array'?[...allOf.members]:allOf?.kind==='captured'?[...allOf.document.dataNode(allOf.pointer)!.children.keys()].map(index=>capturedField(context,scope,allOf.pointer+'/'+index)):[];
                members.push(mapping([['anyOf',node.fields.get('anyOf')??capturedField(context,scope,scope.pointer+'/anyOf')]]));node.fields.set('allOf',array(members));
            }
            node.fields.set('anyOf',array(choices));
        }
        for(const name of projection?.omitted??[]){node.omitted.add(name);node.fields.delete(name);}
        if(projection?.omittedConjunct){
            const allOf=doc.dataNode(scope.pointer+'/allOf');
            if(allOf){const members=[...allOf.children.keys()].filter(index=>scope.pointer+'/allOf/'+index!==projection.omittedConjunct!.pointer)
                .map(index=>schema(context,context.scopeAs(scope.resource,scope.pointer+'/allOf/'+index,'schema')!,subject,property));
                if(members.length)node.fields.set('allOf',{...capturedMigrationOccurrence(doc,scope.pointer+'/allOf',{context,scope}) as Captured,members});
                else{node.omitted.add('allOf');node.fields.delete('allOf');}}
        }
        for(const [name,member]of projection?.fields??[]){node.omitted.delete(name);node.fields.set(name,member);}
        return result;
    };
    const schemaUse=(context:ReferenceGraph,scope:GraphScope,subject?:Subject):MigrationOutputOccurrence=>schema(context,scope,subject);
    const flats=new Map(plan.flat.map(fact=>[key(fact.context,fact.scope),fact]));
    const operations=new Map(plan.operations.map(fact=>[key(fact.context,fact.use.source),fact]));
    const parameterArrays=new Map(plan.parameterArrays.map(fact=>[key(fact.context,fact.scope),fact]));
    const security=new Map(plan.security.map(fact=>[key(fact.context,fact.scope),fact]));
    const bodyParameters=new Set(plan.media.bodies.map(fact=>key(fact.context,fact.scope)));
    for(const context of contexts){const pending=[...context.entryReferences()].filter(reference=>reference.kind==='parameter'&&reference.keyword==='$ref'&&reference.resolution==='resolved');
        let changed=true;while(changed){changed=false;for(const edge of pending){const reached=context.scopeAs(edge.targetResource!,edge.targetPointer!,'parameter'),owner=context.scopeAs(edge.resource,edge.pointer,'parameter');
            if(reached&&owner&&bodyParameters.has(key(context,reached))&&!bodyParameters.has(key(context,owner))){bodyParameters.add(key(context,owner));changed=true;}}}
    }
    const bodyFacts=new Map(plan.media.bodies.map(fact=>[key(fact.context,fact.scope),fact]));
    const responseFacts=new Map(plan.media.responses.map(fact=>[key(fact.context,fact.scope),fact]));
    const memberKey=(context:ReferenceGraph,scope:GraphScope,media?:readonly string[])=>key(context,scope)+(media?'|'+JSON.stringify(media):'');
    const flatSchema=(fact:MigrationSwaggerFlat):MigrationOutputOccurrence=>{
        const node={...mutable(fact.context,fact.scope),nativeKind:'schema'},allowed=new Set(fact.fields.map(field=>segments(field.pointer).at(-1)!));
        for(const name of node.document.dataNode(node.pointer)!.children.keys())if(!allowed.has(name))node.omitted.add(name);
        for(const primitive of fact.primitive)effects(node,primitive);
        return node;
    };
    const responseTarget=(context:ReferenceGraph,scope:GraphScope,media?:readonly string[]):MigrationOutputOccurrence=>{
        const edge=context.referenceAs(scope.resource,scope.pointer,'$ref','response');
        if(edge?.resolution==='resolved'){
            const reached=context.scopeAs(edge.targetResource!,edge.targetPointer!,'response');if(!reached)throw new SourceError('migration.output.reference','A Response reference has no captured native target');
            const node=mutable(context,scope);for(const name of node.document.dataNode(node.pointer)!.children.keys())if(name!=='$ref')node.omitted.add(name);
            node.fields.set('$ref',migrationAddressOccurrence(native(context,reached,media),source(context,scope,scope.pointer+'/$ref')));
            if(node.document.dataNode(node.pointer)!.children.size>1)retain(context,scope);return node;
        }
        return native(context,scope,media);
    };
    const bodyChain=(context:ReferenceGraph,scope:GraphScope):Readonly<{terminal:GraphScope;edges:readonly GraphReference[]}>=>{
        const edges:GraphReference[]=[],seen=new Set<string>();let at=scope;
        for(let depth=0;depth<128;depth++){
            const id=key(context,at);if(seen.has(id))break;seen.add(id);
            const edge=context.referenceAs(at.resource,at.pointer,'$ref','parameter');if(!edge)return {terminal:at,edges};
            if(edge.resolution!=='resolved')break;edges.push(edge);
            if(context.docs.get(at.resource)!.dataNode(at.pointer)!.children.size>1)retain(context,at);
            const target=context.scopeAs(edge.targetResource!,edge.targetPointer!,'parameter');if(!target)break;at=target;
        }
        throw new SourceError('migration.output.body','A captured body alias chain has no bounded concrete owner');
    };
    const body=(context:ReferenceGraph,scope:GraphScope,media:readonly string[]):MigrationOutputOccurrence=>{
        const chain=bodyChain(context,scope),terminal=chain.terminal,identity=memberKey(context,terminal,media);
        let node=nodes.get(identity);
        if(!node){
            node={...mutable(context,terminal),nativeKind:'request-body'};nodes.set(identity,node);nativeCreated.set(node,{context,scope:terminal});
            const declared=node.document.dataNode(node.pointer)!;for(const name of declared.children.keys())if(!['description','required'].includes(name)&&!name.startsWith('x-'))node.omitted.add(name);
            const fact=bodyFacts.get(key(context,terminal)),content=new Map<string,MigrationOutputOccurrence>();
            if(fact?.schema)for(const mediaType of media)content.set(mediaType,mapping([['schema',schemaUse(context,fact.schema,'request')]]));
            node.fields.set('content',mapping(content));
            if([...declared.children.keys()].some(name=>!['name','in','schema','description','required'].includes(name)&&!name.startsWith('x-')))retain(context,terminal);
        }
        for(const edge of chain.edges){const owner=context.scopeAs(edge.resource,edge.pointer,'parameter')!;
            if(!node.origins.some(origin=>origin.document.id===owner.resource&&origin.pointer===owner.pointer))node.origins.push(source(context,owner));}
        return node;
    };
    const bodyUse=(context:ReferenceGraph,scope:GraphScope,media:readonly string[]):MigrationOutputOccurrence=>{
        const chain=bodyChain(context,scope),target=body(context,scope,media);if(!chain.edges.length)return target;
        const origins=chain.edges.map(edge=>source(context,context.scopeAs(edge.resource,edge.pointer,'parameter')!,edge.pointer+'/$ref'));
        return {...mapping([['$ref',{...migrationAddressOccurrence(target),origins}]],source(context,scope)),nativeKind:'request-body'};
    };
    const native=(context:ReferenceGraph,scope:GraphScope,responseMedia?:readonly string[]):MigrationOutputOccurrence=>{
        if(scope.kind==='schema')return schemaUse(context,scope);
        const bodyFact=bodyFacts.get(key(context,scope));if(bodyParameters.has(key(context,scope)))return bodyUse(context,scope,responseMedia??bodyFact?.media??[]);
        const responseFact=scope.kind==='response'?responseFacts.get(key(context,scope)):undefined;
        const media=scope.kind==='response'?[...new Set([...(responseMedia??responseFact?.media??[]),...responseFact?.examples.map(example=>example.mediaType)??[]])]:scope.kind==='response-map'?responseMedia:undefined;
        const identity=memberKey(context,scope,media),reusable=referenceKinds.has(scope.kind)||scope.kind==='root',known=reusable?nodes.get(identity):undefined;if(known)return known;
        const node=mutable(context,scope);if(reusable)nodes.set(identity,node);nativeCreated.set(node,{context,scope});
        const doc=context.docs.get(scope.resource)!,original=doc.dataNode(scope.pointer)!,raw=original.value,referenceObject=context.referenceObject(raw,scope);
        const op=operations.get(key(context,scope));
        const reference=context.entryReferences().find(edge=>edge.resource===scope.resource&&edge.pointer===scope.pointer&&edge.kind===scope.kind&&edge.keyword==='$ref'&&!edge.connection);
        if(reference?.resolution==='resolved'){
            const siblings=[...original.children.keys()].filter(name=>name!=='$ref');
            if(siblings.length&&modernFamily(target))issue(scope,'migration.reference.ignored-siblings','The target would activate ignored Reference Object siblings; explicitly discard those preserved values or revise the source','decision',['discard-ignored-siblings']);
            const reached=context.scopeAs(reference.targetResource!,reference.targetPointer!,scope.kind);
            if(!reached)throw new SourceError('migration.output.reference','A native reference has no captured typed target');
            node.fields.set('$ref',migrationAddressOccurrence(native(context,reached,media),source(context,scope,scope.pointer+'/$ref')));
            for(const name of original.children.keys())if(name!=='$ref')node.omitted.add(name);
            if(original.children.size>1)retain(context,scope);return node;
        }
        const visit=(at:MutableCaptured,kind:string,pointer:string,originalValue:unknown)=>{
            for(const [name,item,next]of children(originalValue,kind,scope.family)){
                const path=pointer+'/'+escape(name),childScope=context.scopeAs(scope.resource,path,next);
                if(!childScope)continue;
                if(scope.kind==='response'&&name==='schema')continue;
                let member:MigrationOutputOccurrence;
                if(next==='schema')member=schemaUse(context,childScope,scope.kind==='header'?'response':scope.kind==='parameter'?'request':undefined);
                else if(next==='response')member=responseTarget(context,childScope,op?.produces??media);
                else member=native(context,childScope,next==='response-map'?op?.produces:undefined);
                if(scope.kind==='security-requirement'&&member.kind==='captured')
                    (member.origins as MigrationOutputSource[]).push(source(context,scope,path));
                at.fields.set(name,member);nativeChildren.add(member);
            }
        };
        const arrayFact=parameterArrays.get(key(context,scope));
        if(arrayFact){
            const members=arrayFact.members.filter(parameter=>!['body','formData'].includes(parameter.location??'')).map(parameter=>{
                const member=context.scopeAs(parameter.source.resource,parameter.source.pointer,'parameter');if(!member)throw new SourceError('migration.output.parameter','A captured Parameter member is missing');
                const occurrence=native(context,member);nativeChildren.add(occurrence);return occurrence;
            });
            (node as {members?:readonly MigrationOutputOccurrence[]}).members=members;return node;
        }
        visit(node,scope.kind,scope.pointer,raw);
        if(original.kind==='array'){
            (node as {members?:readonly MigrationOutputOccurrence[]}).members=[...original.children.keys()].map(name=>node.fields.get(name)??capturedField(context,scope,scope.pointer+'/'+name));
            node.fields.clear();
        }
        const flat=flats.get(key(context,scope));if(flat){
            for(const field of flat.fields)node.omitted.add(segments(field.pointer).at(-1)!);
            node.omitted.add('collectionFormat');node.fields.set('schema',flatSchema(flat));
            if(flat.serialization)for(const [name,item]of Object.entries(flat.serialization))node.fields.set(name,value(item));
        }
        if(scope.kind==='response'){
            const fact=responseFacts.get(key(context,scope));node.omitted.add('schema');node.omitted.add('examples');
            if(fact?.schema){
                const content=new Map<string,MigrationOutputOccurrence>();
                for(const mediaType of media??fact.media){
                    const fields=new Map<string,MigrationOutputOccurrence>([['schema',schemaUse(context,fact.schema,'response')]]);
                    const example=fact.examples.find(example=>example.mediaType===mediaType);
                    if(example)fields.set('example',capturedField(context,scope,example.source.pointer));content.set(mediaType,mapping(fields));
                }
                node.fields.set('content',mapping(content));
            }
        }
        if(op){
            for(const name of ['schemes','consumes','produces'])node.omitted.add(name);
            if(op.servers)node.fields.set('servers',value(op.servers));
            if(op.body?.definition){
                const definition=context.scopeAs(op.body.definition.resource,op.body.definition.pointer,'parameter');
                if(!definition)throw new SourceError('migration.output.body','A captured body Parameter lost its definition');
                const occurrence=context.scopeAs(op.body.source.resource,op.body.source.pointer,'parameter')??definition;
                node.fields.set('requestBody',bodyUse(context,occurrence,op.consumes));
            }else if(op.formContent.length){
                const content=new Map<string,MigrationOutputOccurrence>();
                for(const media of op.formContent){
                    const properties=new Map<string,MigrationOutputOccurrence>(),encoding=new Map<string,MigrationOutputOccurrence>(),required:string[]=[];
                    for(const field of media.members){
                        const definition=field.parameter.definition!,parameter=context.scopeAs(definition.resource,definition.pointer,'parameter')!;
                        const property={...mutable(context,parameter),nativeKind:'schema'},allowed=new Set(field.fields.map(at=>segments(at.pointer).at(-1)!));
                        for(const name of property.document.dataNode(property.pointer)!.children.keys())if(!allowed.has(name))property.omitted.add(name);
                        for(const fact of field.primitive)effects(property,fact);
                        effects(property,{scope:parameter,fields:field.overrides});
                        for(const retired of field.retained){omit(property,retired.pointer.slice(parameter.pointer.length));retain(context,parameter,retired.pointer);}
                        const name=field.parameter.name!;properties.set(name,property);if(field.required)required.push(name);if(field.encoding)encoding.set(name,value(field.encoding));
                        retain(context,parameter);
                    }
                    const shape=new Map<string,MigrationOutputOccurrence>([['type',value('object')],['properties',mapping(properties)]]);
                    if(required.length)shape.set('required',value(required));
                    const fields=new Map<string,MigrationOutputOccurrence>([['schema',mapping(shape)]]);if(encoding.size)fields.set('encoding',mapping(encoding));content.set(media.mediaType,mapping(fields));
                }
                node.fields.set('requestBody',mapping([['required',value(op.forms.some(parameter=>context.docs.get(parameter.definition!.resource)!.dataNode(parameter.definition!.pointer)!.value.required===true))],['content',mapping(content)]]));
            }
        }
        const scheme=security.get(key(context,scope));if(scheme){
            if(scheme.type==='basic'){node.fields.set('type',value('http',source(context,scope,scope.pointer+'/type')));node.fields.set('scheme',value('basic'));}
            else if(scheme.type==='oauth2'){
                const flow=new Map<string,MigrationOutputOccurrence>();for(const field of scheme.fieldSources){const name=segments(field.pointer).at(-1)!;flow.set(name,capturedField(context,scope,field.pointer));node.omitted.add(name);}
                node.omitted.add('flow');node.fields.set('flows',mapping([[scheme.flow!,mapping(flow)]]));
            }
        }
        if(scope.kind==='root'&&scope.family==='3.2'&&target!=='3.2')node.omitted.add('$self');
        if(scope.kind==='components'&&target!=='3.2'){node.omitted.add('mediaTypes');node.fields.delete('mediaTypes');}
        if(scope.kind==='components'&&target==='3.0'){node.omitted.add('pathItems');node.fields.delete('pathItems');}
        uriEffects(node,context,scope);
        return node;
    };
    const newer=compileMigrationNewerOutput(newerFacts,{schema:(context,scope)=>schema(context,scope),native:(context,scope)=>native(context,scope)});
    const nativeEffects=new Map<string,MigrationNewerOutputEffect[]>();
    for(const effect of newer.effects){const id=key(effect.context,effect.scope),effects=nativeEffects.get(id)??[];effects.push(effect);nativeEffects.set(id,effects);}
    const applyNativeEffects=(node:MutableCaptured)=>{for(const effect of nativeEffects.get(key(node.context!,node.scope!))??[]){
        for(const name of effect.omitted){node.omitted.add(name);node.fields.delete(name);}
        for(const [name,member]of effect.fields){node.omitted.delete(name);node.fields.set(name,member);}
    }};
    for(const fact of nativeRoots){
        const {context,scope}=fact,node=native(context,scope) as MutableCaptured;
        if(scope.family!=='2.0'){
            node.fields.set('openapi',value(declaredVersion));
            roots.push({source:context.docs.get(scope.resource)!,occurrence:node});physical.set(scope.resource,node);continue;
        }
        const componentFields=new Map<string,MigrationOutputOccurrence>();
        const models=plan.models.filter(model=>model.scope.resource===scope.resource&&model.context.root===context.root);
        if(models.length)componentFields.set('schemas',mapping(models.map(model=>[model.name,schemaUse(context,model.scope)] as const),source(context,scope,'/definitions')));
        const parameterMap=plan.parameterMaps.find(map=>map.scope.resource===scope.resource&&map.context.root===context.root);
        if(parameterMap){
            const parameters=new Map<string,MigrationOutputOccurrence>(),bodies=new Map<string,MigrationOutputOccurrence>();
            for(const {name,parameter}of parameterMap.members){
                const member=context.scopeAs(parameter.source.resource,parameter.source.pointer,'parameter')!;
                if(parameter.location==='body'&&parameter.definition){const target=context.scopeAs(parameter.definition.resource,parameter.definition.pointer,'parameter')!;bodies.set(name,bodyUse(context,member,bodyFacts.get(key(context,target))?.media??[]));}
                else if(parameter.location==='formData')retain(context,member);
                else parameters.set(name,native(context,member));
            }
            if(parameters.size)componentFields.set('parameters',mapping(parameters,source(context,scope,'/parameters')));
            if(bodies.size)componentFields.set('requestBodies',mapping(bodies,source(context,scope,'/parameters')));
        }
        for(const [original,modern]of [['responses','responses'],['securityDefinitions','securitySchemes']]){
            const at=context.scopeAs(scope.resource,'/'+original,original==='responses'?'response-component-map':'security-map');
            if(at)componentFields.set(modern,native(context,at));
        }
        if(componentFields.size)node.fields.set('components',mapping(componentFields));
        for(const name of ['definitions','parameters','responses','securityDefinitions','swagger','host','basePath','schemes','consumes','produces']){node.omitted.add(name);node.fields.delete(name);}
        node.fields.set('servers',value(fact.servers!));node.fields.set('openapi',value(declaredVersion));
        roots.push({source:context.docs.get(scope.resource)!,occurrence:node});physical.set(scope.resource,node);
    }
    for(const node of new Set([...nativeCreated.keys(),...schemas.values()].filter((node):node is MutableCaptured=>node.kind==='captured'&&node.context!==undefined&&node.scope!==undefined)))applyNativeEffects(node);
    for(const item of newer.history){const owner=item.context.scope(item.source.resource,item.source.pointer);retain(item.context,owner,item.source.pointer);}
    const frameRoots:MigrationOutputRoot[]=[];
    for(const frame of frames.values()){
        const document=frame.context.docs.get(frame.resource.members[0].resource)!;
        const whole=frame.pointer===''&&!frame.context.specifications.has(document.id)&&
            frame.context.literalContainer(document.id,frame.pointer)===undefined&&!physical.has(document.id);
        const resource=whole?document.id:newResource('schema-resource',[frame.context.root,frame.resource.identity],document);
        frameRoots.push({source:document,...(whole?{}:{resource}),occurrence:frame.node});physical.set(resource,frame.node);
        if(!whole)schemaResources.push(resource);
    }
    roots.push(...frameRoots);
    for(const [doc,fields]of history)roots.push({source:doc,resource:newResource('history',doc.id,doc),occurrence:mapping(fields)});
    for(const [resource,doc]of resources)if(!physical.has(resource))roots.push({source:doc,occurrence:capturedMigrationOccurrence(doc,'',{opaque:true})});
    const references=new Map<MigrationOutputOccurrence,MigrationOutputOccurrence>();
    const referenceUse=(target:MigrationOutputOccurrence)=>{let use=references.get(target);if(!use){use=migrationReferenceOccurrence(target);references.set(target,use);}return {...use};};
    const placements=new Map<MigrationOutputOccurrence,{parent:MigrationOutputOccurrence;name:string;path:string}>();
    const replaceMember=(parent:MigrationOutputOccurrence,name:string,member:MigrationOutputOccurrence)=>{
        if(parent.kind==='mapping')(parent.fields as Map<string,MigrationOutputOccurrence>).set(name,member);
        else if(parent.kind==='array')(parent.members as MigrationOutputOccurrence[])[Number(name)]=member;
        else if(parent.kind==='captured'){
            if(parent.members)(parent.members as MigrationOutputOccurrence[])[Number(name)]=member;
            else (parent.fields as Map<string,MigrationOutputOccurrence>).set(name,member);
        }
    };
    const visitedMembers=new Set<MigrationOutputOccurrence>();
    const selectMembers=(parent:MigrationOutputOccurrence,path:string)=>{
        if(visitedMembers.has(parent))return;visitedMembers.add(parent);
        const fields=parent.kind==='mapping'?[...parent.fields]:parent.kind==='array'?parent.members.map((member,index)=>[String(index),member] as const):
            parent.kind==='captured'?parent.members?parent.members.map((member,index)=>[String(index),member] as const):[...parent.fields??[]].filter(([name])=>!parent.omitted?.has(name)):[];
        // Public native declarations choose their existing binding before an
        // equivalent inline use. This order changes no output source order.
        fields.sort(([a],[b])=>Number(b==='components')-Number(a==='components'));
        for(const [name,member]of fields){
            const at=path+'/'+escape(name),old=placements.get(member);
            if(old){replaceMember(parent,name,referenceUse(member));continue;}
            placements.set(member,{parent,name,path:at});selectMembers(member,at);
        }
    };
    for(const root of [...frameRoots,...roots.filter(root=>!frameRoots.includes(root))])selectMembers(root.occurrence,'');
    const inline=new Set<MigrationOutputOccurrence>(),pending:MigrationOutputOccurrence[]=[],seen=new Set<MigrationOutputOccurrence>();
    const walk=(occurrence:MigrationOutputOccurrence)=>{
        if(inline.has(occurrence))return;inline.add(occurrence);
        if(occurrence.kind==='reference'||occurrence.kind==='address'){pending.push(occurrence.target);return;}
        if(occurrence.kind==='mapping')for(const child of occurrence.fields.values())walk(child);
        else if(occurrence.kind==='array')for(const child of occurrence.members)walk(child);
        else if(occurrence.kind==='captured'){
            if(occurrence.members)for(const child of occurrence.members)walk(child);
            else for(const [name,child]of occurrence.fields??[])if(!occurrence.omitted?.has(name))walk(child);
        }
    };
    for(const root of roots)walk(root.occurrence);
    for(let index=0;index<pending.length;index++){
        const target=pending[index];if(inline.has(target)||seen.has(target))continue;seen.add(target);
        if(target.nativeKind==='schema'){registryMembers.push(target);selectMembers(target,'/allOf/'+(registryMembers.length-1));walk(target);continue;}
        const input=nativeCreated.get(target);if(!input)throw new SourceError('migration.output.placement','A generated reference has no planned final native membership');
        const root=roots.find(root=>root.source.id===input.context.root&&root.resource===undefined)?.occurrence;
        const group=input.scope.kind==='parameter'&&bodyParameters.has(key(input.context,input.scope))?'requestBodies':
            input.scope.kind==='response'?'responses':input.scope.kind==='parameter'?'parameters':input.scope.kind==='header'?'headers':input.scope.kind==='security'?'securitySchemes':undefined;
        if(root?.kind==='captured'&&group){
            let components=(root.fields as Map<string,MigrationOutputOccurrence>).get('components');
            if(!components){components=mapping([]);(root.fields as Map<string,MigrationOutputOccurrence>).set('components',components);}
            if(components.kind!=='mapping')throw new SourceError('migration.output.container','A final reusable native container has conflicting captured data');
            let container=(components.fields as Map<string,MigrationOutputOccurrence>).get(group);
            if(!container){container=mapping([]);(components.fields as Map<string,MigrationOutputOccurrence>).set(group,container);}
            const fields=container.kind==='mapping'?container.fields as Map<string,MigrationOutputOccurrence>:container.kind==='captured'?container.fields as Map<string,MigrationOutputOccurrence>:undefined;
            if(!fields)throw new SourceError('migration.output.container','A reusable native namespace is not a mapping');
            const stem='_migrated_'+group+'_'+digest([input.context.root,key(input.context,input.scope),index]);let name=stem,suffix=0;
            while(fields.has(name)||container.kind==='captured'&&container.document.dataNode(container.pointer+'/'+escape(name)))name=stem+'_'+(++suffix);
            fields.set(name,target);selectMembers(target,'/components/'+escape(group)+'/'+escape(name));walk(target);
        }else{
            const resource=newResource('object',[input.context.root,key(input.context,input.scope),index],input.context.docs.get(input.scope.resource)!);
            roots.push({source:input.context.docs.get(input.scope.resource)!,resource,occurrence:target});selectMembers(target,'');walk(target);
        }
    }
    if(registryMembers.length){
        const resource=newResource('schemas',[primary.root,target],registrySource),fields=new Map<string,MigrationOutputOccurrence>([['allOf',array(registryMembers)]]);
        if(modernFamily(target))fields.set('$schema',value(defaultSchemaDialect(target as '3.1'|'3.2')));
        roots.push({source:registrySource,resource,occurrence:mapping(fields)});schemaResources.push(resource);
    }
    const paths=new Map(roots.map(root=>{const id=root.resource??root.source.id;return [id,(id===primary.root?'openapi':nativeRoots.some(native=>native.scope.resource===id)?'openapi-'+digest(id):'resources/'+digest(id))+'.'+root.source.format] as const;}));
    const identifiers=new Map([...paths].map(([id,path])=>[id,destination?new URL(path,destination).href:id]));
    const emitted=layoutMigrationOccurrences(roots,[],(target,from,_keyword,_target,source)=>
        migrationReferenceAddress(emitted.semanticAddress(_target).resource,emitted.base(source),'#'+(('anchor'in source)&&source.anchor?encodeURIComponent(source.anchor):encodeURI(emitted.semanticAddress(_target).pointer).replaceAll('#','%23').replaceAll('?','%3F'))),
        {},identifiers,target);
    return Object.freeze({...emitted,paths,identifiers,roots:Object.freeze(roots),discriminatorWitness,schemaResources:Object.freeze(schemaResources),createdResources:generated,
        referenceKind:(context:ReferenceGraph,reference:GraphReference)=>{
            if(reference.kind!=='parameter'||reference.resolution!=='resolved')return reference.kind;
            const target=context.scopeAs(reference.targetResource!,reference.targetPointer!,'parameter');
            return target&&bodyParameters.has(key(context,target))?'request-body':'parameter';
        }});
}
