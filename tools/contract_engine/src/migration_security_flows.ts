import type {MigrationArrayOccurrence,MigrationFieldPlan} from './migration_emission';
import {escape,segments,SourceError} from './document';
import type {GraphReference,GraphScope,ReferenceGraph} from './reference_graph';
import type {MigrationIssue} from './migration_schema';
import type {SourcePlan,SourceLocation} from './source_plan';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import {modernFamily} from './specification';
import {securityFlowOrder,securityRequirementAlternatives,securityRequirementChain} from './security_requirements';

import {capturedMigrationOccurrence,migrationValueOccurrence,type MigrationOutputOccurrence} from './migration_occurrences';

const key=(at:SourceLocation)=>JSON.stringify([at.resource,at.pointer]);
type Binding=Readonly<{from:string;to:string}>;
type Flow=Readonly<{name?:string;value?:string}>;
type CapturedSecurityOutput=Extract<MigrationOutputOccurrence,{kind:'captured'}>&Readonly<{names?:ReadonlyMap<string,string>}>;
export type MigrationSecurityDefinition=Readonly<{context:ReferenceGraph;name:string;sourceScope:GraphScope;definitionScope:GraphScope;
    occurrence:CapturedSecurityOutput;authoredName?:string;first:boolean}>;
export type MigrationSecurityOutput=Readonly<{
    maps:readonly Readonly<{context:ReferenceGraph;scope:GraphScope}>[];
    definitions:readonly MigrationSecurityDefinition[];
    requirements:readonly Readonly<{context:ReferenceGraph;scope:GraphScope;members:readonly CapturedSecurityOutput[]}>[];
    history:readonly Readonly<{context:ReferenceGraph;source:SourceLocation}>[];
    documentation:readonly Readonly<{context:ReferenceGraph;scope:GraphScope;description:CapturedSecurityOutput}>[];
}>;
type ReserveName=(context:ReferenceGraph,scope:GraphScope,label:string,identity:string,reserved:ReadonlySet<string>)=>string;
type Prepared={scope:GraphScope;flows:readonly Flow[];uses:Map<string,readonly MigrationSecurityDefinition[]>;chain?:readonly SourceLocation[]};

/** Qualified fields use their original CST and URI owner. An alias contributes
 * its actual annotation precedence and source binding, never a working copy. */
function securityDefinitionOutput(context:ReferenceGraph,entered:GraphScope,scope:GraphScope,flow:Flow,annotation?:GraphScope):CapturedSecurityOutput {
    const document=context.docs.get(scope.resource)!,value=document.dataNode(scope.pointer)!.value;
    const fields=new Map<string,MigrationOutputOccurrence>(),omitted=new Set<string>();
    if(value.type==='http'){omitted.add('scheme');fields.set('type',migrationValueOccurrence('basic'));}
    if(flow.name!==undefined){
        omitted.add('flows');fields.set('flow',migrationValueOccurrence(flow.value));
        const owner=context.scopeAs(scope.resource,scope.pointer+'/flows/'+flow.name,'oauth-flow')!;
        for(const name of ['authorizationUrl','tokenUrl','scopes']){
            const pointer=owner.pointer+'/'+name;
            if(document.dataNode(pointer))fields.set(name,capturedMigrationOccurrence(document,pointer,{context,scope:owner}));
        }
    }
    if(annotation)fields.set('description',capturedMigrationOccurrence(context.docs.get(annotation.resource)!,annotation.pointer+'/description',{context,scope:annotation}));
    const alias=entered.resource!==scope.resource||entered.pointer!==scope.pointer;
    return Object.freeze({...capturedMigrationOccurrence(document,scope.pointer,{context,scope}),fields,omitted,nativeKind:'security',
        ...(alias?{origins:Object.freeze([{document:context.docs.get(entered.resource)!,pointer:entered.pointer,context,scope:entered}])}:{})}) as CapturedSecurityOutput;
}

/** One bounded native binding algorithm is shared by direct output and the
 * remaining staged adapter. It reserves final names only; captured addresses,
 * implicit identities and independent URI bindings never become coordinates. */
function securityOutput(graphs:readonly ReferenceGraph[],entries:readonly ReferenceGraph[],issue:MigrationIssue,
    reserveName:ReserveName,excludedNames:ReadonlySet<string>):MigrationSecurityOutput {
    const maps:MigrationSecurityOutput['maps'][number][]=[],definitions:MigrationSecurityDefinition[]=[],requirements:MigrationSecurityOutput['requirements'][number][]=[],
        history:MigrationSecurityOutput['history'][number][]=[],documentation:MigrationSecurityOutput['documentation'][number][]=[];
    if(!entries.length)return Object.freeze({maps:Object.freeze(maps),definitions:Object.freeze(definitions),requirements:Object.freeze(requirements),
        history:Object.freeze(history),documentation:Object.freeze(documentation)});
    const prepared=new Map<string,Prepared>(),retained=new Set<string>(),expanded=new Set<string>();
    const nativeMaps=new Set(entries.filter(graph=>graph.docs.get(graph.root)?.dataNode('/components/securitySchemes')).map(graph=>graph.root));
    let work=0;
    const inspect=()=>{if(++work>2000000)throw new SourceError('limit.migration.security','OAuth specialization exceeds its bounded graph work');};
    const reservedNames=new Set(excludedNames);
    for(const graph of graphs){
        const container=graph.family==='2.0'?'/securityDefinitions':'/components/securitySchemes';
        if(graph.specifications.has(graph.root))for(const name of graph.docs.get(graph.root)?.dataNode(container)?.children.keys()??[]){inspect();reservedNames.add(name);}
        for(const reference of graph.entryReferences())if(reference.connection==='security'){inspect();reservedNames.add(reference.value);}
    }
    for(const graph of entries){
        const doc=graph.docs.get(graph.root)!,map=doc.dataNode('/components/securitySchemes');
        const reserved=new Set(reservedNames);
        const descriptions=new Map<string,{scope:GraphScope;rendered:boolean}>();
        const qualify=(chain:readonly SourceLocation[]):Prepared=>{
            const definition=chain.at(-1)!,id=JSON.stringify([graph.root,definition.resource,definition.pointer]);
            const previous=prepared.get(id);if(previous)return previous;
            const scope=graph.scopeAs(definition.resource,definition.pointer,'security');
            if(!scope)throw new SourceError('migration.security.target','A Security Scheme has no finite captured definition');
            const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)!.value;
            let flows:Flow[]=[{}],supported=true;
            if(value.type==='oauth2'&&scope.family!=='2.0'){
                const names=securityFlowOrder.filter(name=>Object.hasOwn(value.flows??{},name));
                if(!names.length){
                    issue(scope,'migration.security.flows','Swagger requires one declared OAuth flow; an unspecified acquisition mechanism cannot be invented','target-representation');
                    supported=false;
                }
                if(Object.keys(value.flows??{}).some(name=>name.startsWith('x-'))){
                    issue({...scope,pointer:scope.pointer+'/flows'},'migration.security.flow-metadata','Swagger has no OAuth Flows Object in which to retain this authored extension','target-representation');
                    supported=false;
                }
                flows=[];
                for(const name of names){
                    inspect();
                    const lowered=({implicit:'implicit',password:'password',clientCredentials:'application',authorizationCode:'accessCode'} as Record<string,string>)[name];
                    if(!lowered){
                        issue({...scope,pointer:scope.pointer+'/flows/'+name},'migration.security.flow','Swagger cannot describe the device authorization grant','target-representation');
                        supported=false;continue;
                    }
                    const flow=value.flows[name];
                    if(Object.hasOwn(flow,'refreshUrl')&&flow.refreshUrl!==flow.tokenUrl){
                        issue(scope,'migration.security.refresh','A distinct OAuth refresh endpoint is not described by Swagger','target-representation');
                        supported=false;
                    }
                    for(const field of Object.keys(flow).filter(field=>field.startsWith('x-'))){
                        issue({...scope,pointer:scope.pointer+'/flows/'+name+'/'+field},'migration.security.flow-metadata','Swagger has no OAuth Flow Object in which to retain this authored extension','target-representation');
                        supported=false;
                    }
                    flows.push({name,value:lowered});
                }
            }else if(value.type==='apiKey'){
                if(!['query','header'].includes(value.in)){
                    issue(scope,'migration.security.location','Swagger API keys must be query or header parameters','target-representation');supported=false;
                }
            }else if(!(value.type==='http'&&value.scheme?.toLowerCase()==='basic')&&!(scope.family==='2.0'&&['basic','oauth2'].includes(value.type))){
                issue(scope,'migration.security.type','Swagger has no equivalent standard security scheme for this authentication type','target-representation');supported=false;
            }
            const result={scope,flows:supported?flows:[],uses:new Map<string,readonly MigrationSecurityDefinition[]>()};
            prepared.set(id,result);return result;
        };
        const prepare=(entered:GraphScope,identity:string,name?:string):readonly MigrationSecurityDefinition[]=>{
            const id=JSON.stringify([graph.root,entered.resource,entered.pointer]);
            let captured=prepared.get(id);
            const previous=captured?.uses.get(identity);if(previous)return previous;
            // This is the same finite definition/annotation chain used by
            // native requirement semantics; no URI or payload search is added.
            const chain=captured?.chain??securityRequirementChain(graph,entered);
            if(!chain)throw new SourceError('migration.security.target','A Security Scheme alias has no finite captured definition');
            captured={...(captured??qualify(chain)),chain};prepared.set(id,captured);
            if(!captured.flows.length){const empty=Object.freeze([]);captured.uses.set(identity,empty);return empty;}
            const {scope}=captured,source=graph.docs.get(scope.resource)!,value=source.dataNode(scope.pointer)!.value;
            let annotation:GraphScope|undefined;
            for(const at of chain){
                inspect();const owner=graph.scopeAs(at.resource,at.pointer,'security')!,value=graph.docs.get(at.resource)!.dataNode(at.pointer)!.value;
                if(typeof value.description==='string'&&(!graph.referenceObject(value,owner)||modernFamily(owner.family))){
                    annotation??=owner;
                    if(!descriptions.has(key(owner)))descriptions.set(key(owner),{scope:owner,rendered:false});
                }
                if(!graph.referenceObject(value,owner)||!nativeMaps.has(at.resource)||!/^\/components\/securitySchemes\/[^/]+$/.test(at.pointer))continue;
                const ignored=Object.keys(value).some(field=>field!=='$ref'&&(!modernFamily(owner.family)||!['description','summary'].includes(field)));
                if(ignored&&!retained.has(key(at))){
                    retained.add(key(at));history.push(Object.freeze({context:graph,source:Object.freeze({resource:at.resource,pointer:at.pointer})}));
                }
            }
            const variants:MigrationSecurityDefinition[]=[];
            for(const [index,flow]of captured.flows.entries()){
                inspect();
                const outputName=index===0&&name!==undefined?name:reserveName(graph,entered,index===0?'security_binding':'oauth_flow',
                    index===0?identity:JSON.stringify([identity,flow.name]),reserved);
                reserved.add(outputName);
                const occurrence=securityDefinitionOutput(graph,entered,scope,flow,annotation);
                const definition=Object.freeze({context:graph,name:outputName,sourceScope:entered,definitionScope:scope,
                    occurrence,authoredName:name,first:index===0});
                definitions.push(definition);variants.push(definition);
            }
            if(annotation)descriptions.get(key(annotation))!.rendered=true;
            const result=Object.freeze(variants);captured.uses.set(identity,result);return result;
        };
        if(map){
            const scope=graph.scopeAs(graph.root,'/components/securitySchemes','security-map');if(scope)maps.push(Object.freeze({context:graph,scope}));
            const named:{scope:GraphScope;name:string;alias:boolean}[]=[];
            for(const name of map.children.keys()){
                inspect();const scope=graph.scopeAs(graph.root,'/components/securitySchemes/'+escape(name),'security');
                if(scope&&graph.isEntryUse(scope))named.push({scope,name,alias:graph.referenceObject(doc.dataNode(scope.pointer)!.value,scope)});
            }
            // Authored concrete definitions keep canonical ownership even if
            // an earlier alias in the map points at that same definition.
            for(const alias of [false,true])for(const member of named)if(member.alias===alias)
                prepare(member.scope,JSON.stringify([graph.root,'component',member.name]),member.name);
        }
        const bindings=new Map<string,GraphReference>();
        for(const reference of graph.entryReferences())if(reference.connection==='security'){
            inspect();bindings.set(JSON.stringify([reference.resource,reference.pointer,reference.keyword]),reference);
        }
        for(const scope of graph.entryScopes()){
            const occurrence=JSON.stringify([graph.root,scope.resource,scope.pointer]);
            inspect();if(scope.kind!=='security-array'||expanded.has(occurrence))continue;
            const array=graph.docs.get(scope.resource)!.dataNode(scope.pointer);if(array?.kind!=='array')continue;
            let changed=false;
            const members:CapturedSecurityOutput[]=[];
            for(const index of array.children.keys()){
                const requirement=graph.docs.get(scope.resource)!.dataNode(scope.pointer+'/'+index)!;
                const choices=[...requirement.children.keys()].map(from=>{
                    inspect();const binding=bindings.get(JSON.stringify([scope.resource,scope.pointer+'/'+index,from]));
                    if(!binding||binding.resolution!=='resolved')return [{from,to:from}];
                    const entered=graph.scopeAs(binding.targetResource!,binding.targetPointer!,'security');
                    if(!entered)throw new SourceError('migration.security.target','A requirement has no captured Security Scheme');
                    const named=binding.targetUri===undefined&&entered.resource===graph.root&&/^\/components\/securitySchemes\/[^/]+$/.test(entered.pointer)
                        ?segments(entered.pointer).at(-1):undefined;
                    const identity=named===undefined?JSON.stringify([binding.resource,binding.pointer,binding.keyword,binding.targetResource,binding.targetPointer]):JSON.stringify([graph.root,'component',named]);
                    const variants=prepare(entered,identity,named).map(definition=>definition.name);
                    if(!variants.length)return [{from,to:from}];
                    if(variants.length!==1||variants[0]!==from)changed=true;
                    return variants.map(to=>({from,to}));
                });
                for(const alternative of securityRequirementAlternatives<Binding>(choices)){
                    const pointer=scope.pointer+'/'+index,owner=graph.scopeAs(scope.resource,pointer,'security-requirement')!;
                    members.push(Object.freeze({...capturedMigrationOccurrence(graph.docs.get(scope.resource)!,pointer,{context:graph,scope:owner}),
                        names:new Map(alternative.filter(binding=>binding.from!==binding.to).map(binding=>[binding.from,binding.to]))}) as CapturedSecurityOutput);
                    if(members.length>2048)throw new SourceError('limit.migration.security','OAuth expansion exceeds 2048 requirements in one array');
                }
            }
            if(changed){expanded.add(occurrence);requirements.push(Object.freeze({context:graph,scope,members:Object.freeze(members)}));}
        }
        // An overridden annotation remains documentation, not an unused
        // first-flow authentication owner or a changed foreign fragment.
        for(const {scope,rendered}of descriptions.values())if(!rendered)documentation.push(Object.freeze({context:graph,scope,
            description:capturedMigrationOccurrence(graph.docs.get(scope.resource)!,scope.pointer+'/description',{context:graph,scope}) as CapturedSecurityOutput}));
    }
    return Object.freeze({maps:Object.freeze(maps),definitions:Object.freeze(definitions),requirements:Object.freeze(requirements),
        history:Object.freeze(history),documentation:Object.freeze(documentation)});
}

export function compileMigrationSecurityOutput(contexts:readonly ReferenceGraph[],target:string,issue:MigrationIssue,
    callbacks:Readonly<{reserveName:ReserveName;reservedNames?:ReadonlySet<string>}>):MigrationSecurityOutput {
    const entries=target==='2.0'?contexts.filter(context=>['3.0','3.1','3.2'].includes(context.family)).sort((a,b)=>a.root.localeCompare(b.root)):[];
    return securityOutput(contexts,entries,issue,callbacks.reserveName,callbacks.reservedNames??new Set());
}

/** Temporary physical adapter. All scheme, alias, flow and requirement
 * decisions above are shared with final output; only field placement remains. */
export function planSwaggerSecurity(graphs:readonly ReferenceGraph[],sources:ReadonlyMap<string,SourcePlan>,
    families:readonly string[],owners:MigrationSchemaOwners,issue:MigrationIssue,excludedNames:ReadonlySet<string>=new Set()):Readonly<{
        fields:readonly MigrationFieldPlan[];sequences:readonly Readonly<{source:SourceLocation;members:readonly MigrationArrayOccurrence[];graph:ReferenceGraph;scope:GraphScope}>[];
    }> {
    const entries=[...graphs].filter(graph=>families.includes(graph.family)).sort((a,b)=>a.root.localeCompare(b.root));
    for(const graph of entries)if(!sources.has(graph.root))throw new SourceError('migration.security.container','A Security Scheme requires its captured native entry');
    const output=securityOutput(graphs,entries,issue,(context,scope,label,identity,reserved)=>segments(owners.allocate(sources.get(context.root)!,
        '/securityDefinitions',label,identity,new Set(reserved)).pointer).at(-1)!,excludedNames);
    const fields:MigrationFieldPlan[]=[],sequences:{source:SourceLocation;members:readonly MigrationArrayOccurrence[];graph:ReferenceGraph;scope:GraphScope}[]=[],associated=new Set<string>();
    const copy=(context:ReferenceGraph,source:SourceLocation,destination:SourceLocation,scope?:GraphScope)=>fields.push({kind:'copy',source,output:destination,
        captured:context.docs.get(source.resource)!,context,...(scope?{scope}:{})});
    const associate=(context:ReferenceGraph,scope:GraphScope,destination:SourceLocation)=>{
        const identity=JSON.stringify([context.root,scope.resource,scope.pointer]);
        fields.push({kind:'copy',source:{resource:scope.resource,pointer:scope.pointer},output:destination,scope,context,shallow:true,
            ...(associated.has(identity)?{binding:'additional' as const}:{})});associated.add(identity);
    };
    for(const {context,scope}of output.maps){copy(context,scope,{resource:context.root,pointer:'/securityDefinitions'});fields.push({kind:'omit',source:scope});}
    for(const {context,source}of output.history)fields.push({kind:'retain',source,origin:source,label:'ignored_reference',context,captured:context.docs.get(source.resource)!});
    for(const definition of output.definitions){
        const {context,sourceScope:entered,definitionScope:scope,occurrence}=definition;
        const destination={resource:context.root,pointer:'/securityDefinitions/'+escape(definition.name)},direct=definition.first&&definition.authoredName!==undefined&&entered.resource===scope.resource&&entered.pointer===scope.pointer;
        const selected=new Set([...occurrence.document.dataNode(occurrence.pointer)!.children.keys()].filter(name=>!occurrence.omitted?.has(name)));
        for(const name of occurrence.fields?.keys()??[])selected.add(name);
        if(definition.first&&definition.authoredName!==undefined)for(const name of context.docs.get(entered.resource)!.dataNode(entered.pointer)!.children.keys())
            if(!selected.has(name))fields.push({kind:'omit',source:{...destination,pointer:destination.pointer+'/'+escape(name)}});
        if(!direct)for(const name of selected)if(!occurrence.fields?.has(name))
            copy(context,{resource:scope.resource,pointer:scope.pointer+'/'+escape(name)},{...destination,pointer:destination.pointer+'/'+escape(name)},scope);
        for(const [name,member]of occurrence.fields??[]){
            const at={...destination,pointer:destination.pointer+'/'+escape(name)};
            if(member.kind==='value')fields.push({kind:'value',source:at,value:member.value});
            else {const captured=member as CapturedSecurityOutput;copy(context,{resource:captured.document.id,pointer:captured.pointer},at,captured.scope);}
        }
        associate(context,entered,destination);if(entered.resource!==scope.resource||entered.pointer!==scope.pointer)associate(context,scope,destination);
    }
    for(const {context,scope,members}of output.requirements)sequences.push({source:scope,graph:context,scope,members:Object.freeze(members.map(member=>{
        return {sourcePointer:member.pointer,names:member.names};
    }))});
    for(const {context,scope,description}of output.documentation){
        const names=new Set(context.docs.get(context.root)!.dataNode('/components/schemas')?.children.keys()??[]);
        const destination=owners.allocate(sources.get(context.root)!,'/definitions','security_documentation',JSON.stringify([context.root,scope.resource,scope.pointer]),names);
        copy(context,{resource:description.document.id,pointer:description.pointer},{...destination,pointer:destination.pointer+'/description'},scope);
    }
    return Object.freeze({fields:Object.freeze(fields),sequences:Object.freeze(sequences)});
}
