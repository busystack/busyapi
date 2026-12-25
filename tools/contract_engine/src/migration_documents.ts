import {createGraph,type Resource} from './engine';
import type {MigrationIssue} from './migration_schema';
import {sourceValueIdentity,type SourceLocation} from './source_plan';
import {supportedSchemaDialect,schemaResourceContextIdentity,sameSchemaDialect,type ReferenceGraph,type GraphScope,type GraphReference} from './reference_graph';
import {escape,segments,SourceError} from './document';
import {modernFamily} from './specification';
import {projectSchemaReference} from './schema_reference_projection';
import {DiscriminatorModels} from './discriminator_models';
import {swaggerMedia} from './swagger_operation';
import {migrationBodyApplicability,migrationOperationUses,migrationOperationServerField} from './migration_operation_contexts';
import {migrationServerSignature} from './migration_servers';
import {swaggerServers} from './swagger_servers';
import type {MigrationOperationBodyOutput} from './migration_operation';
import type {MigrationEncodingOutput} from './migration_encoding';
import type {MigrationNewerOutputEffect} from './migration_newer_output';
import type {MigrationMediaOccurrence} from './migration_media_objects';
import type {MigrationParameterOutput} from './migration_parameter_serialization';
import type {MigrationContentOutput} from './migration_schema_content';
import type {MigrationBinaryOutput} from './migration_binary';
import type {MigrationFlatNativeOutput,MigrationNativeMediaOutput} from './migration_downgrade';
import type {MigrationFormDataOutput} from './migration_form_downgrade';
import type {MigrationSchemaReferenceBinding} from './migration_occurrences';
import type {MigrationSecurityDefinition} from './migration_security_flows';
import type {MigrationMediaExamplesOutput} from './migration_object_metadata';
import {inactiveMigrationHeader} from './migration_media_schema';
import {ParameterSemantics} from './parameter_semantics';
import type {MigrationConditionalComplement} from './migration_conditions_output';
import {migrationValueJson} from './migration_emission';
import type {MigrationTuple} from './migration_schema_tuples';
import type {MigrationServerRouteApplication} from './migration_server_routes';
import {compare,decimal} from './exact_numbers';
import type {ExternalExampleResourcePacket} from './external_examples';

type Context=ReturnType<typeof createGraph>;
export type DocumentContext=Context;

/** Conversion owners come from actual entry uses, rather than dormant parsed
 * identities. Preserve differing contexts until the common allocator has
 * specialized them; payload/literal occurrences never become mutation owners. */
export function* migrationScopes(contexts:readonly ReferenceGraph[]):IterableIterator<GraphScope> {
    for(const {scope}of migrationScopeUses(contexts))yield scope;
}

export function* migrationScopeUses(contexts:readonly ReferenceGraph[]):IterableIterator<Readonly<{graph:ReferenceGraph;scope:GraphScope}>> {
    const seen=new Set<string>();
    for(const graph of contexts)for(const scope of graph.entryScopes()){
        const id=JSON.stringify([scope.resource,scope.pointer,scope.kind,schemaResourceContextIdentity(scope)]);
        if(seen.has(id))continue;
        if(seen.size>=200000)throw new SourceError('limit.migration.uses','Conversion ownership exceeds 200000 captured scope states');
        seen.add(id);yield {graph,scope};
    }
}

export function* migrationReferenceUses(contexts:readonly ReferenceGraph[]):IterableIterator<Readonly<{graph:ReferenceGraph;reference:GraphReference}>> {
    const seen=new Set<string>();let work=0;
    for(const graph of contexts)for(const reference of graph.entryReferences()){
        if((work+=1+(reference.dynamic?.candidates.length??0))>2000000)throw new SourceError('limit.migration.uses','Conversion references exceed 2000000 captured states');
        const id=JSON.stringify([reference.resource,reference.pointer,reference.kind,reference.connection,reference.keyword,
            reference.value,schemaResourceContextIdentity(reference),reference.resolution,reference.targetResource,reference.targetPointer,reference.dynamic]);
        if(!seen.has(id)){seen.add(id);yield {graph,reference};}
    }
}

export function* migrationReferences(contexts:readonly ReferenceGraph[]):IterableIterator<GraphReference> {
    for(const {reference}of migrationReferenceUses(contexts))yield reference;
}

/** Core 8.2.3.1 gives an assertion-only static forwarder the same meaning in
 * supported modern dialects when its captured base and target agree. This is
 * a proof about the actual use, not interchangeability of the dialects: any
 * sibling assertion/annotation, dynamic binding or unresolved target keeps
 * the independent context requirement. */
function equivalentForwarder(a:GraphScope,left:ReferenceGraph,b:GraphScope,right:ReferenceGraph):boolean {
    if(a.kind!=='schema'||b.kind!=='schema'||!modernFamily(a.family)||!modernFamily(b.family)||
        !supportedSchemaDialect(a)||!supportedSchemaDialect(b)||a.base!==b.base||a.resourcePointer!==b.resourcePointer)return false;
    const node=left.docs.get(a.resource)!.dataNode(a.pointer);
    if(node?.kind!=='object'||node.children.size!==1||typeof node.value.$ref!=='string')return false;
    const before=left.referenceAs(a.resource,a.pointer,'$ref','schema'),after=right.referenceAs(b.resource,b.pointer,'$ref','schema');
    return before?.resolution==='resolved'&&after?.resolution==='resolved'&&
        before.targetResource===after.targetResource&&before.targetPointer===after.targetPointer;
}

/** A bare native Security Scheme Reference Object contributes only its fixed
 * target. Keep every annotated alias as an owner in its own right; never use
 * terminal-definition equality to discard a description/summary override.
 * Cycles and unresolved locators remain subject to the ordinary graph guards. */
export function securityConnectionTarget(graph:ReferenceGraph,at:SourceLocation,inspect:()=>void):SourceLocation {
    const seen=new Set<string>();let current=at;
    for(let depth=0;depth<128;depth++){
        inspect();
        const id=JSON.stringify([current.resource,current.pointer]);if(seen.has(id))return at;
        seen.add(id);
        const scope=graph.scopeAs(current.resource,current.pointer,'security');
        const node=graph.docs.get(current.resource)?.dataNode(current.pointer);
        if(!scope||node?.kind!=='object'||node.children.size!==1||!graph.referenceObject(node.value,scope))return current;
        const edge=graph.referenceAs(current.resource,current.pointer,'$ref','security');
        if(edge?.resolution!=='resolved')return at;
        current={resource:edge.targetResource!,pointer:edge.targetPointer!};
    }
    throw new SourceError('limit.migration.owners','Security alias proof exceeds 128 captured references');
}

const nativeSecurityProfiles=new WeakMap<ReferenceGraph,Map<string,string|undefined>>();
/** These concrete declarations have identical field meaning in the supported
 * native families (including Swagger apiKey). Reference overrides and richer authentication
 * objects need their own representation proofs. Extensions stay exact data;
 * no URI, rendered annotation or family-dependent OAuth field is inferred. */
export function sharedNativeSecurityDefinition(graph:ReferenceGraph,scope:GraphScope,inspect:()=>void):string|undefined {
    const id=JSON.stringify([scope.resource,scope.pointer,scope.family]);
    let profiles=nativeSecurityProfiles.get(graph);if(!profiles){profiles=new Map();nativeSecurityProfiles.set(graph,profiles);}
    if(profiles.has(id))return profiles.get(id);
    profiles.set(id,undefined);
    if(!['2.0','3.0','3.1','3.2'].includes(scope.family))return;
    const node=graph.docs.get(scope.resource)?.dataNode(scope.pointer),value=node?.value;
    // Without link/HTML delimiters, CommonMark cannot introduce a relative
    // target. Plain descriptions retain identical rendering in both holders.
    if(typeof value?.description==='string'&&(value.description.includes('[')||value.description.includes('<')))return;
    const fields=value?.type==='apiKey'?new Set(['type','in','name','description']):value?.type==='http'?new Set(['type','scheme','bearerFormat','description']):undefined;
    if(node?.kind!=='object'||fields===undefined||![...node.children.keys()].every(name=>{
        inspect();return fields.has(name)||name.startsWith('x-');
    }))return;
    const identity=sourceValueIdentity(graph.docs.get(scope.resource)!,scope.pointer);
    profiles.set(id,identity);return identity;
}

/** Each complete description is also an entry context. Only established typed
 * uses own conversion semantics. A fragment retrieval's bookkeeping root is
 * neither an OpenAPI Object nor a schema use. Distinct contexts require
 * specialization unless their actual use has a shared representation proof.
 * Named connections are proved separately against each entry's namespace. */
export function migrationDocumentContexts(input:{root:string;resources:Resource[];exampleResources?:readonly ExternalExampleResourcePacket[]},primary:Context,intent:'ordinary'|'planner'='planner'):readonly DocumentContext[] {
    const contexts=[primary];
    for(const root of [...primary.graph.specifications.keys()].sort()){
        if(root===input.root)continue;
        contexts.push(createGraph({...input,root},intent,primary.exampleResources));
    }
    return contexts;
}

/** Conflicting occurrences seed the common specialization closure. Equivalent
 * forwarders need no variant themselves until their target acquires one. */
export function migrationContextDifferences(contexts:readonly Pick<DocumentContext,'graph'>[]):ReadonlyMap<string,ReadonlyMap<string,GraphScope>> {
    const scopes=new Map<string,{identity:string;scope:GraphScope;graph:ReferenceGraph}>(),different=new Set<string>();
    const bindings=new Map<string,string>();let work=0;
    const inspect=(steps=1)=>{
        if((work+=steps)>2000000)throw new SourceError('limit.migration.uses','Entry binding ownership exceeds 2000000 captured states');
    };
    const binding=(owner:GraphScope,field:string,value:string)=>{
        inspect();const id=JSON.stringify([owner.resource,owner.pointer,owner.kind]),key=JSON.stringify([id,field]);
        const previous=bindings.get(key);
        if(previous!==undefined&&previous!==value)different.add(id);
        if(previous===undefined)bindings.set(key,value);
    };
    for(const {graph}of contexts){
        const models=new DiscriminatorModels(graph),modernModels=new DiscriminatorModels(graph,'/components/schemas');
        for(const scope of graph.entryScopes()){
            inspect();
            if(scope.kind==='root'&&!graph.specifications.has(scope.resource))continue;
            const key=JSON.stringify([scope.resource,scope.pointer,scope.kind]);
            const identity=JSON.stringify([schemaResourceContextIdentity(scope),scope.schemaParent]);
            const previous=scopes.get(key);
            if(previous&&previous.identity!==identity&&!equivalentForwarder(previous.scope,previous.graph,scope,graph))different.add(key);
            if(!previous)scopes.set(key,{identity,scope,graph});
            if(scope.kind==='schema'&&scope.family==='2.0'){
                const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
                if(typeof value?.discriminator==='string'&&typeof value.$ref!=='string'){
                    const table=[...models.models(scope)].map(([name,model])=>[name,model.resource,model.pointer]).sort();
                    inspect(table.length);binding(scope,'discriminator-models',JSON.stringify(table));
                }
            }else if(scope.kind==='schema'){
                const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
                // Modern allOf dispatch is metadata, but its implicit names
                // still belong to this entry's components. It must seed the
                // same ownership closure as explicit mappings. Reference
                // siblings and adjacent unions retain their captured edges;
                // this table uses only the ordinary allOf model identity.
                if(value?.discriminator!==null&&typeof value?.discriminator==='object'&&
                    typeof value.$ref!=='string'&&!Array.isArray(value.oneOf)&&!Array.isArray(value.anyOf)){
                    const table=[...modernModels.models(scope,false)].map(([name,model])=>[name,model.resource,model.pointer]).sort();
                    inspect(table.length);binding(scope,'discriminator-models',JSON.stringify(table));
                }
            }
        }
        for(const reference of graph.entryReferences()){
            inspect(1+(reference.dynamic?.candidates.length??0));
            if(!reference.connection&&!reference.dynamic)continue;
            const owner=graph.referenceOwner(reference);if(!owner)continue;
            const target=reference.connection==='security'&&reference.resolution==='resolved'?
                securityConnectionTarget(graph,{resource:reference.targetResource!,pointer:reference.targetPointer!},inspect):undefined;
            const definition=target&&graph.scopeAs(target.resource,target.pointer,'security');
            // Equal simple definitions can retain one unchanged name in each
            // entry. The later per-entry connection proof still requires the
            // exact original target or a common-allocator material copy; value
            // equality never substitutes for that identity proof.
            const profile=definition&&sharedNativeSecurityDefinition(graph,definition,inspect);
            const security=profile===undefined?undefined:['shared-native-security',profile];
            binding(owner,JSON.stringify([reference.keyword,reference.connection]),JSON.stringify([
                reference.resolution,security??target?.resource??reference.targetResource,security?undefined:target?.pointer??reference.targetPointer,reference.targetUri,
                reference.dynamic?.anchor,reference.dynamic?.candidates.map(candidate=>[candidate.resource,candidate.pointer]).sort(),
            ]));
        }
        for(const operation of migrationOperationUses(graph)){
            inspect();const scope=operation.source;
            const field=migrationOperationServerField(graph,operation);
            const declared=field?graph.docs.get(field.resource)!.dataNode(field.pointer)?.value:undefined;
            const servers=scope.family==='2.0'?swaggerServers(graph,scope.resource,scope.pointer,()=>({resource:graph.root,pointer:'',generation:0,range:[0,0]})):
                declared?.length?declared.map((server:any)=>({...server,variables:server.variables??{},base:graph.retrievals.get(field!.resource)!})):
                !field||field.pointer==='/servers'?[{url:'/',variables:{},base:graph.retrievals.get(graph.root)!}]:[];
            binding(scope,'operation-servers',JSON.stringify(migrationServerSignature(servers)));
            if(scope?.family==='2.0')binding(scope,'operation-media',JSON.stringify([
                swaggerMedia(graph,scope.resource,scope.pointer,'consumes'),swaggerMedia(graph,scope.resource,scope.pointer,'produces'),
            ]));
            if(graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.children.has('requestBody'))
                binding(scope,'operation-body',JSON.stringify(migrationBodyApplicability(graph,scope)));
        }
    }
    return new Map(contexts.map(({graph})=>[graph.root,new Map([...graph.entryScopes()]
        .filter(scope=>different.has(JSON.stringify([scope.resource,scope.pointer,scope.kind])))
        .map(scope=>[JSON.stringify([scope.resource,scope.pointer,scope.kind]),scope]))]));
}

export type MigrationConnectionSubstitution=Readonly<{
    context:ReferenceGraph;reference:GraphReference;outputs:readonly SourceLocation[];
}&(
    {kind:'security-definition';target:GraphScope;complete:boolean}|
    {kind:'security-flow';definition:MigrationSecurityDefinition}|
    {kind:'media-envelope';occurrence:MigrationMediaOccurrence}|
    {kind:'media-declaration';declaration:GraphScope;chain:readonly GraphScope[]}|
    {kind:'named-multipart-application';effect:MigrationNewerOutputEffect}|
    {kind:'server-route-application';application:MigrationServerRouteApplication}|
    {kind:'example-literal';chain:readonly GraphScope[];proof:MigrationMediaExamplesOutput['literalProofs'][number]}|
    {kind:'native-declaration';replacement:NonNullable<MigrationFlatNativeOutput['replacement']>|MigrationNativeMediaOutput['replacement']|MigrationFormDataOutput['replacement'];occurrence?:MigrationMediaOccurrence}|
    {kind:'parameter-serialization';fact:MigrationParameterOutput}|
    {kind:'parameter-application';fact:MigrationParameterOutput;occurrence?:MigrationMediaOccurrence}
)>;
export type MigrationConditionalComplementLocation=Readonly<{
    proof:MigrationConditionalComplement;output:SourceLocation;complement:SourceLocation;
}>;
export type MigrationUnreachableTuple=Readonly<{fact:MigrationTuple;output:SourceLocation}>;
export type MigrationInactiveContent=Readonly<{
    context:ReferenceGraph;application:GraphScope;scope:GraphScope;
    proof:MigrationContentOutput['unapplied'][number]['proof']|MigrationBinaryOutput['unapplied'][number]['proof'];
}>;

/** Native target validity alone cannot establish that an implicit name still
 * selects the original definition. Prove its relocated physical owner for
 * every source entry, including names that intentionally vary by entry. Before
 * a family conversion/omission, ownership separation also proves static edges. */
export function proveMigrationConnections(source:ReferenceGraph,target:ReferenceGraph,mapped:(location:SourceLocation,scope:GraphScope|undefined)=>readonly SourceLocation[],issue:MigrationIssue,includeStatic=false,conversion?:Readonly<{family:string;kind:(reference:GraphReference)=>string;ignoredBodies?:readonly MigrationOperationBodyOutput['proof'][];inactiveEncodings?:readonly NonNullable<MigrationEncodingOutput['inactiveResponse']>[];substitutions?:readonly MigrationConnectionSubstitution[];inactiveContent?:readonly MigrationInactiveContent[];conditionalComplements?:readonly MigrationConditionalComplementLocation[];unreachableTuples?:readonly MigrationUnreachableTuple[];schemaReferenceBindings?:(reference:GraphReference)=>readonly MigrationSchemaReferenceBinding[]} >):void {
    let work=0;
    const inspect=()=>{if(++work>2000000)throw new SourceError('limit.migration.owners','Connection ownership proof exceeds 2000000 captured states');};
    const identity=(field:SourceLocation,kind:string,connection:string|undefined)=>JSON.stringify([
        field.resource,field.pointer,kind,connection==='operationId'||connection==='operationRef'?'operation':connection??'',
    ]);
    const connections=new Map(target.entryReferences().filter(reference=>reference.connection||(includeStatic||reference.kind==='schema')&&['$ref','$dynamicRef'].includes(reference.keyword)).map(reference=>[
        identity({...reference,pointer:reference.pointer+'/'+escape(reference.keyword)},reference.kind,reference.connection),reference]));
    const mappedSchemas=(location:SourceLocation)=>mapped(location,source.scopeAs(location.resource,location.pointer,'schema')).filter(location=>{
        const scope=target.scopeAs(location.resource,location.pointer,'schema');return scope!==undefined&&target.isEntryUse(scope);
    });
    const ignoredScopes=new Set<GraphScope>();
    for(const proof of conversion?.ignoredBodies??[])if(proof.context===source&&proof.operation.family==='3.0'&&
        proof.applicability.length&&proof.applicability.every(active=>!active)){
        const body=source.scopeAs(proof.operation.resource,proof.operation.pointer+'/requestBody','request-body');
        if(body)for(const scope of source.containedScopes(body)){inspect();ignoredScopes.add(scope);}
    }
    for(const proof of conversion?.inactiveEncodings??[])if(proof.context===source&&conversion?.family==='3.2'&&
        ['3.0','3.1'].includes(proof.occurrence.use.family)&&proof.occurrence.context.kind==='response'&&
        proof.encoding.resource===proof.occurrence.definition.resource&&proof.encoding.pointer===proof.occurrence.definition.pointer+'/encoding')
        for(const scope of source.containedScopes(proof.encoding)){inspect();ignoredScopes.add(scope);}
    const inactiveContent=new Set<GraphScope>();
    for(const fact of conversion?.inactiveContent??[]){
        inspect();const {application,scope,proof}=fact;
        if(fact.context!==source||!['2.0','3.0'].includes(conversion!.family)||
            application.kind!=='schema'||source.scopeAs(application.resource,application.pointer,'schema')!==application||
            scope.resource!==application.resource||scope.pointer!==application.pointer+'/contentSchema'||
            source.scopeAs(scope.resource,scope.pointer,'schema')!==scope)continue;
        const value=source.docs.get(application.resource)!.dataNode(application.pointer)!.value;
        const unapplied=proof.kind==='inactive-content'?!proof.domains.has('string')||proof.mediaTypeAbsent&&!Object.hasOwn(value,'contentMediaType'):
            proof.representation.context===source&&proof.representation.scope===application&&proof.representation.originalRaw&&proof.representation.rawCompatible===true;
        if(unapplied)for(const child of source.containedScopes(scope)){inspect();if(child.kind==='schema')inactiveContent.add(child);}
    }
    const substitutions=new Map<GraphReference,MigrationConnectionSubstitution[]>();
    for(const substitution of conversion?.substitutions??[]){
        inspect();if(substitution.context!==source)continue;
        const values=substitutions.get(substitution.reference)??[];values.push(substitution);substitutions.set(substitution.reference,values);
    }
    let parameters:ParameterSemantics|undefined;
    const declarationChains=new WeakSet<readonly GraphScope[]>();
    const capturedChain=(chain:readonly GraphScope[],kind:string):boolean=>{
        if(!chain.length||chain.length>128||chain[0].kind!==kind)return false;
        if(declarationChains.has(chain))return true;
        const valid=chain.every((scope,index)=>{
            inspect();if(source.scopeAs(scope.resource,scope.pointer,kind)!==scope)return false;
            const edge=source.referenceAs(scope.resource,scope.pointer,'$ref',kind),next=chain[index+1];
            return next?edge?.resolution==='resolved'&&source.scopeAs(edge.targetResource!,edge.targetPointer!,kind)===next:edge===undefined;
        });
        if(valid)declarationChains.add(chain);return valid;
    };
    // These native consumers already prove the transformation. Here the
    // original edge and actual final native membership remain independent of
    // that semantic proof; no generated text is interpreted as source input.
    const substituted=(reference:GraphReference,captured:GraphScope|undefined):boolean=>{
        const selected=substitutions.get(reference),owner=source.referenceOwner(reference);
        if(!selected?.length||!owner||reference.keyword!=='$ref'||reference.connection||
            source.referenceAs(reference.resource,reference.pointer,'$ref',reference.kind)!==reference)return false;
        const mediaEdge=(occurrence:MigrationMediaOccurrence):boolean=>{
            const index=occurrence.chain.indexOf(owner);
            return occurrence.entry===source.root&&occurrence.chain[0]===occurrence.use&&occurrence.chain.at(-1)===occurrence.definition&&
                source.scopeAs(occurrence.use.resource,occurrence.use.pointer,'media')===occurrence.use&&index>=0&&occurrence.chain[index+1]===captured;
        };
        return selected.every(substitution=>{
            inspect();
            if(!substitution.outputs.length||new Set(substitution.outputs.map(at=>JSON.stringify([at.resource,at.pointer]))).size!==substitution.outputs.length)return false;
            if(substitution.kind==='server-route-application'){
                const {application}=substitution,{scope,chain,routes}=application,index=chain.indexOf(owner);
                if(conversion!.family!=='2.0'||reference.kind!=='path-item'||application.context!==source||
                    scope.resource!==source.root||scope.kind!=='path-item'||!scope.pointer.startsWith('/paths/')||
                    source.scopeAs(scope.resource,scope.pointer,'path-item')!==scope||!source.isEntryUse(scope)||
                    chain[0]!==scope||index<0||chain[index+1]!==captured||!capturedChain(chain,'path-item')||!routes.length||
                    substitution.outputs.length!==new Set(routes.map(route=>route.path)).size)return false;
                const view=source.pathItem(scope);
                return routes.every(route=>{
                    inspect();const operation=route.operation,field=view.fields.get(operation.method),
                        original=source.scopeAs(operation.source.resource,operation.source.pointer,'operation'),
                        output=substitution.outputs.find(at=>at.resource===target.root&&at.pointer==='/paths/'+escape(route.path)),
                        item=output&&target.scopeAs(output.resource,output.pointer,'path-item');
                    if(route.context!==source||operation.pathItem.resource!==scope.resource||operation.pathItem.pointer!==scope.pointer||
                        !original||field?.resource!==original.resource||field.pointer!==original.pointer||
                        item?.family!=='2.0'||!target.isEntryUse(item))return false;
                    const delivered=target.pathItem(item).fields.get(operation.method);
                    return delivered!==undefined&&mapped(original,original).some(at=>at.resource===delivered.resource&&at.pointer===delivered.pointer);
                });
            }
            if(substitution.kind==='example-literal'){
                const {chain,proof}=substitution,index=chain.indexOf(owner);
                if(conversion!.family!=='2.0'||reference.kind!=='example'||index<0||chain[index+1]!==captured||
                    !proof.examples.includes(chain)||!source.isEntryUse(chain[0])||!capturedChain(chain,'example'))return false;
                // The coordinator has checked this producer's literal bytes.
                // Bind the consumed Example edge to that actual native field;
                // literal payload refs and Schema edges retain their own proof.
                return substitution.outputs.length===1&&substitution.outputs.every(at=>{
                    const parent=at.pointer.slice(0,at.pointer.lastIndexOf('/'));
                    const schema=at.pointer.endsWith('/example')?target.scopeAs(at.resource,parent,'schema'):undefined;
                    const response=parent.endsWith('/examples')&&segments(at.pointer).at(-1)===proof.media?
                        target.scopeAs(at.resource,parent.slice(0,parent.lastIndexOf('/')),'response'):undefined;
                    const scope=schema??response;
                    return scope?.family==='2.0'&&target.isEntryUse(scope)&&target.docs.get(at.resource)?.dataNode(at.pointer)!==undefined;
                });
            }
            if(substitution.kind==='named-multipart-application'){
                const {effect}=substitution,proof=effect.named,certificate=proof?.certificate,occurrence=effect.occurrence;
                if(!proof||!certificate||!proof.equivalent||!occurrence||effect.context!==source||reference.kind!=='schema'||!captured||
                    !['3.0','3.1'].includes(conversion!.family)||proof.qualifiedTarget!==conversion!.family||
                    effect.scope!==occurrence.definition||effect.scope.family!=='3.2'||
                    source.scopeAs(effect.scope.resource,effect.scope.pointer,'media')!==effect.scope||
                    occurrence.entry!==source.root||source.scopeAs(occurrence.use.resource,occurrence.use.pointer,'media')!==occurrence.use||
                    !source.isEntryUse(occurrence.use)||occurrence.context.kind!=='request-body'||
                    source.scopeAs(occurrence.context.resource,occurrence.context.pointer,'request-body')!==occurrence.context||
                    occurrence.use.resource!==occurrence.context.resource||occurrence.use.pointer!==occurrence.context.pointer+'/content/'+escape(occurrence.mediaType)||
                    occurrence.chain[0]!==occurrence.use||occurrence.chain.at(-1)!==effect.scope||!capturedChain(occurrence.chain,'media')||
                    !effect.fields.has('schema')||effect.omitted.has('schema')||substitution.outputs.length!==1)return false;
                const schema=source.scopeAs(effect.scope.resource,effect.scope.pointer+'/schema','schema'),
                    item=source.scopeAs(effect.scope.resource,effect.scope.pointer+'/itemSchema','schema');
                if(certificate.schema!==schema||certificate.item!==item||occurrence.schema!==schema||occurrence.itemSchema!==item)return false;
                if(schema&&certificate.roots[0]!==schema)return false;
                let application=owner===schema||owner===item;
                const parents=source.schemaParentsOf(owner),admitted=new Set<GraphScope>(schema?[schema]:[]);
                for(const root of certificate.roots){
                    inspect();if(!admitted.has(root)||source.scopeAs(root.resource,root.pointer,'schema')!==root)return false;
                    const edge=source.referenceAs(root.resource,root.pointer,'$ref','schema');
                    if(edge?.resolution==='resolved'&&!edge.connection){
                        const reached=source.scopeAs(edge.targetResource!,edge.targetPointer!,'schema');if(reached)admitted.add(reached);
                    }
                    const allOf=source.docs.get(root.resource)!.dataNode(root.pointer+'/allOf');
                    if(allOf?.kind==='array')for(const index of allOf.children.keys()){
                        inspect();const child=source.scopeAs(root.resource,root.pointer+'/allOf/'+index,'schema');
                        if(child&&source.schemaParentsOf(child).includes(root))admitted.add(child);
                    }
                    if(root===owner){application=true;continue;}
                    if(root.resource!==owner.resource||!owner.pointer.startsWith(root.pointer+'/')||!parents.includes(root))continue;
                    const tail=owner.pointer.slice(root.pointer.length),document=source.docs.get(root.resource)!;
                    if(tail==='/items'&&document.dataNode(root.pointer+'/items')!==undefined||
                        /^\/prefixItems\/(?:0|[1-9][0-9]*)$/.test(tail)&&document.dataNode(root.pointer+'/prefixItems')?.kind==='array'&&
                        document.dataNode(root.pointer+'/prefixItems')!.children.has(tail.slice('/prefixItems/'.length)))application=true;
                }
                if(!application)return false;
                const at=substitution.outputs[0];if(!at.pointer.endsWith('/schema'))return false;
                const parent=at.pointer.slice(0,-'/schema'.length);
                if(!mapped(occurrence.use,occurrence.use).some(output=>output.resource===at.resource&&output.pointer===parent))return false;
                const media=target.scopeAs(at.resource,parent,'media'),
                    output=target.scopeAs(at.resource,at.pointer,'schema');
                // This record binds the existing array-to-named certificate
                // to its emitted Media Schema. Final positional/Named proofs
                // still establish the complete language and wire mapping.
                return media?.family===conversion!.family&&output?.family===conversion!.family&&
                    target.isEntryUse(media)&&target.isEntryUse(output);
            }
            const native=substitution.kind==='native-declaration'?substitution.replacement:undefined;
            const kind=native?native.proof.kind==='flat-native-declaration'?native.application.kind:native.proof.kind==='native-response'?'response':'parameter':
                substitution.kind==='security-definition'||substitution.kind==='security-flow'?'security':substitution.kind==='media-envelope'||substitution.kind==='media-declaration'?'media':'parameter';
            if((native?![native.application.kind,'media'].includes(reference.kind):substitution.kind==='parameter-application'?!['schema','media'].includes(reference.kind):reference.kind!==kind)||!substitution.outputs.every(at=>{
                inspect();const scope=target.scopeAs(at.resource,at.pointer,kind);
                return scope!==undefined&&target.isEntryUse(scope)&&scope.family===conversion!.family;
            }))return false;
            if(substitution.kind==='security-definition'){
                if(substitution.target!==captured)return false;
                const complete=substitution.complete?mapped(captured!,captured):undefined;
                return complete===undefined||substitution.outputs.every(at=>complete.some(expected=>expected.resource===at.resource&&expected.pointer===at.pointer));
            }
            if(substitution.kind==='security-flow'){
                const definition=substitution.definition,edge=definition.inlinedReferences.find(edge=>edge.reference===reference);
                return conversion!.family==='2.0'&&definition.context===source&&edge?.context===source&&
                    edge.application===definition.sourceScope&&edge.scope===owner&&edge.target===captured&&
                    source.isEntryUse(definition.sourceScope)&&edge.chain[0]===definition.sourceScope&&
                    edge.chain.at(-1)===definition.definitionScope&&capturedChain(edge.chain,'security');
            }
            if(substitution.kind==='media-envelope'){
                return mediaEdge(substitution.occurrence);
            }
            if(substitution.kind==='media-declaration'){
                const {declaration,chain}=substitution,index=chain.indexOf(owner);
                if(declaration.family!=='3.2'||!/^\/components\/mediaTypes\/[^/]+$/.test(declaration.pointer)||
                    source.scopeAs(declaration.resource,declaration.pointer,'media')!==declaration||!source.isEntryUse(declaration)||
                    chain.length<2||chain.length>128||chain[0]!==declaration||index<0||chain[index+1]!==captured)return false;
                return capturedChain(chain,'media');
            }
            if(substitution.kind==='native-declaration'){
                const {replacement,occurrence}=substitution,{application,scope,proof}=replacement,chain=proof.chain;
                if(conversion!.family!=='2.0'||replacement.context!==source||
                    !(proof.kind==='flat-native-declaration'?['header','parameter'].includes(application.kind):
                        application.kind===(proof.kind==='native-response'?'response':'request-body'))||
                    source.scopeAs(application.resource,application.pointer,application.kind)!==application||!source.isEntryUse(application)||
                    chain[0]!==application||chain.at(-1)!==scope||!capturedChain(chain,application.kind))return false;
                if(reference.kind==='media'){
                    if(!occurrence||occurrence.context!==scope||!mediaEdge(occurrence))return false;
                    if(proof.kind==='flat-native-declaration'){
                        if(occurrence.schema!==('schema'in replacement?replacement.schema:undefined))return false;
                    }else if(proof.kind==='request-body-form-data'){
                        if(!proof.media.includes(occurrence))return false;
                    }else if(!proof.media.some(media=>media.occurrence===occurrence))return false;
                }else{
                    const index=chain.indexOf(owner);
                    if(index<0||chain[index+1]!==captured)return false;
                }
                if(proof.kind==='request-body-form-data')return substitution.outputs.length===proof.parameters.length&&substitution.outputs.every((at,index)=>{
                    inspect();const value=target.docs.get(at.resource)!.dataNode(at.pointer)!.value,parameter=proof.parameters[index];
                    return value.in==='formData'&&value.name===parameter.name&&(value.required===true)===parameter.required;
                });
                return proof.kind!=='request-body-parameter'||substitution.outputs.every(at=>target.docs.get(at.resource)!.dataNode(at.pointer)!.value.in==='body');
            }
            const fact=substitution.fact;
            let applied:boolean;
            if(substitution.kind==='parameter-serialization'){
                const definition=(parameters??=new ParameterSemantics(source)).occurrence(owner).definition;
                applied=definition!==undefined&&source.scopeAs(definition.resource,definition.pointer,'parameter')===fact.scope;
            }else{
                const occurrence=substitution.occurrence;
                applied=reference.kind==='schema'?owner===fact.schema:occurrence!==undefined&&occurrence.context===fact.scope&&
                    occurrence.definition.resource===fact.media?.resource&&occurrence.definition.pointer===fact.media?.pointer&&
                    occurrence.schema===fact.schema&&mediaEdge(occurrence);
            }
            return fact.context===source&&source.scopeAs(fact.scope.resource,fact.scope.pointer,'parameter')===fact.scope&&source.isEntryUse(fact.scope)&&applied&&
                substitution.outputs.length===fact.members.length&&substitution.outputs.every((at,index)=>{
                    inspect();const value=target.docs.get(at.resource)!.dataNode(at.pointer)!.value,member=fact.members[index];
                    return value?.name===member.name&&value.in===member.location&&(value.required===true)===member.required;
                });
        });
    };
    const replacedConditional=(reference:GraphReference,captured:GraphScope|undefined,targets:readonly SourceLocation[]):boolean=>{
        if(conversion?.family!=='2.0'||reference.kind!=='schema'||reference.keyword!=='$ref'||reference.connection||!captured||!targets.length||
            source.referenceAs(reference.resource,reference.pointer,'$ref','schema')!==reference)return false;
        const owner=source.referenceOwner(reference);
        return (conversion.conditionalComplements??[]).some(({proof,output,complement})=>{
            inspect();const {application,plan,predicateScopes}=proof;
            if(proof.context!==source||!owner||application.kind!=='schema'||
                source.scopeAs(application.resource,application.pointer,'schema')!==application||!source.isEntryUse(application)||
                owner.resource!==application.resource||owner.pointer!==application.pointer+'/if'||
                predicateScopes.length<2||predicateScopes.length>129||predicateScopes[0]!==owner||predicateScopes[1]!==captured||
                plan.predicateScopes!==predicateScopes||plan.selected!=='else'||!plan.complement||!plan.exactComplement||
                plan.assertCondition||plan.projected||plan.erase||
                !predicateScopes.every(scope=>source.scopeAs(scope.resource,scope.pointer,'schema')===scope)||
                proof.complement.kind!=='mapping'||proof.complement.application)return false;
            // The original application and complement must be actual active
            // Schema occurrences in this output. A complete original target
            // remains required above; no missing target is certified here.
            const root=target.scopeAs(output.resource,output.pointer,'schema'),replacement=target.scopeAs(complement.resource,complement.pointer,'schema');
            if(root?.family!=='2.0'||replacement?.family!=='2.0'||!target.isEntryUse(root)||!target.isEntryUse(replacement)||
                complement.resource!==output.resource||!complement.pointer.startsWith(output.pointer+'/allOf/')||
                !/^\/allOf\/(?:0|[1-9][0-9]*)$/.test(complement.pointer.slice(output.pointer.length))||
                !mapped(application,application).some(at=>at.resource===output.resource&&at.pointer===output.pointer))return false;
            const doc=target.docs.get(complement.resource)!,node=doc.dataNode(complement.pointer);
            return node?.children.size===proof.complement.fields.size&&[...proof.complement.fields].every(([name,member])=>{
                inspect();return member.kind==='value'&&doc.dataNode(complement.pointer+'/'+escape(name))!==undefined&&
                    doc.dataJson(complement.pointer+'/'+escape(name))===migrationValueJson(member.value);
            });
        });
    };
    const unreachableTuple=(reference:GraphReference,targets:readonly SourceLocation[]):boolean=>{
        if(conversion?.family!=='2.0'||reference.kind!=='schema'||reference.keyword!=='$ref'||reference.connection||!targets.length||
            source.referenceAs(reference.resource,reference.pointer,'$ref','schema')!==reference)return false;
        const owner=source.referenceOwner(reference);
        return (conversion.unreachableTuples??[]).some(({fact,output})=>{
            inspect();const scope=fact.scope;
            if(fact.context!==source||fact.target!=='2.0'||fact.provedMaximum!==0||!fact.uniform||fact.uniform.selected||
                source.scopeAs(scope.resource,scope.pointer,'schema')!==scope||!source.isEntryUse(scope)||
                !owner||owner.resource!==scope.resource||source.scopeAs(owner.resource,owner.pointer,'schema')!==owner||
                !(fact.prefixes.some((child,index)=>child===owner&&owner.pointer===scope.pointer+'/'+fact.keyword+'/'+index)||
                    fact.tail.scope===owner&&['items','additionalItems','unevaluatedItems'].some(field=>owner.pointer===scope.pointer+'/'+field))||
                !mapped(scope,scope).some(at=>at.resource===output.resource&&at.pointer===output.pointer))return false;
            const delivered=target.scopeAs(output.resource,output.pointer,'schema'),doc=target.docs.get(output.resource);
            // The existing tuple bound proves that no item application runs.
            // Require the same bound on the actual delivered neutral program.
            return delivered?.family==='2.0'&&target.isEntryUse(delivered)&&doc?.dataNode(output.pointer+'/maxItems')!==undefined&&
                compare(decimal(doc.dataJson(output.pointer+'/maxItems')),decimal('0'))===0;
        });
    };
    for(const reference of source.entryReferences()){
        inspect();
        if((!reference.connection&&reference.keyword!=='$dynamicRef'&&!(includeStatic&&reference.keyword==='$ref'))||reference.resolution!=='resolved')continue;
        const field={resource:reference.resource,pointer:reference.pointer+'/'+escape(reference.keyword)};
        const targetKind=conversion?.kind(reference)??reference.kind;
        const connectionAt=(field:SourceLocation)=>connections.get(identity(field,targetKind,reference.connection));
        const captured=source.scopeAs(reference.targetResource!,reference.targetPointer!,reference.kind);
        const canonical=(at:SourceLocation)=>reference.connection==='security'?securityConnectionTarget(target,at,inspect):at;
        const original=reference.connection==='security'&&captured?securityConnectionTarget(source,captured,inspect):captured;
        const expected=original&&source.scopeAs(original.resource,original.pointer,reference.kind);
        const originalFields=mapped(field,source.referenceOwner(reference)),fields=originalFields.filter(field=>connectionAt(field)!==undefined),targets=mapped({resource:reference.targetResource!,pointer:reference.targetPointer!},captured)
            .map(canonical)
            .filter(location=>{
                if(!includeStatic)return true;
                const scope=target.scopeAs(location.resource,location.pointer,targetKind);
                // Ownership preparation preserves the exact interpretation. A
                // completed family compiler instead proves the same captured
                // target's explicit final occurrence in its declared family.
                return scope!==undefined&&target.isEntryUse(scope)&&(conversion!==undefined?scope.family===conversion.family:
                    scope.family===expected?.family&&sameSchemaDialect(scope.dialect,expected?.dialect));
            });
        // The accepted omission retires only this original native application.
        // An independently delivered field still proves its actual endpoint.
        if(!fields.length&&ignoredScopes.has(source.referenceOwner(reference)!))continue;
        const owner=source.referenceOwner(reference);
        if(!fields.length&&conversion?.family==='2.0'&&reference.keyword==='$ref'&&!reference.connection&&
            reference.kind==='header'&&owner?.kind==='header'&&inactiveMigrationHeader(source,owner))continue;
        if(reference.keyword==='$ref'&&!reference.connection&&inactiveContent.has(source.referenceOwner(reference)!)&&
            !originalFields.some(at=>target.docs.get(at.resource)?.dataNode(at.pointer)))continue;
        if(!originalFields.some(at=>target.docs.get(at.resource)?.dataNode(at.pointer))&&substituted(reference,captured))continue;
        if(!originalFields.some(at=>target.docs.get(at.resource)?.dataNode(at.pointer))&&replacedConditional(reference,captured,targets))continue;
        if(!originalFields.some(at=>target.docs.get(at.resource)?.dataNode(at.pointer))&&unreachableTuple(reference,targets))continue;
        const intended=reference.kind==='schema'&&reference.keyword==='$ref'&&!reference.connection?
            conversion?.schemaReferenceBindings?.(reference)??[]:[];
        if(!fields.length||fields.some(field=>{
            const connection=connectionAt(field);
            if(!connection||connection.resolution!=='resolved')return true;
            const actual=canonical({resource:connection.targetResource!,pointer:connection.targetPointer!});
            const qualified=intended.filter(binding=>binding.field.resource===field.resource&&binding.field.pointer===field.pointer);
            // A qualified field has one actual selected application target;
            // a different field's partial program is not an alternative.
            if(qualified.length){
                const scope=target.scopeAs(actual.resource,actual.pointer,'schema');
                return !scope||!target.isEntryUse(scope)||scope.family!==conversion!.family||
                    qualified.some(binding=>binding.target.resource!==actual.resource||binding.target.pointer!==actual.pointer);
            }
            return !targets.some(target=>target.resource===actual.resource&&target.pointer===actual.pointer);
        }))issue({...field,original:field},'migration.invariant.connection','The migrated entry does not retain this reference or implicit name\'s captured target','implementation');
        if(!reference.connection&&reference.keyword==='$dynamicRef')for(const field of fields){
            const connection=connectionAt(field);
            // Static target preservation above is also the complete scope
            // proof when every captured dynamic candidate is that same target.
            if(connection?.keyword==='$ref'&&!modernFamily(connection.family)&&projectSchemaReference(reference).state==='fixed')continue;
            const expected=reference.dynamic?.candidates.flatMap(candidate=>mappedSchemas(candidate));
            const actual=connection?.dynamic?.candidates;
            const identities=(values:readonly SourceLocation[]|undefined)=>values===undefined?undefined:[...new Set(values.map(value=>JSON.stringify([value.resource,value.pointer])))].sort();
            if(reference.dynamic?.candidates.some(candidate=>!mappedSchemas(candidate).length)||Boolean(reference.dynamic)!==Boolean(connection?.dynamic)||JSON.stringify(identities(expected))!==JSON.stringify(identities(actual)))
                issue({...field,original:{resource:reference.resource,pointer:reference.pointer+'/'+escape(reference.keyword)}},'migration.invariant.dynamic','The migrated entry changes a captured dynamic reference scope or candidate owner','implementation');
        }

    }
}
