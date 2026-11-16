import {children} from './contexts';
import {escape,SourceError} from './document';
import {documentUriOccurrences} from './document_uris';
import {documentUriBase,pointerFragment,resolveUri,schemaResourceContextIdentity,type GraphReference,type GraphScope,type ReferenceGraph} from './reference_graph';
import {propertyAccess} from './schema_access';
import {DiscriminatorModels} from './discriminator_models';
import type {SourceLocation} from './source_plan';
import type {MigrationFieldPlan} from './migration_emission';
import type {MigrationIssue} from './migration_schema';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import {modernFamily} from './specification';
import {projectSchemaReference} from './schema_reference_projection';

type Direction='request'|'response';
type RequiredMembership=Readonly<{request:readonly number[];response:readonly number[]}>;
type AccessOwner=Readonly<{family:string;property:boolean;origin:GraphScope;required?:RequiredMembership}>;
type Child=Readonly<{scope:GraphScope;property:boolean;sameInstance:boolean}>;
const key=(location:SourceLocation)=>JSON.stringify([location.resource,location.pointer]);
const inside=(pointer:string,parent:string)=>pointer===parent||pointer.startsWith(parent+'/');
const address=(location:SourceLocation)=>location.resource+pointerFragment(location.pointer);

type DiscriminatorBindings=Readonly<{models:ReadonlyMap<string,GraphScope>;unbound:readonly GraphScope[];defaultMapping?:GraphReference}>;
export type MigrationDirectionRequirement=Readonly<{
    context:ReferenceGraph;scope:GraphScope;affected:boolean;affectedSubjects:readonly Direction[];propertySensitive:boolean;subjects:readonly Direction[];
    flags:Readonly<{family:string;property:boolean;active:boolean;readOnly:boolean;writeOnly:boolean;required:readonly unknown[]|undefined}>;
    required?:RequiredMembership;
    children:readonly Child[];bindings?:readonly (readonly [string,GraphScope])[];defaultMapping?:GraphReference;
}>;
export type MigrationDirectionPlan=Readonly<{fields:readonly MigrationFieldPlan[];requirements:readonly MigrationDirectionRequirement[]}>;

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

/** Transitional final field plans consume the same original requirements.
 * Native occurrence compilation reads migrationDirectionRequirements directly. */
export function planDirectionalSchemas(originalContexts:readonly ReferenceGraph[],families:readonly string[],target:string,
    issue:MigrationIssue,owners:MigrationSchemaOwners,
    reserve:(context:ReferenceGraph,scope:GraphScope,label:string,layout:'array-item'|'response-header',identity:string)=>SourceLocation):MigrationDirectionPlan {
    const requirements=migrationDirectionRequirements(originalContexts,families,target,issue);
    if(!requirements.length)return Object.freeze({fields:[],requirements});
    const contexts=originalContexts,scopeContexts=new WeakMap<object,ReferenceGraph>();
    for(const context of contexts){
        for(const scope of context.interpretedScopes())scopeContexts.set(scope,context);
        for(const reference of context.entryReferences())scopeContexts.set(reference,context);
    }
    const contextOf=(scope:GraphScope):ReferenceGraph=>scopeContexts.get(scope)!;
    const key=(scope:GraphScope)=>JSON.stringify([contextOf(scope).root,scope.resource,scope.pointer,scope.kind,
        schemaResourceContextIdentity(scope),scope.baseOrigin,scope.schemaParent,scope.sourceKind]);
    const scopes=requirements.map(requirement=>requirement.scope),byId=new Map(requirements.map(requirement=>[key(requirement.scope),requirement]));
    const affected=new Set(requirements.filter(requirement=>requirement.affected).map(requirement=>key(requirement.scope)));
    if(!affected.size)return Object.freeze({fields:[],requirements});
    const propertySensitive=new Set(requirements.filter(requirement=>requirement.propertySensitive).map(requirement=>key(requirement.scope)));
    const converting=new Set(families.filter(family=>family==='2.0'&&target!=='2.0'||
        family==='3.0'&&(modernFamily(target)||target==='2.0')||modernFamily(family)&&target==='2.0'));
    const policies=new Map(requirements.filter(requirement=>converting.has(requirement.scope.family)).map(requirement=>[key(requirement.scope),requirement.flags]));
    const descendants=new Map(requirements.map(requirement=>[key(requirement.scope),requirement.children]));
    const bindings=new Map(requirements.filter(requirement=>requirement.bindings!==undefined).map(requirement=>[key(requirement.scope),new Map(requirement.bindings)]));
    const references=contexts.flatMap(context=>context.entryReferences());
    const staticSchemaReference=(reference:GraphReference)=>directionalReference(reference,target);
    const schemaReference=(context:ReferenceGraph,scope:GraphScope)=>directionReference(context,scope,target);
    const uris=contexts.flatMap(context=>[...documentUriOccurrences(context)].map(uri=>{
        scopeContexts.set(uri.scope,context);return uri;
    }));
    let inspections=0;
    const fields:MigrationFieldPlan[]=[];
    const variants=new Map<string,SourceLocation>(),neutralVariants=new Map<string,SourceLocation>(),headerVariants=new Map<string,SourceLocation>();
    let edits=0,bytes=0;
    const emit=(field:MigrationFieldPlan)=>{
        if(!(field.kind==='copy'&&field.shallow)&&++edits>4096)
            throw new SourceError('limit.migration.direction','Directional specialization exceeds 4096 qualified field changes');
        fields.push(field);
    };
    const set=(location:SourceLocation,value:unknown)=>emit({kind:'value',source:location,value});
    const omit=(location:SourceLocation)=>emit({kind:'omit',source:location});
    const replace=set;
    function allocate(scope:GraphScope,label:string,identity:string,layout:'array-item'|'response-header'='array-item'):SourceLocation {
        if(variants.size+neutralVariants.size+headerVariants.size>=1024)throw new SourceError('limit.migration.direction','Directional specialization exceeds 1024 states');
        return reserve(contextOf(scope),scope,label,layout,identity);
    }
    function copy(scope:GraphScope,destination:SourceLocation,view?:Readonly<{subject:Direction;property:boolean}>):ReadonlySet<GraphScope> {
        const context=contextOf(scope),captured=context.docs.get(scope.resource)!,node=captured.dataNode(scope.pointer)!;
        const contained=new Set(context.containedScopes(scope));
        if((bytes+=node.range[1]-node.range[0])>16*1024*1024)
            throw new SourceError('limit.migration.direction','Directional schema copies exceed 16 MiB');
        // A directed assertion is a subject-specific representation, not the
        // global target of references to its original neutral schema.
        emit({kind:'copy',source:{resource:scope.resource,pointer:scope.pointer},output:destination,captured,context,scope,
            binding:view?'none':'neutral',...(view?{view}:{})});
        for(const child of contained){
            if(child.kind!=='schema'||typeof context.docs.get(child.resource)!.dataNode(child.pointer)?.value?.$id!=='string')continue;
            set({resource:destination.resource,pointer:destination.pointer+child.pointer.slice(scope.pointer.length)+'/$id'},child.base);
        }
        for(const uri of uris){
            inspect();
            if(contextOf(uri.scope)===context&&contained.has(uri.scope))
                set({resource:destination.resource,pointer:destination.pointer+uri.pointer.slice(scope.pointer.length)},resolveUri(uri.value,documentUriBase(contextOf(uri.scope),uri.scope)).href);
        }
        for(const reference of references){
            inspect();
            if(contextOf(reference)!==context||!['$ref','$dynamicRef','operationRef'].includes(reference.keyword)||reference.resolution!=='resolved'||
                reference.resource!==scope.resource||!inside(reference.pointer,scope.pointer))continue;
            const owner=context.referenceOwner(reference);if(!owner||!contained.has(owner))continue;
            if(reference.keyword==='$ref'||staticSchemaReference(reference))continue;
            // Dynamic references retain their captured named-anchor semantics;
            // a fixed-reference family lowering is a separate qualified effect.
            const reached=contextOf(reference).scopeAs(reference.targetResource!,reference.targetPointer!,'schema');
            const value=reference.keyword==='$dynamicRef'&&reference.dynamic&&modernFamily(target)&&reached?
                reached.base+'#'+encodeURIComponent(reference.dynamic.anchor):address({resource:reference.targetResource!,pointer:reference.targetPointer!});
            set({resource:destination.resource,pointer:destination.pointer+reference.pointer.slice(scope.pointer.length)+'/'+escape(reference.keyword)},value);
        }
        return contained;
    }
    function inspect():void {
        if(++inspections>2000000)throw new SourceError('limit.migration.direction','Directional reference and URI inspection exceeds its bounded work');
    }
    function neutral(scope:GraphScope,depth=0):SourceLocation {
        const identity=key(scope),known=neutralVariants.get(identity);
        if(known)return known;
        if(depth>128)throw new SourceError('limit.migration.direction','Neutral schema reference inspection exceeds 128 levels');
        const destination=allocate(scope,'neutral',identity);neutralVariants.set(identity,destination);
        const contained=copy(scope,destination);
        for(const reference of references){
            inspect();
            if(contextOf(reference)!==contextOf(scope)||!staticSchemaReference(reference)||
                reference.resource!==scope.resource||!inside(reference.pointer,scope.pointer))continue;
            const owner=contextOf(scope).referenceOwner(reference);if(!owner||!contained.has(owner))continue;
            const reached=contextOf(scope).scopeAs(reference.targetResource!,reference.targetPointer!,'schema');
            if(!reached)throw new SourceError('migration.direction.reference','A neutral schema reference has no captured target');
            if(affected.has(key(reached)))neutral(reached,depth+1);
        }
        for(const nested of scopes)if(contained.has(nested)&&bindings.has(key(nested)))
            rewriteBindings(nested,{resource:destination.resource,pointer:destination.pointer+nested.pointer.slice(scope.pointer.length)},undefined,depth);
        return destination;
    }
    function rewriteBindings(scope:GraphScope,location:SourceLocation,direction:Direction|undefined,depth:number):void {
        for(const [name,model]of bindings.get(key(scope))??[]){
            const selected=affected.has(key(model))?(direction?variant(model,direction,false,depth+1):neutral(model,depth+1)):
                owners.entryOwner(contextOf(scope).root,model,'schema');
            set({...location,pointer:location.pointer+'/discriminator/mapping/'+escape(name)},address(selected));
        }
        const fallback=byId.get(key(scope))?.defaultMapping;
        if(fallback?.resolution==='resolved'){
            const model=contextOf(scope).scopeAs(fallback.targetResource!,fallback.targetPointer!,'schema');
            if(!model)throw new SourceError('migration.direction.discriminator','The default mapping has no captured Schema Object');
            const selected=affected.has(key(model))?(direction?variant(model,direction,false,depth+1):neutral(model,depth+1)):
                owners.entryOwner(contextOf(scope).root,model,'schema');
            set({...location,pointer:location.pointer+'/discriminator/defaultMapping'},address(selected));
        }
    }
    function variant(scope:GraphScope,direction:Direction,property:boolean,depth=0):SourceLocation {
        property=property&&propertySensitive.has(key(scope));
        const identity=JSON.stringify([key(scope),direction,property]),known=variants.get(identity);
        if(known)return known;
        if(depth>128)throw new SourceError('limit.migration.direction','Directional schema references exceed 128 levels');
        const destination=allocate(scope,direction,identity);
        variants.set(identity,destination);
        let assertions=destination;
        const swagger=policies.get(key(scope))?.family==='2.0';
        // Even a request-only inline source retains a neutral material owner
        // for its response annotation and original provenance. It cannot be
        // an asserting allOf branch here: Swagger would reject the request.
        if(target==='2.0'&&direction==='request')neutral(scope,depth+1);
        if(swagger){
            // Keep neutral examples/defaults associated with their unchanged
            // constraints. The second branch adds directional assertions only.
            set(destination,{allOf:[{$ref:address(neutral(scope))}]});
            assertions={...destination,pointer:destination.pointer+'/allOf/1'};
        }
        copy(scope,assertions,{subject:direction,property:property||policies.get(key(scope))?.property===true});
        walk(scope,assertions,direction,property,depth);
        return destination;
    }
    function walk(scope:GraphScope,location:SourceLocation,direction:Direction,property:boolean,depth:number):void {
        if(depth>128)throw new SourceError('limit.migration.direction','Directional schema traversal exceeds 128 levels');
        const value=contextOf(scope).docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        if(!value||typeof value!=='object'||Array.isArray(value))return;
        const owner=policies.get(key(scope));
        const swagger=owner?.family==='2.0';
        if(owner?.family==='2.0'&&direction==='request'&&owner.readOnly&&(property||owner.property)){
            // Other annotations and their original associations remain in the
            // neutral branch; only this generated assertion is unsatisfiable.
            replace(location,{not:{}});return;
        }
        if(swagger&&owner.active){
            for(const annotation of ['example','examples','default','readOnly'])if(Object.hasOwn(value,annotation))
                omit({...location,pointer:location.pointer+'/'+annotation});
        }
        // Swagger's active readOnly rejects request values. In a request
        // variant of a 3.x schema retain its assertions and exact values but
        // leave that response annotation with the neutral/response owners.
        // This follows BusyAPI's documented annotation-only modern policy.
        if(target==='2.0'&&owner&&owner.family!=='2.0'&&direction==='request'&&owner.readOnly){
            omit({...location,pointer:location.pointer+'/readOnly'});
        }
        const context=contextOf(scope),reference=schemaReference(context,scope);
        if(reference?.resolution==='resolved'){
            const reached=context.scopeAs(reference.targetResource!,reference.targetPointer!,'schema');
            if(!reached)throw new SourceError('migration.direction.reference','A directional schema reference has no captured target');
            set({...location,pointer:location.pointer+'/'+escape(reference.keyword)},affected.has(key(reached))?
                address(variant(reached,direction,property,depth+1)):address(owners.entryOwner(context.root,reached,'schema')));
        }
        rewriteBindings(scope,location,direction,depth);
        const at=location.pointer;
        const membership=byId.get(key(scope))?.required?.[direction];
        if(owner?.family==='3.0'&&membership&&Array.isArray(value.required)){
            const retained=new Set(membership);
            if(!retained.size&&value.required.length)omit({resource:location.resource,pointer:at+'/required'});
            else for(let index=0;index<value.required.length;index++)if(!retained.has(index))omit({resource:location.resource,pointer:at+'/required/'+index});
        }
        for(const child of descendants.get(key(scope))??[]){
            const pointer=at+child.scope.pointer.slice(scope.pointer.length);
            walk(child.scope,{resource:location.resource,pointer},direction,child.property||child.sameInstance&&property,depth+1);
        }
    }
    function containingHeader(scope:GraphScope):GraphScope|undefined {
        return directionHeader(contextOf(scope),scope);
    }
    const schemaRoots=scopes.filter(scope=>!contextOf(scope).schemaParentsOf(scope).some(parent=>byId.has(key(parent))));
    const headerSchemas=new Map<string,GraphScope[]>(),affectedHeaders=new Set<string>();
    for(const scope of schemaRoots)if(affected.has(key(scope))){
        const header=containingHeader(scope);if(!header)continue;
        const id=key(header),owned=headerSchemas.get(id)??[];owned.push(scope);headerSchemas.set(id,owned);affectedHeaders.add(id);
    }
    const headerReferences=references.filter(reference=>reference.kind==='header'&&reference.resolution==='resolved'&&reference.keyword==='$ref');
    let changed=true;
    while(changed){
        changed=false;
        for(const reference of headerReferences){
            const target=contextOf(reference).scopeAs(reference.targetResource!,reference.targetPointer!,'header');
            if(target&&affectedHeaders.has(key(target))&&!affectedHeaders.has(key(reference))){affectedHeaders.add(key(reference));changed=true;}
        }
    }
    function headerVariant(scope:GraphScope,direction:Direction,depth=0):SourceLocation {
        const identity=JSON.stringify([key(scope),direction]),known=headerVariants.get(identity);
        if(known)return known;
        if(depth>128||headerVariants.size>=512)throw new SourceError('limit.migration.direction','Directional Header specialization exceeds its bounded state/depth');
        const destination=allocate(scope,'header_'+direction,identity,'response-header');headerVariants.set(identity,destination);
        copy(scope,destination,{subject:direction,property:false});
        const context=contextOf(scope),reference=context.referenceAs(scope.resource,scope.pointer,'$ref','header');
        if(reference?.resolution==='resolved'){
            const reached=context.scopeAs(reference.targetResource!,reference.targetPointer!,'header');
            if(!reached)throw new SourceError('migration.direction.header','The captured Header reference has no typed target');
            set({...destination,pointer:destination.pointer+'/$ref'},address(headerVariant(reached,direction,depth+1)));
        }else{
            for(const schema of headerSchemas.get(key(scope))??[]){
                const at={resource:destination.resource,pointer:destination.pointer+schema.pointer.slice(scope.pointer.length)};
                replace(at,{$ref:address(variant(schema,direction,false))});
            }
        }
        return destination;
    }
    // A reusable Header can occur in both request encoding and responses. Split
    // its reference graph as well, so one physical schema is never assigned two
    // directions and an alias chain retains its own original definition.
    for(const reference of headerReferences){
        const reached=contextOf(reference).scopeAs(reference.targetResource!,reference.targetPointer!,'header');
        if(!reached||!affectedHeaders.has(key(reached)))continue;
        const subject=lexicalSubject(contextOf(reference),reference);if(!subject)continue;
        set({resource:reference.resource,pointer:reference.pointer+'/$ref'},address(headerVariant(reached,subject)));
    }
    // Definitions that remain neutral must not keep links into an inline
    // occurrence whose descendants are about to be replaced. Their own stable
    // copies retain the original schema and exact payload associations.
    for(const reference of references){
        if(!staticSchemaReference(reference))continue;
        const reached=contextOf(reference).scopeAs(reference.targetResource!,reference.targetPointer!,'schema');
        if(reached&&affected.has(key(reached)))set({resource:reference.resource,pointer:reference.pointer+'/'+escape(reference.keyword)},address(neutral(reached)));
    }
    // A public neutral binding selects the one retained definition. Keeping a
    // second concrete discriminator here would orphan its inheritance edges
    // after those edges have moved to the neutral owner.
    for(const scope of schemaRoots)if(affected.has(key(scope))&&!byId.get(key(scope))!.subjects.length){
        replace(scope,{$ref:address(neutral(scope))});
        owners.retainBinding(contextOf(scope).root,scope);
    }
    for(const scope of schemaRoots){
        if(!affected.has(key(scope)))continue;
        const header=containingHeader(scope);
        if(header&&affectedHeaders.has(key(header))&&!lexicalSubject(contextOf(scope),scope))continue;
        const roles=byId.get(key(scope))!.subjects;
        if(roles.length>1){
            if(header&&affectedHeaders.has(key(header)))continue;
            for(const direction of roles)variant(scope,direction,false);
            continue;
        }
        if(!roles.length)continue;
        const direction=roles[0];
        const selected=variant(scope,direction,false);
        replace(scope,{$ref:address(selected)});
    }
    return Object.freeze({fields:Object.freeze(fields),requirements});
}
