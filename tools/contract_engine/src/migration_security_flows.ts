import type {MigrationArrayOccurrence,MigrationFieldPlan} from './migration_emission';
import {escape,segments,SourceError} from './document';
import type {GraphReference,GraphScope,ReferenceGraph} from './reference_graph';
import type {MigrationIssue} from './migration_schema';
import type {SourcePlan,SourceLocation} from './source_plan';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import {modernFamily} from './specification';
import {securityFlowOrder,securityRequirementAlternatives,securityRequirementChain} from './security_requirements';

const key=(at:SourceLocation)=>JSON.stringify([at.resource,at.pointer]);
type Binding=Readonly<{from:string;to:string}>;
type Flow=Readonly<{name?:string;value?:string}>;
type Prepared={scope:GraphScope;flows:readonly Flow[];uses:Map<string,readonly SourceLocation[]>;chain?:readonly SourceLocation[]};

/** Plan each actual native consumer directly in its final Swagger namespace.
 * A Scheme's finite captured chain qualifies its fields once; independently
 * configured URI bindings retain independent names and ordered alternatives.
 * Foreign fragments remain captured source data, never temporary flow owners. */
export function planSwaggerSecurity(graphs:readonly ReferenceGraph[],sources:ReadonlyMap<string,SourcePlan>,
    families:readonly string[],owners:MigrationSchemaOwners,issue:MigrationIssue,
    excludedNames:ReadonlySet<string>=new Set()):Readonly<{
        fields:readonly MigrationFieldPlan[];
        sequences:readonly Readonly<{source:SourceLocation;members:readonly MigrationArrayOccurrence[];graph:ReferenceGraph;scope:GraphScope}>[];
    }> {
    const fields:MigrationFieldPlan[]=[],sequences:{source:SourceLocation;members:readonly MigrationArrayOccurrence[];graph:ReferenceGraph;scope:GraphScope}[]=[];
    const prepared=new Map<string,Prepared>(),associated=new Set<string>(),retained=new Set<string>(),expanded=new Set<string>();
    const entries=[...graphs].filter(graph=>families.includes(graph.family)).sort((a,b)=>a.root.localeCompare(b.root));
    const nativeMaps=new Set(entries.filter(graph=>graph.docs.get(graph.root)?.dataNode('/components/securitySchemes')).map(graph=>graph.root));
    let work=0;
    const inspect=()=>{if(++work>2000000)throw new SourceError('limit.migration.security','OAuth specialization exceeds its bounded graph work');};
    const reservedNames=new Set(excludedNames);
    for(const graph of graphs){
        const container=graph.family==='2.0'?'/securityDefinitions':'/components/securitySchemes';
        if(graph.specifications.has(graph.root))for(const name of graph.docs.get(graph.root)?.dataNode(container)?.children.keys()??[]){inspect();reservedNames.add(name);}
        for(const reference of graph.entryReferences())if(reference.connection==='security'){inspect();reservedNames.add(reference.value);}
    }
    const copy=(graph:ReferenceGraph,source:SourceLocation,output:SourceLocation,scope?:GraphScope)=>fields.push({kind:'copy',
        source:{resource:source.resource,pointer:source.pointer},output:{resource:output.resource,pointer:output.pointer},
        captured:graph.docs.get(source.resource)!,context:graph,...(scope?{scope}:{})});
    const associate=(graph:ReferenceGraph,scope:GraphScope,output:SourceLocation)=>{
        const id=JSON.stringify([graph.root,scope.resource,scope.pointer]);
        fields.push({kind:'copy',source:{resource:scope.resource,pointer:scope.pointer},output,scope,context:graph,shallow:true,
            ...(associated.has(id)?{binding:'additional' as const}:{})});
        associated.add(id);
    };
    for(const graph of entries){
        const entry=sources.get(graph.root);
        if(!entry)throw new SourceError('migration.security.container','A Security Scheme requires its captured native entry');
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
            const result={scope,flows:supported?flows:[],uses:new Map<string,readonly SourceLocation[]>()};
            prepared.set(id,result);return result;
        };
        const prepare=(entered:GraphScope,identity:string,name?:string):readonly SourceLocation[]=>{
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
                    retained.add(key(at));fields.push({kind:'retain',source:{resource:at.resource,pointer:at.pointer},
                        origin:{resource:at.resource,pointer:at.pointer},label:'ignored_reference',context:graph,captured:graph.docs.get(at.resource)!});
                }
            }
            const locations:SourceLocation[]=[];
            for(const [index,flow]of captured.flows.entries()){
                inspect();
                const output=index===0&&name!==undefined?{resource:graph.root,pointer:'/securityDefinitions/'+escape(name)}:
                    owners.allocate(entry,'/securityDefinitions',index===0?'security_binding':'oauth_flow',
                        index===0?identity:JSON.stringify([identity,flow.name]),reserved);
                reserved.add(segments(output.pointer).at(-1)!);locations.push(output);
                const direct=index===0&&name!==undefined&&scope.resource===entered.resource&&scope.pointer===entered.pointer;
                const common=[...source.dataNode(scope.pointer)!.children.keys()].filter(field=>
                    !(flow.name!==undefined&&field==='flows')&&!(value.type==='http'&&['scheme','type'].includes(field)));
                const selected=new Set(common);
                if(value.type==='http')selected.add('type');
                if(flow.name!==undefined){
                    selected.add('flow');
                    for(const field of ['authorizationUrl','tokenUrl','scopes'])if(source.dataNode(scope.pointer+'/flows/'+flow.name+'/'+field))selected.add(field);
                }
                if(annotation)selected.add('description');
                if(index===0&&name!==undefined)for(const field of graph.docs.get(entered.resource)!.dataNode(entered.pointer)!.children.keys())
                    if(!selected.has(field))fields.push({kind:'omit',source:{...output,pointer:output.pointer+'/'+escape(field)}});
                if(!direct)for(const field of common){
                    inspect();if(field==='description'&&annotation&&(annotation.resource!==scope.resource||annotation.pointer!==scope.pointer))continue;
                    copy(graph,{...scope,pointer:scope.pointer+'/'+escape(field)},{...output,pointer:output.pointer+'/'+escape(field)},scope);
                }
                if(direct&&annotation)copy(graph,{...annotation,pointer:annotation.pointer+'/description'},
                    {...output,pointer:output.pointer+'/description'},annotation);
                if(value.type==='http')fields.push({kind:'value',source:{...output,pointer:output.pointer+'/type'},value:'basic'});
                if(flow.name!==undefined){
                    fields.push({kind:'value',source:{...output,pointer:output.pointer+'/flow'},value:flow.value});
                    const owner=graph.scopeAs(scope.resource,scope.pointer+'/flows/'+flow.name,'oauth-flow')!;
                    for(const field of ['authorizationUrl','tokenUrl','scopes']){
                        const pointer=scope.pointer+'/flows/'+flow.name+'/'+field;
                        if(source.dataNode(pointer))copy(graph,{...scope,pointer},{...output,pointer:output.pointer+'/'+field},owner);
                    }
                }
                if(annotation&&(annotation.resource!==scope.resource||annotation.pointer!==scope.pointer))
                    copy(graph,{...annotation,pointer:annotation.pointer+'/description'},{...output,pointer:output.pointer+'/description'},annotation);
                associate(graph,entered,output);
                if(scope.resource!==entered.resource||scope.pointer!==entered.pointer)associate(graph,scope,output);
            }
            if(annotation)descriptions.get(key(annotation))!.rendered=true;
            const result=Object.freeze(locations);captured.uses.set(identity,result);return result;
        };
        if(map){
            copy(graph,{resource:graph.root,pointer:'/components/securitySchemes'},{resource:graph.root,pointer:'/securityDefinitions'});
            fields.push({kind:'omit',source:{resource:graph.root,pointer:'/components/securitySchemes'}});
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
            const members:MigrationArrayOccurrence[]=[];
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
                    const variants=prepare(entered,identity,named).map(location=>segments(location.pointer).at(-1)!);
                    if(!variants.length)return [{from,to:from}];
                    if(variants.length!==1||variants[0]!==from)changed=true;
                    return variants.map(to=>({from,to}));
                });
                for(const alternative of securityRequirementAlternatives<Binding>(choices)){
                    members.push({sourcePointer:scope.pointer+'/'+index,names:new Map(alternative.filter(binding=>binding.from!==binding.to).map(binding=>[binding.from,binding.to]))});
                    if(members.length>2048)throw new SourceError('limit.migration.security','OAuth expansion exceeds 2048 requirements in one array');
                }
            }
            if(changed){expanded.add(occurrence);sequences.push({source:{resource:scope.resource,pointer:scope.pointer},members:Object.freeze(members),graph,scope});}
        }
        // An overridden annotation remains documentation, not an unused
        // first-flow authentication owner or a changed foreign fragment.
        const schemaNames=new Set(doc.dataNode('/components/schemas')?.children.keys()??[]);
        for(const {scope,rendered}of descriptions.values())if(!rendered){
            const output=owners.allocate(entry,'/definitions','security_documentation',JSON.stringify([graph.root,scope.resource,scope.pointer]),schemaNames);
            copy(graph,{...scope,pointer:scope.pointer+'/description'},{...output,pointer:output.pointer+'/description'},scope);
        }
    }
    return Object.freeze({fields:Object.freeze(fields),sequences:Object.freeze(sequences)});
}
