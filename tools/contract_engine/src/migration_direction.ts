import { children } from './contexts';
import { escape, SourceError } from './document';
import { schemaResourceContextIdentity, type GraphReference, type GraphScope, type ReferenceGraph } from './reference_graph';
import { propertyAccess } from './schema_access';
import { DiscriminatorModels } from './discriminator_models';
import type { SourceLocation } from './source_plan';
import type { MigrationIssue } from './migration_schema';
import { modernFamily } from './specification';
import { projectSchemaReference } from './schema_reference_projection';

type Direction='request'|'response';
type RequiredMembership=Readonly<{request:readonly number[];response:readonly number[]}>;
type AccessOwner=Readonly<{family:string;property:boolean;origin:GraphScope;required?:RequiredMembership}>;
type Child=Readonly<{scope:GraphScope;property:boolean;sameInstance:boolean}>;
const key=(location:SourceLocation)=>JSON.stringify([location.resource,location.pointer]);

type DiscriminatorBindings=Readonly<{models:ReadonlyMap<string,GraphScope>;unbound:readonly GraphScope[];defaultMapping?:GraphReference}>;
export type MigrationDirectionRequirement=Readonly<{
    context:ReferenceGraph;scope:GraphScope;affected:boolean;affectedSubjects:readonly Direction[];propertySensitive:boolean;subjects:readonly Direction[];
    flags:Readonly<{family:string;property:boolean;active:boolean;readOnly:boolean;writeOnly:boolean;required:readonly unknown[]|undefined}>;
    required?:RequiredMembership;
    children:readonly Child[];bindings?:readonly (readonly [string,GraphScope])[];defaultMapping?:GraphReference;
}>;

function discriminatorBindings(graph:ReferenceGraph,scope:GraphScope,selection:DiscriminatorModels,
    inspect:()=>void):DiscriminatorBindings {
    const doc=graph.docs.get(scope.resource)!,value=doc.dataNode(scope.pointer)?.value;
    const models=new Map<string,GraphScope>(),unbound:GraphScope[]=[];let defaultMapping:GraphReference|undefined;
    if(!Array.isArray(value?.oneOf)&&!Array.isArray(value?.anyOf)){
        for(const [name,model]of selection.models(scope,false))models.set(name,model);
    }else{
        for(const keyword of ['oneOf','anyOf'])for(const index of doc.dataNode(scope.pointer+'/'+keyword)?.children.keys()??[]){
            inspect();
            const reference=graph.referenceAs(scope.resource,scope.pointer+'/'+keyword+'/'+index,'$ref','schema');
            if(reference?.resolution!=='resolved')continue;
            const model=graph.scopeAs(reference.targetResource!,reference.targetPointer!,'schema');
            if(!model)throw new SourceError('migration.direction.discriminator','A composition choice has no captured Schema Object');
            const prefix='/components/schemas/';
            if(reference.targetResource===graph.root&&reference.targetPointer!.startsWith(prefix)&&
                !reference.targetPointer!.slice(prefix.length).includes('/'))
                models.set(reference.targetPointer!.slice(prefix.length).replace(/~1/g,'/').replace(/~0/g,'~'),model);
            else unbound.push(model);
        }
    }
    for(const reference of graph.references){
        inspect();
        if(reference.connection==='discriminator'&&reference.resource===scope.resource&&
            reference.pointer===scope.pointer+'/discriminator'&&reference.keyword==='defaultMapping')defaultMapping=reference;
        if(reference.connection!=='discriminator'||reference.pointer!==scope.pointer+'/discriminator/mapping'||reference.resource!==scope.resource)continue;
        if(reference.resolution!=='resolved')throw new SourceError('migration.direction.discriminator','A discriminator mapping has no captured target');
        const model=graph.scopeAs(reference.targetResource!,reference.targetPointer!,'schema');
        if(!model)throw new SourceError('migration.direction.discriminator','A discriminator mapping has no captured Schema Object');
        models.set(reference.keyword,model);
    }
    const covered=new Set([...models.values()].map(model=>key(selection.target(model)??model)));
    return {models,unbound:unbound.filter(model=>!covered.has(key(selection.target(model)??model))),...(defaultMapping?{defaultMapping}:{})};
}

function directionalReference(reference:GraphReference,target:string):boolean {
    return reference.kind==='schema'&&!reference.connection&&reference.resolution==='resolved'&&
        (reference.keyword==='$ref'||!modernFamily(target)&&reference.keyword==='$dynamicRef'&&projectSchemaReference(reference).state==='fixed');
}
function directionReference(context:ReferenceGraph,scope:GraphScope,target:string):GraphReference|undefined {
    const reference=context.referenceAs(scope.resource,scope.pointer,'$ref','schema')??
        context.referenceAs(scope.resource,scope.pointer,'$dynamicRef','schema');
    return reference&&directionalReference(reference,target)?reference:undefined;
}
function lexicalSubject(context:ReferenceGraph,scope:GraphScope):Direction|undefined {
    let pointer=scope.pointer,encoding=false;
    while(true){
        if(context.scopeAs(scope.resource,pointer,'response'))return 'response';
        if(context.scopeAs(scope.resource,pointer,'request-body')||context.scopeAs(scope.resource,pointer,'parameter'))return 'request';
        encoding||=context.scopeAs(scope.resource,pointer,'encoding')!==undefined;
        if(!pointer)return encoding?'request':undefined;
        pointer=pointer.slice(0,pointer.lastIndexOf('/'));
    }
}
function directionHeader(context:ReferenceGraph,scope:GraphScope):GraphScope|undefined {
    let pointer=scope.pointer;
    while(true){
        const header=context.scopeAs(scope.resource,pointer,'header');if(header)return header;
        if(!pointer)return;
        pointer=pointer.slice(0,pointer.lastIndexOf('/'));
    }
}

/** Qualify direction against the original typed occurrence. Final copies
 * inherit the other qualified schema effects before their subject-specific
 * overrides; no rewritten graph or material provenance chooses source policy. */
export function migrationDirectionRequirements(originalContexts:readonly ReferenceGraph[],families:readonly string[],target:string,
    issue:MigrationIssue):readonly MigrationDirectionRequirement[] {
    const converting=new Set(families.filter(family=>family==='2.0'&&target!=='2.0'||
        family==='3.0'&&(modernFamily(target)||target==='2.0')||modernFamily(family)&&target==='2.0'));
    if(!converting.size||!originalContexts.length)return Object.freeze([]);
    const contexts=originalContexts,scopeContexts=new WeakMap<object,ReferenceGraph>();
    const captured=contexts.flatMap(context=>{
        for(const scope of context.interpretedScopes())scopeContexts.set(scope,context);
        for(const reference of context.entryReferences())scopeContexts.set(reference,context);
        return [...context.entryScopes()].map(scope=>({context,scope}));
    });
    const contextOf=(scope:GraphScope):ReferenceGraph=>scopeContexts.get(scope)!;
    const key=(scope:GraphScope)=>JSON.stringify([contextOf(scope).root,scope.resource,scope.pointer,scope.kind,
        schemaResourceContextIdentity(scope),scope.baseOrigin,scope.schemaParent,scope.sourceKind]);
    const scopes=captured.filter(({scope})=>scope.kind==='schema').map(({scope})=>scope);
    const schemaReference=(context:ReferenceGraph,scope:GraphScope)=>directionReference(context,scope,target);
    let inspections=0;
    function inspect():void {
        if(++inspections>2000000)throw new SourceError('limit.migration.direction','Directional reference and URI inspection exceeds its bounded work');
    }
    const policies=new Map<string,AccessOwner>(scopes.map(scope=>{
        const context=contextOf(scope),value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        let required:RequiredMembership|undefined;
        if(scope.family==='3.0'&&!context.referenceObject(value,scope)&&Array.isArray(value?.required)){
            const request:number[]=[],response:number[]=[],accesses=new Map<string,ReturnType<typeof propertyAccess>>();
            for(const [index,name]of value.required.entries()){
                inspect();
                if(typeof name!=='string'){request.push(index);response.push(index);continue;}
                let access=accesses.get(name);
                if(!access){access=propertyAccess(context,scope,name);accesses.set(name,access);}
                if(!access.readOnly)request.push(index);if(!access.writeOnly)response.push(index);
            }
            required=Object.freeze({request:Object.freeze(request),response:Object.freeze(response)});
        }
        return [key(scope),{family:scope.family,property:/\/properties\/[^/]+$/.test(scope.pointer),origin:scope,...(required?{required}:{})}] as const;
    }));
    const report=(scope:GraphScope,code:string,message:string,reason:'implementation'|'source-incomplete'='implementation')=>
        issue(policies.get(key(scope))?.origin??scope,code,message,reason);
    const references=contexts.flatMap(context=>context.entryReferences());
    if(scopes.length>20000)throw new SourceError('limit.migration.direction','Directional mapping exceeds 20000 schema occurrences');
    const headerConsumers=new Map<GraphScope,GraphReference[]>();
    for(const reference of references){
        inspect();if(reference.kind!=='header'||reference.resolution!=='resolved')continue;
        const header=contextOf(reference).scopeAs(reference.targetResource!,reference.targetPointer!,'header');if(!header)continue;
        const incoming=headerConsumers.get(header)??[];incoming.push(reference);headerConsumers.set(header,incoming);
    }
    const descendants=new Map<string,Child[]>(),parents=new Map<string,Set<string>>();
    const connect=(child:GraphScope,parent:GraphScope)=>{
        const id=key(child),values=parents.get(id)??new Set<string>();values.add(key(parent));parents.set(id,values);
    };
    for(const scope of scopes){
        const context=contextOf(scope);
        const nested:Child[]=[];
        const visit=(value:unknown,kind:string,pointer:string,keyword:string)=>{
            for(const [name,item,next]of children(value,kind,scope.family)){
                const at=pointer+'/'+escape(name),first=keyword||name;
                if(next==='schema'){
                    const child=context.scopeAs(scope.resource,at,'schema');
                    if(child){nested.push({scope:child,property:first==='properties',sameInstance:['allOf','anyOf','oneOf','not','if','then','else'].includes(first)});connect(child,scope);}
                }else if(next==='schema-map'||next==='schema-array')visit(item,next,at,first);
            }
        };
        const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        if(!context.referenceObject(value,scope))visit(value,'schema',scope.pointer,'');
        descendants.set(key(scope),nested);
        const reference=schemaReference(context,scope);
        if(reference?.resolution==='resolved'){
            const target=context.scopeAs(reference.targetResource!,reference.targetPointer!,'schema');
            if(target)connect(target,scope);
        }
    }
    // Property position changes assertions only for Swagger's active
    // readOnly policy. Propagate that capability through same-instance edges;
    // modern-only recursion shares one directional owner instead of creating
    // an equivalent orphan discriminator for each caller position.
    const propertySensitive=new Set<string>(),propertyParents=new Map<string,Set<string>>(),propertyPending:string[]=[];
    const propertyEdge=(child:GraphScope,parent:GraphScope)=>{
        const id=key(child),values=propertyParents.get(id)??new Set<string>();values.add(key(parent));propertyParents.set(id,values);
    };
    for(const scope of scopes){
        for(const child of descendants.get(key(scope))??[])if(child.sameInstance)propertyEdge(child.scope,scope);
        const context=contextOf(scope),reference=schemaReference(context,scope);
        if(reference?.resolution==='resolved'){
            const target=context.scopeAs(reference.targetResource!,reference.targetPointer!,'schema');if(target)propertyEdge(target,scope);
        }
        const owner=policies.get(key(scope)),value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        if(converting.has(scope.family)&&owner?.family==='2.0'&&!owner.property&&!context.referenceObject(value,scope)&&value?.readOnly===true){
            propertySensitive.add(key(scope));propertyPending.push(key(scope));
        }
    }
    while(propertyPending.length)for(const parent of propertyParents.get(propertyPending.pop()!)??[]){
        inspect();if(!propertySensitive.has(parent)){propertySensitive.add(parent);propertyPending.push(parent);}
    }
    // Explicit mappings and entry-component names are separate from schema
    // assertions. Preserve their targets when a composition gets copied.
    const selections=new Map<ReferenceGraph,DiscriminatorModels>();
    const selection=(context:ReferenceGraph)=>{
        let selected=selections.get(context);
        if(!selected){selected=new DiscriminatorModels(context,'/components/schemas');selections.set(context,selected);}
        return selected;
    };
    const bindings=new Map<string,DiscriminatorBindings>();
    for(const scope of scopes){
        const value=contextOf(scope).docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        if(contextOf(scope).referenceObject(value,scope)||!value?.discriminator||typeof value.discriminator!=='object')continue;
        const context=contextOf(scope),selected=discriminatorBindings(context,scope,selection(context),inspect);
        bindings.set(key(scope),selected);
        for(const model of selected.models.values())connect(model,scope);
    }
    const affected=new Set<string>(),subjectChanges={request:new Set<string>(),response:new Set<string>()},pending:{id:string;subject:Direction}[]=[];
    for(const scope of scopes){
        const owner=policies.get(key(scope)),value=contextOf(scope).docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        if(!converting.has(scope.family)||!owner||!value||typeof value!=='object'||Array.isArray(value)||contextOf(scope).referenceObject(value,scope))continue;
        for(const subject of ['request','response'] as const){
            const changes=(owner.family==='2.0'||target==='2.0')?subject==='request'&&value.readOnly===true:
                owner.required!==undefined&&owner.required[subject].length!==value.required.length;
            if(changes){const id=key(scope);affected.add(id);subjectChanges[subject].add(id);pending.push({id,subject});}
        }
    }
    while(pending.length){
        const current=pending.pop()!;
        // Only containing or referencing assertions inherit this semantic
        // difference. An unchanged child retains its original occurrence.
        const connected=parents.get(current.id)??[];
        for(const id of connected)if(!subjectChanges[current.subject].has(id)){
            affected.add(id);subjectChanges[current.subject].add(id);pending.push({id,subject:current.subject});
        }
    }
    function directions(scope:GraphScope,seen=new Set<string>()):Set<Direction> {
        const identity=key(scope);if(seen.has(identity))return new Set<Direction>();
        if(seen.size>=128)throw new SourceError('limit.migration.direction','Directional consumer inspection exceeds 128 references');
        const visited=new Set(seen).add(identity);
        const context=contextOf(scope);
        const subject=lexicalSubject(context,scope);if(subject)return new Set<Direction>([subject]);
        const header=directionHeader(context,scope);
        const result=new Set<Direction>();
        if(header)for(const reference of headerConsumers.get(header)??[]){
            inspect();
            for(const direction of directions(reference,visited))result.add(direction);
        }
        return result;
    }
    const byId=new Map(scopes.map(scope=>{
        const context=contextOf(scope),value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        const active=!context.referenceObject(value,scope),required=policies.get(key(scope))?.required;
        const flags=Object.freeze({family:scope.family,property:/\/properties\/[^/]+$/.test(scope.pointer),active,
            readOnly:active&&value?.readOnly===true,writeOnly:active&&value?.writeOnly===true,
            required:active&&Array.isArray(value?.required)?Object.freeze([...value.required]):undefined});
        const children=Object.freeze((descendants.get(key(scope))??[]).map(child=>Object.freeze(child)));
        const selected=bindings.get(key(scope)),mapped=selected?.models,fallback=selected?.defaultMapping;
        return [key(scope),Object.freeze({context,scope,affected:affected.has(key(scope)),affectedSubjects:Object.freeze((['request','response'] as const).filter(subject=>subjectChanges[subject].has(key(scope)))),propertySensitive:propertySensitive.has(key(scope)),
            subjects:Object.freeze([...directions(scope)]),flags,children,...(required?{required}:{}),
            ...(mapped?{bindings:Object.freeze([...mapped].map(entry=>Object.freeze(entry)))}:{}),
            ...(fallback?{defaultMapping:fallback}:{})})] as const;
    }));
    const requirements=Object.freeze([...byId.values()]);
    if(!affected.size)return requirements;
    for(const scope of scopes)if(affected.has(key(scope))&&bindings.get(key(scope))?.unbound.length){
        report(bindings.get(key(scope))!.unbound[0],'migration.direction.discriminator-name',
            'This external or nested discriminator choice has no captured implicit component name or explicit wire mapping','source-incomplete');
        return requirements;
    }
    return requirements;
}
