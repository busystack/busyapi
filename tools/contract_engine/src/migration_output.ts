import {createHash} from 'node:crypto';
import {children,referenceKinds} from './contexts';
import {escape,segments,RawJsonValue,SourceError,type SourceDocument} from './document';
import {defaultSchemaDialect,modernFamily} from './specification';
import {implicitNameReference,schemaResourceContextIdentity,sameSchemaDialect,type GraphScope,type GraphReference,type ReferenceGraph,type OperationOccurrence} from './reference_graph';
import {migrationPrimitiveSchema,finishMigrationSchemaVocabulary,type MigrationPrimitiveSchema,type MigrationIssue} from './migration_schema';
import type {MigrationSwaggerUpgradePlan,MigrationSwaggerFlat} from './migration_swagger';
import type {SwaggerDispatch,SwaggerDispatchState} from './migration_discriminator';
import {BinaryUses,compileMigrationBinaryOutput,compileMigrationBinaryProgramKeys,binaryUseRepresentation,binaryApplicationPath as binaryPath,type MigrationBinaryOutput,type BinaryUse,type BinaryStep} from './migration_binary';
import {migrationReferenceAddress} from './migration_relocation';
import {runtimeMediaKind} from './runtime_media';
import {migrationDirectionRequirements} from './migration_direction';
import {migrationContextDifferences,type MigrationConnectionSubstitution,type MigrationInactiveContent,type MigrationConditionalComplementLocation,type MigrationUnreachableTuple} from './migration_documents';
import {migrationObjectMetadataScopes} from './migration_invariants';
import {compileMigrationRestrictedNativeOutput,type MigrationRestrictedNativeInput,type MigrationRestrictedNativeOutput} from './migration_downgrade';
import type {MigrationMediaExampleOwner} from './migration_object_metadata';
import type {MigrationInlineExampleTarget,MigrationInlineExampleProof} from './migration_examples';
import {planNewerObjects} from './migration_newer_objects';
import {prepareNamedMultipart} from './migration_named_multipart';
import {compileMigrationNewerOutput,migrationSequenceSchemaOutput,type MigrationNewerOutputEffect} from './migration_newer_output';
import {migrationMediaOccurrences,compileMigrationMediaEnvelope,type MigrationMediaEnvelopeOutput,type MigrationMediaOccurrence} from './migration_media_objects';
import {MigrationArrayBounds,migrationConstantContainsOutput,migrationArrayAlternativesOutput} from './migration_schema_arrays';
import {migrationSchemaTuple,migrationComposedUnevaluatedTupleOutput,type MigrationTuple} from './migration_schema_tuples';
import {compileMigrationTupleOutput} from './migration_tuple_output';
import {migrationSchemaReferences,type MigrationSchemaReference} from './migration_schema_references';
import {migrationBooleanSchemas} from './migration_boolean_schema';
import {compileMigrationReferenceOutput} from './migration_reference_output';
import {compileMigrationConditionsOutput,type MigrationConditionalComplement} from './migration_conditions_output';
import {compileMigrationDependenciesOutput,compileMigrationGuardOutput} from './migration_dependencies_output';
import {MigrationPropertyPresence} from './migration_property_presence';
import {MigrationPropertyDomains} from './migration_schema_name_domains';
import {MigrationEvaluatedProperties} from './migration_schema_evaluated_properties';
import {MigrationEvaluatedItems} from './migration_schema_evaluated_items';
import {compileMigrationInactiveAnnotationsOutput} from './migration_inactive_annotations';
import {compileMigrationContentOutput} from './migration_schema_content';
import {compileMigrationConstantApplicatorsOutput} from './migration_schema_conditions';
import {compileMigrationUnevaluatedOutput} from './migration_schema_unevaluated';
import {compileMigrationFiniteDomainOutput} from './migration_finite_domain';
import {migrationPropertyNamesOutput} from './migration_schema_property_names';
import {MigrationPatternProperties} from './migration_schema_patterns';
import {migrationSchemaContainsOutput} from './migration_schema_contains';
import {migrationSchemaStringComplementOutput} from './migration_schema_string_complements';
import {migrationRequiredPresence} from './migration_required_presence';
import {compileMigrationExampleOutput} from './migration_example_versions';
import type {CapturedExampleResources} from './external_examples';
import {documentUriOccurrences} from './document_uris';
import type {MigrationDefaultMapping,MigrationDiscriminatorViews} from './migration_discriminator_defaults';
import {missingMigrationMarkdown,type CapturedMarkdown} from './migration_markdown';
import {migrationPayloads} from './migration_payloads';
import {migrationOperationUses,migrationOperationServerField} from './migration_operation_contexts';
import {ParameterSemantics} from './parameter_semantics';
import {migrationOperationBodyOutput,type MigrationOperationBodyOutput} from './migration_operation';
import {ignoresRequestBody} from './operation_semantics';
import {authoredSchemaDialect,capturedSchemaResources,type CapturedSchemaResource} from './migration_schema_resource_contexts';
import {documentUriBase,resolveUri} from './reference_graph';
import {serverTemplate} from './derived_bundle';
import {migrationServerVariableDefaults,migrationServerDomains} from './migration_servers';
import {compileMigrationServerRoutes,type MigrationServerRouteApplication} from './migration_server_routes';
import {compileMigrationTerms} from './migration_terms';
import {compileMigrationEncodings,type MigrationEncodingOutput} from './migration_encoding';
import {planMigrationParameterOutput,compileMigrationParameterMembers,compileMigrationFlatParameterMember,type MigrationParameterOutput,type MigrationParameterMembersOutput,type MigrationParameterMember} from './migration_parameter_serialization';
import {compileMigrationSecurityBindings} from './migration_security';
import {compileMigrationSecurityOutput,type MigrationSecurityDefinition} from './migration_security_flows';
import type {MigrationFieldPlan} from './migration_emission';
import {capturedMigrationOccurrence,layoutMigrationOccurrences,migrationAddressOccurrence,migrationReferenceOccurrence,migrationValueOccurrence,
    type MigrationOutputName,type MigrationOutputOccurrence,type MigrationOutputRoot,type MigrationOutputSource,type MigrationOccurrenceLayout,type MigrationOccurrenceSourceView,type MigrationSchemaProjection,migrationOccurrenceSources,migrationOccurrenceSourceTail} from './migration_occurrences';

const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,24);
const scopeIdentity=(scope:GraphScope)=>JSON.stringify([scope.resource,scope.pointer,scope.kind,schemaResourceContextIdentity(scope),scope.baseOrigin,scope.schemaParent,scope.sourceKind]);
const key=(context:ReferenceGraph,scope:GraphScope)=>JSON.stringify([context.root,scopeIdentity(scope)]);
const useIdentity=(scope:GraphScope)=>JSON.stringify([scope.resource,scope.pointer,scope.kind]);
type Captured=Extract<MigrationOutputOccurrence,{kind:'captured'}>;
type Subject='request'|'response';
type SchemaUse=MigrationMediaOccurrence|GraphScope;
const schemaUseSource=(use:SchemaUse)=>'use'in use?use.use:use;
type MutableCaptured=Captured&{fields:Map<string,MigrationOutputOccurrence>;names:Map<string,MigrationOutputName>;omitted:Set<string>;origins:MigrationOutputSource[]};
const source=(context:ReferenceGraph,scope:GraphScope,pointer=scope.pointer):MigrationOutputSource=>({document:context.docs.get(scope.resource)!,pointer,context,scope});
const mapping=(fields:Iterable<readonly [string,MigrationOutputOccurrence]>,origin?:MigrationOutputSource):MigrationOutputOccurrence=>({kind:'mapping',fields:new Map(fields),...(origin?{origin}:{})});
const array=(members:readonly MigrationOutputOccurrence[],origin?:MigrationOutputSource):MigrationOutputOccurrence=>({kind:'array',members,...(origin?{origin}:{})});
const value=(value:unknown,origin?:MigrationOutputSource):MigrationOutputOccurrence=>({...migrationValueOccurrence(value),...(origin?{origin}:{})});

/** Compile captured native objects and instance-scoped Schema states from
 * their original interpretation. All references name output occurrences.
 * Names/array indices are assigned only by final native membership, and the
 * renderer derives source associations from those same occurrences. */
export async function compileMigrationOutput(contexts:readonly ReferenceGraph[],sourceRoots:readonly Readonly<{context:ReferenceGraph;scope:GraphScope}>[],plan:MigrationSwaggerUpgradePlan,dispatch:SwaggerDispatch,target:string,declaredVersion:string,
    issue:MigrationIssue,destination:string|undefined,captured:Readonly<{external:Parameters<typeof compileMigrationExampleOutput>[3];examples:CapturedExampleResources;securityNames?:ReadonlySet<string>;markdown?:readonly CapturedMarkdown[];defaultMappings?:readonly MigrationDefaultMapping[];
        directionDefaults?:(context:ReferenceGraph,views:MigrationDiscriminatorViews)=>Promise<readonly MigrationDefaultMapping[]>}>):Promise<MigrationOccurrenceLayout&Readonly<{paths:ReadonlyMap<string,string>;identifiers:ReadonlyMap<string,string>;roots:readonly MigrationOutputRoot[];createdResources:ReadonlyMap<string,string>;ignoredBodies:readonly MigrationOperationBodyOutput[];inactiveEncodings:readonly NonNullable<MigrationEncodingOutput['inactiveResponse']>[];connectionSubstitutions:readonly MigrationConnectionSubstitution[];inactiveContent:readonly MigrationInactiveContent[];conditionalComplements:readonly MigrationConditionalComplementLocation[];unreachableTuples:readonly MigrationUnreachableTuple[];parameterGroups:readonly Readonly<{context:ReferenceGraph;scope:GraphScope;outputs:readonly {resource:string;pointer:string}[]}>[];inlineExamples:readonly MigrationInlineExampleTarget[];literalProofs:readonly MigrationInlineExampleProof[];referenceKind:(context:ReferenceGraph,reference:GraphReference)=>string}>> {
    const primary=contexts[0];
    const nativeRoots=sourceRoots.map(root=>({...root,servers:plan.roots.find(fact=>fact.context===root.context&&fact.root===root.scope)?.servers}));
    if(!contexts.length)
        throw new SourceError('migration.output.family','Native output compilation requires a captured entry');
    const nodes=new Map<string,MutableCaptured>(),schemas=new Map<string,MigrationOutputOccurrence>(),roots:MigrationOutputRoot[]=[];
    const nativeCreated=new Map<MigrationOutputOccurrence,{context:ReferenceGraph;scope:GraphScope;subject?:Subject;use?:MigrationMediaOccurrence;path?:readonly BinaryStep[]}>();
    const registryMembers:MigrationOutputOccurrence[]=[],history=new Map<SourceDocument,Map<string,MigrationOutputOccurrence>>();
    const deliveredDocuments=new Set<string>();
    const reserved=new Set([...primary.docs.keys()]),generated=new Map<string,string>();
    const resources=new Map(primary.docs),registrySource=primary.docs.get(primary.root)!;
    const resourceViews=new Map(contexts.map(context=>[context,capturedSchemaResources(context,true)]));
    type Frame={context:ReferenceGraph;resource:CapturedSchemaResource;document:SourceDocument;node:MigrationOutputOccurrence;pointer:string;scope:GraphScope;members:Map<string,MigrationOutputOccurrence>;full:boolean;outputResource?:string};
    const frames=new Map<string,Frame>();
    const inheritedOperations=new Map<string,{parameters:GraphScope[];servers?:GraphScope}>();
    const selectedScopes=new Map<ReferenceGraph,Set<GraphScope>>();let selectionWork=0;
    for(const context of contexts){
        const selected=new Set<GraphScope>(),pending=[...context.entryScopes()],edges=new Map<GraphScope,GraphReference[]>();
        let parameters:ParameterSemantics|undefined;
        if(target!=='2.0')for(const use of migrationOperationUses(context))if(!context.operationContexts(use.source.resource,use.source.pointer).length){
            const inherited=(parameters??=new ParameterSemantics(context)).operation(use.source.resource,use.source.pointer,use.pathItem).visible
                .filter(parameter=>parameter.inherited&&!['body','formData'].includes(parameter.location??''))
                .map(parameter=>context.scopeAs(parameter.source.resource,parameter.source.pointer,'parameter')!);
            const field=use.source.family!=='2.0'&&!context.docs.get(use.source.resource)!.dataNode(use.source.pointer+'/servers')?migrationOperationServerField(context,use):undefined,
                servers=field&&context.scopeAs(field.resource,field.pointer,'server-array');
            if(inherited.length||servers)inheritedOperations.set(key(context,use.source),{parameters:inherited,servers});
        }
        for(const group of resourceViews.get(context)!.values())pending.push(...group.anchors.values(),...group.dynamicAnchors.values());
        for(const reference of context.references){const owner=context.referenceOwner(reference);if(owner){const values=edges.get(owner)??[];values.push(reference);edges.set(owner,values);}}
        for(let index=0;index<pending.length;index++){
            if(++selectionWork>2000000)throw new SourceError('limit.migration.uses','Exported anchor closure exceeds 2000000 original typed states');
            const scope=pending[index];if(selected.has(scope))continue;selected.add(scope);
            const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
            if(!context.referenceObject(value,scope))for(const [name,,kind]of children(value,scope.kind,scope.family)){
                const child=context.scopeAs(scope.resource,scope.pointer+'/'+escape(name),kind);if(child)pending.push(child);
            }
            for(const reference of edges.get(scope)??[])for(const at of [...(reference.resolution==='resolved'?[{resource:reference.targetResource!,pointer:reference.targetPointer!}]:[]),...reference.dynamic?.candidates??[],...reference.candidateTargets??[]]){
                const reached=context.scopeAs(at.resource,at.pointer,reference.kind);if(reached)pending.push(reached);
            }
        }
        selectedScopes.set(context,selected);
    }
    const programScope=(context:ReferenceGraph,scope:GraphScope):GraphScope=>{
        if(!modernFamily(scope.family)||!modernFamily(target))return scope;
        const defaultTransition=authoredSchemaDialect(context,scope)===undefined&&sameSchemaDialect(scope.dialect,defaultSchemaDialect(scope.family as '3.1'|'3.2'));
        return {...scope,family:target,dialect:defaultTransition?defaultSchemaDialect(target as '3.1'|'3.2'):scope.dialect};
    };
    const programIdentity=(context:ReferenceGraph,scope:GraphScope)=>scopeIdentity(programScope(context,scope));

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
    const appendConjunctions=(node:MutableCaptured,members:readonly MigrationOutputOccurrence[])=>{
        const existing=node.omitted.has('allOf')?undefined:node.fields.get('allOf');
        const authored=node.omitted.has('allOf')?[]:existing?.kind==='array'?existing.members:
            existing?.kind==='captured'?existing.members??[...existing.document.dataNode(existing.pointer)!.children.keys()].map(index=>capturedField(node.context!,node.scope!,existing.pointer+'/'+index)):
            existing?.kind==='value'&&Array.isArray(existing.value)?existing.value.map(member=>value(member)):
            [...node.document.dataNode(node.pointer+'/allOf')?.children.keys()??[]].map(index=>capturedField(node.context!,node.scope!,node.pointer+'/allOf/'+index));
        node.omitted.delete('allOf');node.fields.set('allOf',array([...authored,...members]));
    };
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
        if('arrayItemsRequired'in facts&&facts.arrayItemsRequired&&selected('type')&&!node.document.dataNode(node.pointer+'/items')&&
            ![...node.fields.keys(),...node.names.keys()].some(name=>!node.omitted.has(name)&&(node.names.get(name)??name)==='items'))node.fields.set('items',mapping([]));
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
    const terms=new Map([...plan.terms,...contexts.flatMap(context=>compileMigrationTerms(context,
        [...new Set([...selectedScopes.get(context)!].map(scope=>scope.family))].filter(family=>family!=='3.0'||target!=='3.0'),issue))].map(term=>[key(term.context,term.scope),term]));
    const uriValue=(context:ReferenceGraph,uri:ReturnType<typeof documentUriOccurrences> extends Iterable<infer T>?T:never)=>{
        const raw=context.docs.get(uri.scope.resource)!.dataNode(uri.scope.pointer)!.value;
        return uri.scope.kind==='server'?serverTemplate(uri.value,context.retrievals.get(uri.scope.resource)!,raw.variables,
            {resource:uri.scope.resource,pointer:uri.pointer,range:context.docs.get(uri.scope.resource)!.dataNode(uri.pointer)!.range}):resolveUri(uri.value,documentUriBase(context,uri.scope)).href;
    };
    const uriEffects=(node:MutableCaptured,context:ReferenceGraph,scope:GraphScope)=>{
        const term=terms.get(key(context,scope));if(term)node.fields.set('termsOfService',value(term.uri,source(context,scope,term.source.pointer)));
        for(const uri of uris.get(key(context,scope))??[]){
            node.fields.set(uri.field,value(uriValue(context,uri),source(context,scope,uri.pointer)));
        }
    };
    const serverDefaults=new Map(contexts.flatMap(context=>migrationServerVariableDefaults(context,'3.0',target)).map(fact=>[key(fact.graph,fact.scope),fact]));
    const requirements=migrationDirectionRequirements(contexts,[...new Set(contexts.flatMap(context=>[...context.entryScopes()].map(scope=>scope.family)))],target,issue);
    const inventory=new Map(contexts.map(context=>[context,[...migrationMediaOccurrences(context)]]));
    const encodingOutputs=[...new Set(contexts.flatMap(context=>[...context.entryScopes()].map(scope=>scope.family)))].flatMap(from=>compileMigrationEncodings(inventory,from,target,issue));
    const nativeEffects=new Map<string,MigrationNewerOutputEffect[]>();
    for(const output of encodingOutputs){
        const effect={context:output.context,scope:output.scope,occurrence:output.occurrence,omitted:new Set(output.omitted),
            fields:new Map([...output.fields].map(([name,item])=>[name,value(item,output.context.docs.get(output.scope.resource)!.dataNode(output.scope.pointer+'/'+escape(name))?source(output.context,output.scope,output.scope.pointer+'/'+escape(name)):undefined)]))};
        const id=key(effect.context,effect.scope),effects=nativeEffects.get(id)??[];effects.push(effect);nativeEffects.set(id,effects);
    }
    const applyNativeEffects=(node:MutableCaptured)=>{for(const effect of nativeEffects.get(key(node.context!,node.scope!))??[]){
        if(effect.occurrence&&nativeCreated.get(node)?.use?.use!==effect.occurrence.use)continue;
        for(const name of effect.omitted){node.omitted.add(name);node.fields.delete(name);}
        for(const [name,member]of effect.fields){node.omitted.delete(name);node.fields.set(name,member);}
    }};
    const mediaByUse=new Map([...inventory.values()].flatMap(occurrences=>occurrences.map(occurrence=>[occurrence.use,occurrence] as const)));
    const mediaByOwner=new Map<string,MigrationMediaOccurrence[]>();
    for(const [context,occurrences]of inventory)for(const occurrence of occurrences){const id=key(context,occurrence.context),values=mediaByOwner.get(id)??[];values.push(occurrence);mediaByOwner.set(id,values);}
    const exampleOutputs=await compileMigrationExampleOutput(contexts,target,issue,captured.external,captured.examples);
    const examplesByScope=new Map(exampleOutputs.map(output=>[key(output.context,output.scope),output]));
    const parameterPlan=await planMigrationParameterOutput(contexts,target,issue,captured.examples);
    const parameterFacts=new Map(parameterPlan.definitions.map(fact=>[key(fact.context,fact.scope),fact]));
    await prepareNamedMultipart(contexts,target==='2.0'?'3.1':target,captured.examples,inventory);
    const newerFacts=planNewerObjects(contexts,[...new Set(contexts.flatMap(context=>[...context.entryScopes()].map(scope=>scope.family)))],target,inventory,issue);
    const mediaRecipes=new Map<GraphScope,string[]>();
    const mediaRecipe=(use:GraphScope,recipe:unknown)=>{const values=mediaRecipes.get(use)??[];values.push(JSON.stringify(recipe));mediaRecipes.set(use,values);};
    for(const fact of newerFacts.media)if(fact.occurrence)mediaRecipe(fact.occurrence.use,[scopeIdentity(fact.scope),fact.item?.mode,fact.named?.certificate!==undefined,fact.encoding.map(rule=>rule.source.pointer.slice(fact.scope.pointer.length))]);
    for(const effect of encodingOutputs)mediaRecipe(effect.occurrence.use,[scopeIdentity(effect.scope),[...effect.fields],effect.omitted]);
    const mediaPrograms=new Map([...mediaRecipes].map(([use,recipes])=>[use,JSON.stringify(recipes.sort())]));

    const varying=new Set<string>(),incoming=new Map<string,Set<string>>();let variationWork=0;
    const connect=(parent:GraphScope,child:GraphScope)=>{
        if(++variationWork>2000000)throw new SourceError('limit.migration.uses','Original representation qualification exceeds 2000000 typed edges');
        const id=useIdentity(child),parents=incoming.get(id)??new Set<string>();parents.add(useIdentity(parent));incoming.set(id,parents);
    };
    for(const scopes of migrationContextDifferences(contexts.map(graph=>({graph}))).values())for(const scope of scopes.values())
        if(scope.kind==='schema'&&(!modernFamily(scope.family)||!modernFamily(target)))varying.add(useIdentity(scope));
    const fallbackPrograms=new Map<string,string>();
    for(const fact of newerFacts.xml)fallbackPrograms.set(JSON.stringify(['xml-effect',key(fact.context,fact.schema)]),
        JSON.stringify([fact.retireOnly,fact.attribute,fact.wrapped,fact.arrayType]));
    for(const context of contexts)for(const scope of selectedScopes.get(context)!)if(scope.kind==='schema'&&context.scopeAs(scope.resource,scope.pointer+'/xml','xml')){
        const id=JSON.stringify([useIdentity(scope),'xml']),program=fallbackPrograms.get(JSON.stringify(['xml-effect',key(context,scope)]))??'unchanged',previous=fallbackPrograms.get(id);
        if(previous!==undefined&&previous!==program)varying.add(useIdentity(scope));else fallbackPrograms.set(id,program);
    }
    for(const fact of newerFacts.discriminators){
        const parent=fact.context.scopeAs(fact.scope.resource,fact.scope.pointer.slice(0,-'/discriminator'.length),'schema');if(!parent)continue;
        const id=useIdentity(parent),program=JSON.stringify([fact.names,fact.explicitNames,fact.target&&scopeIdentity(fact.target)]),prior=fallbackPrograms.get(id);
        if(prior!==undefined&&prior!==program)varying.add(id);else fallbackPrograms.set(id,program);
    }
    for(const fallback of captured?.defaultMappings??[]){
        const parent=fallback.graph.scopeAs(fallback.owner.resource,fallback.owner.pointer.slice(0,-'/discriminator'.length),'schema');if(!parent)continue;
        const id=useIdentity(parent),program=programIdentity(fallback.graph,fallback.target),previous=fallbackPrograms.get(id);
        if(previous!==undefined&&previous!==program)varying.add(id);else fallbackPrograms.set(id,program);
    }
    const independentSchemas=new WeakSet<GraphScope>(),nativeReferences=new Map<string,GraphReference[]>(),schemaChildren=new Map<string,GraphScope[]>();
    for(const context of contexts){
        for(const scope of selectedScopes.get(context)!)if(scope.kind==='schema')for(const parent of context.schemaParentsOf(scope)){
            connect(parent,scope);
            if(!selectedScopes.get(context)!.has(parent)||context.referenceObject(context.docs.get(parent.resource)!.dataNode(parent.pointer)?.value,parent))continue;
            const id=key(context,parent),children=schemaChildren.get(id)??[];children.push(scope);schemaChildren.set(id,children);
        }
        for(const reference of context.references){
            const owner=context.referenceOwner(reference);if(!owner||!selectedScopes.get(context)!.has(owner))continue;
            if(owner){const id=key(context,owner),references=nativeReferences.get(id)??[];references.push(reference);nativeReferences.set(id,references);}
            if(reference.connection==='discriminator'){
                const pointer=owner.kind==='schema'?owner.pointer:owner.kind==='discriminator-map'?owner.pointer.slice(0,-'/discriminator/mapping'.length):owner.kind==='discriminator'?owner.pointer.slice(0,-'/discriminator'.length):undefined;
                const parent=pointer===undefined?undefined:context.scopeAs(owner.resource,pointer,'schema');
                if(parent){
                    const id=JSON.stringify([useIdentity(parent),reference.keyword]),program=JSON.stringify([reference.resolution,reference.targetResource,reference.targetPointer]),prior=fallbackPrograms.get(id);
                    if(prior!==undefined&&prior!==program)varying.add(useIdentity(parent));else fallbackPrograms.set(id,program);
                }
            }
            if(reference.kind!=='schema')continue;
            if(!reference.connection){
                const id=JSON.stringify([useIdentity(owner),reference.keyword,'schema-reference']),program=JSON.stringify([
                    reference.resolution,reference.targetUri,reference.targetResource,reference.targetPointer,reference.dynamic?.anchor,
                ]),previous=fallbackPrograms.get(id);
                if(previous!==undefined&&previous!==program)varying.add(useIdentity(owner));else fallbackPrograms.set(id,program);
            }
            for(const target of [...(reference.resolution==='resolved'?[{resource:reference.targetResource!,pointer:reference.targetPointer!}]:[]),...reference.dynamic?.candidates??[],...reference.candidateTargets??[]]){
                const reached=context.scopeAs(target.resource,target.pointer,'schema');if(reached){independentSchemas.add(reached);if(!reference.connection)connect(owner,reached);}
            }
        }
    }
    // Anchor-bearing resource membership is indivisible. If one original
    // member needs an entry-specific program, its siblings must stay in that
    // same contextual resource rather than forwarding into another entry's
    // anchor table. A star shares the qualification in linear work.
    for(const groups of resourceViews.values())for(const group of groups.values()){
        if(!group.anchors.size&&!group.dynamicAnchors.size&&!group.boundary)continue;
        const first=group.members[0];if(!first)continue;
        for(const member of group.members.slice(1)){connect(first,member);connect(member,first);}
    }
    const changed=[...varying];for(let index=0;index<changed.length;index++)for(const parent of incoming.get(changed[index])??[]){
        if(++variationWork>2000000)throw new SourceError('limit.migration.uses','Original representation qualification exceeds 2000000 typed edges');
        if(!varying.has(parent)){varying.add(parent);changed.push(parent);}
    }
    const referenceRequirements=migrationSchemaReferences(contexts,selectedScopes),referencesByScope=new Map<string,MigrationSchemaReference[]>();
    for(const fact of referenceRequirements.references){const id=key(fact.context,fact.scope),facts=referencesByScope.get(id)??[];facts.push(fact);referencesByScope.set(id,facts);}
    const requiredAnchors=new Set(referenceRequirements.requiredAnchors.map(fact=>key(fact.context,fact.scope))),
        booleansByScope=new Map(migrationBooleanSchemas(contexts,target,selectedScopes).map(fact=>[key(fact.context,fact.scope),fact]));
    const independent=(context:ReferenceGraph,scope:GraphScope)=>independentSchemas.has(scope)||
        ['$id','$anchor','$dynamicAnchor'].some(name=>typeof context.docs.get(scope.resource)!.dataNode(scope.pointer+'/'+name)?.value==='string');
    const tupleBounds=new Map(contexts.map(context=>[context,new MigrationArrayBounds(context,2048,scope=>!independent(context,scope))]));
    const propertyPresence=new Map<ReferenceGraph,MigrationPropertyPresence>(),propertyDomains=new Map<ReferenceGraph,MigrationPropertyDomains>(),
        evaluatedProperties=new Map<ReferenceGraph,MigrationEvaluatedProperties>(),evaluatedItems=new Map<ReferenceGraph,MigrationEvaluatedItems>();
    const presence=(context:ReferenceGraph)=>{
        let proof=propertyPresence.get(context);if(!proof){proof=new MigrationPropertyPresence(context,scope=>!independent(context,scope));propertyPresence.set(context,proof);}return proof;
    };
    const domains=(context:ReferenceGraph)=>{
        let proof=propertyDomains.get(context);if(!proof){proof=new MigrationPropertyDomains(context);propertyDomains.set(context,proof);}return proof;
    };
    const propertyCoverage=(context:ReferenceGraph)=>{
        let proof=evaluatedProperties.get(context);if(!proof){proof=new MigrationEvaluatedProperties(context,domains(context));evaluatedProperties.set(context,proof);}return proof;
    };
    const itemCoverage=(context:ReferenceGraph)=>{
        let proof=evaluatedItems.get(context);if(!proof){proof=new MigrationEvaluatedItems(context,tupleBounds.get(context)!);evaluatedItems.set(context,proof);}return proof;
    };
    const patterns=new Map<ReferenceGraph,MigrationPatternProperties>();
    const pattern=(context:ReferenceGraph)=>{let proof=patterns.get(context);if(!proof){proof=new MigrationPatternProperties(context,issue,domains(context));patterns.set(context,proof);}return proof;};
    const requiredPresence=new Map<string,readonly string[]>(),splitAccess=new Set<string>();
    for(const context of contexts)for(const family of new Set([...selectedScopes.get(context)!].filter(scope=>scope.kind==='schema').map(scope=>scope.family))){
        const fact=migrationRequiredPresence(context,family,target,[context]);
        for(const assertion of fact.assertions)requiredPresence.set(key(context,assertion.scope),assertion.names);
        for(const scope of fact.splitAccessFlags)splitAccess.add(key(context,scope));
    }
    const requirementsByScope=new Map(requirements.map(requirement=>[key(requirement.context,requirement.scope),requirement]));
    const directed=new Set(requirements.filter(requirement=>requirement.affected).map(requirement=>key(requirement.context,requirement.scope)));
    const directedSubjects={request:new Set<string>(),response:new Set<string>()};
    for(const requirement of requirements)for(const subject of requirement.affectedSubjects)directedSubjects[subject].add(key(requirement.context,requirement.scope));
    const directionalHeaders={request:new Set<string>(),response:new Set<string>()},headerParents=new Map<string,Set<string>>();
    for(const context of contexts){
        for(const scope of selectedScopes.get(context)!)if(scope.kind==='header')for(const child of context.containedScopes(scope)){
            if(++selectionWork>2000000)throw new SourceError('limit.migration.uses','Directional Header closure exceeds 2000000 original typed states');
            if(child.kind==='schema')for(const subject of ['request','response'] as const)if(directedSubjects[subject].has(key(context,child)))directionalHeaders[subject].add(key(context,scope));
        }
        for(const reference of context.entryReferences())if(reference.kind==='header'&&reference.resolution==='resolved'){
            const owner=context.referenceOwner(reference),target=context.scopeAs(reference.targetResource!,reference.targetPointer!,'header');if(!owner||!target)continue;
            const id=key(context,target),parents=headerParents.get(id)??new Set<string>();parents.add(key(context,owner));headerParents.set(id,parents);
        }
    }
    const headerChanges=(['request','response'] as const).flatMap(subject=>[...directionalHeaders[subject]].map(id=>({id,subject})));for(let index=0;index<headerChanges.length;index++)for(const parent of headerParents.get(headerChanges[index].id)??[]){
        if(++selectionWork>2000000)throw new SourceError('limit.migration.uses','Directional Header closure exceeds 2000000 original typed states');
        const subject=headerChanges[index].subject;if(!directionalHeaders[subject].has(parent)){directionalHeaders[subject].add(parent);headerChanges.push({id:parent,subject});}
    }
    const sensitive=new Set<SwaggerDispatchState>(),incomingStates=new Map<SwaggerDispatchState,Set<SwaggerDispatchState>>();
    for(const state of dispatch.states){if(directed.has(key(state.context,state.scope)))sensitive.add(state);
        for(const child of [...state.children.map(child=>child.target),...(state.reference?[state.reference.target]:[]),...state.dispatcher?.choices.map(choice=>choice.target)??[]]){
            const parents=incomingStates.get(child)??new Set<SwaggerDispatchState>();parents.add(state);incomingStates.set(child,parents);}}
    const changedStates=[...sensitive];for(let index=0;index<changedStates.length;index++)for(const parent of incomingStates.get(changedStates[index])??[])if(!sensitive.has(parent)){sensitive.add(parent);changedStates.push(parent);}
    let specialized=0;
    const equivalentSchemas=new Map<string,Map<string,GraphScope>>();
    // Exact equal branches share the final program and its original fields.
    // Each captured state points directly at its complete equivalence class.
    const relateSchemas=(owner:ReferenceGraph,left:GraphScope,right:GraphScope)=>{
        for(const context of contexts){
            const before=context.scopeAs(left.resource,left.pointer,left.kind),after=context.scopeAs(right.resource,right.pointer,right.kind);
            if(!before||!after||!selectedScopes.get(context)!.has(before)||!selectedScopes.get(context)!.has(after)||
                context!==owner&&(varying.has(useIdentity(left))||varying.has(useIdentity(right))||
                    programIdentity(context,before)!==programIdentity(owner,left)||programIdentity(context,after)!==programIdentity(owner,right)))continue;
            const known=equivalentSchemas.get(key(context,before));
            if(known&&known===equivalentSchemas.get(key(context,after)))continue;
            for(const scope of context.containedScopes(before)){
                if(++selectionWork>2000000)throw new SourceError('limit.migration.uses','Original Schema equivalence exceeds 2000000 captured states');
                const other=context.scopeAs(after.resource,after.pointer+scope.pointer.slice(before.pointer.length),scope.kind);
                if(!other)throw new SourceError('migration.output.equivalence','An equal branch has no corresponding captured interpretation');
                const a=key(context,scope),b=key(context,other);
                let first=equivalentSchemas.get(a)??new Map([[a,scope]]),second=equivalentSchemas.get(b)??new Map([[b,other]]);
                if(first===second)continue;
                if(first.size<second.size)[first,second]=[second,first];
                for(const [id,member]of second){first.set(id,member);equivalentSchemas.set(id,first);}
                equivalentSchemas.set(a,first);equivalentSchemas.set(b,first);
            }
        }
    };
    const correspondingSources=(view:MigrationOccurrenceSourceView):readonly MigrationOccurrenceSourceView[]=>{
        const scope=view.scope;
        if(view.opaque||!view.context||!scope||view.pointer!==scope.pointer&&!view.pointer.startsWith(scope.pointer+'/'))return [view];
        const members=equivalentSchemas.get(key(view.context,scope));
        return members?[view,...[...members.values()].filter(other=>other!==scope).map(other=>({...view,scope:other,pointer:other.pointer+view.pointer.slice(scope.pointer.length)}))]:[view];
    };
    const schemaJobs:(()=>Promise<void>)[]=[],inactiveContent:MigrationInactiveContent[]=[],conditionalPrograms:{proof:MigrationConditionalComplement;occurrence:MigrationOutputOccurrence}[]=[],unreachableTuplePrograms:{fact:MigrationTuple;occurrence:MigrationOutputOccurrence}[]=[],schemaNamespaces:{occurrence:MigrationOutputOccurrence;namespace:string}[]=[];let schemaJob=0,schemaNamespace=0,namespaceWork=0;
    const completeSchemas=async()=>{
        while(schemaJob<schemaJobs.length)await schemaJobs[schemaJob++]();
        while(schemaNamespace<schemaNamespaces.length){
            const request=schemaNamespaces[schemaNamespace++],pending=[request.occurrence],seen=new Set<MigrationOutputOccurrence>();
            while(pending.length){
                if(++namespaceWork>2000000)throw new SourceError('limit.migration.output','Schema namespace delivery exceeds its bounded work');
                const node=pending.pop()!;if(seen.has(node))continue;seen.add(node);
                if(node!==request.occurrence&&node.namespaces){
                    const namespaces=node.namespaces as Set<string>;
                    if(!namespaces.has(request.namespace)){namespaces.add(request.namespace);schemaNamespaces.push({occurrence:node,namespace:request.namespace});}
                    continue;
                }
                if(node.kind==='reference'||node.kind==='address'){pending.push(node.target);continue;}
                if(node.kind==='captured')for(const name of node.names?.values()??[])if(typeof name!=='string')pending.push(name.target);
                pending.push(...(node.kind==='mapping'?[...node.fields.values()]:node.kind==='array'?node.members:
                    node.kind==='captured'?node.members??[...node.fields??[]].filter(([name])=>!node.omitted?.has(name)).map(([,member])=>member):[]));
            }
        }
    };
    const binaries=new Map<ReferenceGraph,{analysis:BinaryUses;uses:ReadonlyMap<GraphScope,readonly BinaryUse[]>}>();
    for(const context of contexts){
        if(![...selectedScopes.get(context)!].some(scope=>scope.kind==='schema'&&((scope.family==='2.0'||scope.family==='3.0')&&(modernFamily(target)||scope.family==='2.0'&&target==='3.0')||modernFamily(scope.family)&&(target==='3.0'||target==='2.0'))))continue;
        const rawMedia=[...plan.media.bodies,...plan.media.responses].filter(fact=>fact.context===context).some(fact=>fact.media.some(media=>runtimeMediaKind(media,true)==='opaque'))||
            inventory.get(context)!.some(media=>runtimeMediaKind(media.mediaType,true)==='opaque'||/^multipart\//i.test(media.mediaType));
        const annotated=[...context.entryScopes()].some(scope=>scope.kind==='schema'&&['file','binary','byte'].some(keyword=>{
            const raw=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;return keyword==='file'?raw?.type==='file':raw?.format===keyword;})||scope.kind==='schema'&&modernFamily(scope.family)&&['contentEncoding','contentMediaType','contentSchema'].some(name=>context.docs.get(scope.resource)!.dataNode(scope.pointer+'/'+name)));
        if(!rawMedia&&!annotated)continue;
        const analysis=new BinaryUses(context,[context],inventory);
        const uses=await analysis.prepare([...selectedScopes.get(context)!].filter(scope=>scope.kind==='schema'&&(scope.family==='2.0'||scope.family==='3.0'||modernFamily(scope.family)&&(target==='3.0'||target==='2.0'))));
        binaries.set(context,{analysis,uses});
    }
    const binaryScope=(context:ReferenceGraph,scope:GraphScope)=>JSON.stringify([programIdentity(context,scope),varying.has(useIdentity(scope))?context.root:null]);
    const boundOrdinary=new Set<string>();
    if(modernFamily(target))for(const [context,{uses}]of binaries)for(const [scope,captured]of uses)
        if(scope.family==='3.0'&&captured.length)boundOrdinary.add(binaryScope(context,scope));
    const binaryApplication=(context:ReferenceGraph,scope:GraphScope,path?:readonly BinaryStep[])=>binaryScope(context,scope)+'\0'+(path===undefined?'ordinary':JSON.stringify(binaryPath(path)));
    const childApplication=(parent:GraphScope,child:GraphScope,path:readonly BinaryStep[]):readonly BinaryStep[]|undefined=>{
        const [keyword,name]=segments(child.pointer.slice(parent.pointer.length));
        if(['$defs','definitions','contentSchema','propertyNames'].includes(keyword))return;
        if(keyword==='properties')return binaryPath([...path,{property:name}]);
        if(['items','prefixItems','contains','unevaluatedItems'].includes(keyword))return binaryPath([...path,'item']);
        if(['additionalProperties','patternProperties','unevaluatedProperties'].includes(keyword))return ['nested'];
        return path;
    };
    type BinarySelection={effects:ReadonlyMap<string,MigrationBinaryOutput>;keys:ReadonlyMap<string,string>};
    const neutralBinary=new Map<ReferenceGraph,BinarySelection>(),mediaBinary=new Map<GraphScope,BinarySelection>();
    const binarySelections:BinarySelection[]=[],directPrograms:Map<string,string>[]=[],dependencies=new Map<string,Set<string>>();let binaryWork=0;
    const binaryInspect=()=>{if(++binaryWork>2000000)throw new SourceError('limit.migration.binary','Native media program selection exceeds 2000000 original states');};
    const dependent=(id:string,child:string)=>{
        binaryInspect();const children=dependencies.get(id)??new Set<string>();children.add(child);dependencies.set(id,children);
    };
    const selection=(effects:Map<string,MigrationBinaryOutput>,deltas=new Map<string,string>())=>{
        const result:BinarySelection={effects,keys:new Map()};binarySelections.push(result);
        directPrograms.push(deltas);return result;
    };
    const selectedBinaryScope=(scope:GraphScope)=>scope.family==='3.0'&&modernFamily(target)||modernFamily(scope.family)&&(target==='3.0'||target==='2.0');
    for(const [context,{analysis,uses}]of binaries){
        // Swagger's operation/MIME facts have their own original selection.
        // OpenAPI 3.0 Media uses select a concrete raw/data program here.
        if(context.family==='2.0')continue;
        const base=new Map<string,MigrationBinaryOutput>();
        for(const [scope,capturedUses]of uses){
            if(!selectedBinaryScope(scope))continue;binaryInspect();
            const data=capturedUses.filter(use=>binaryUseRepresentation(use)==='data');
            const ordinary=modernFamily(scope.family)?data.length?data:capturedUses:boundOrdinary.has(binaryScope(context,scope))?[{kind:'data' as const,source:scope,schema:scope,path:[]}]:[];
            const output=compileMigrationBinaryOutput(analysis,context,scope,target,issue,ordinary,modernFamily(scope.family)&&data.length?['nested']:undefined);
            if(output)base.set(binaryApplication(context,scope),output);
        }
        neutralBinary.set(context,selection(base));
        const sources=new Map<GraphScope,{scope:GraphScope;path:readonly BinaryStep[]}[]>();
        for(const occurrence of inventory.get(context)!)sources.set(occurrence.use,[...(occurrence.schema?[{scope:occurrence.schema,path:[] as readonly BinaryStep[]}]:[]),...(occurrence.itemSchema?[{scope:occurrence.itemSchema,path:['item'] as readonly BinaryStep[]}]:[])]);
        if(target==='2.0')for(const [scope,rows]of uses)if(selectedBinaryScope(scope))for(const use of rows)if(['parameter','header'].includes(use.source.kind)){
            const roots=sources.get(use.source)??[];if(!roots.some(root=>root.scope===use.schema))roots.push({scope:use.schema,path:[]});sources.set(use.source,roots);
        }
        for(const [source,roots]of sources){
            const selected=new Map(base),deltas=new Map<string,string>(),pending:{scope:GraphScope;path:readonly BinaryStep[]|undefined}[]=[...roots],seen=new Set<string>();
            for(let index=0;index<pending.length;index++){
                binaryInspect();const {scope,path}=pending[index],id=binaryApplication(context,scope,path);if(seen.has(id))continue;seen.add(id);
                if(path===undefined)continue;
                const actual=(selectedBinaryScope(scope)?uses.get(scope)??[]:[]).filter(use=>use.source===source&&JSON.stringify(binaryPath(use.path))===JSON.stringify(path));
                const baseline=base.get(binaryApplication(context,scope));
                const output=actual.length?compileMigrationBinaryOutput(analysis,context,scope,target,issue,actual,path):baseline;
                if(output)selected.set(id,output);
                if((output?.program??'')!==(baseline?.program??''))deltas.set(id,output?.program??'');
                const add=(child:GraphScope,next:readonly BinaryStep[]|undefined)=>{dependent(id,binaryApplication(context,child,next));pending.push({scope:child,path:next});};
                const requirement=requirementsByScope.get(key(context,scope));
                for(const child of schemaChildren.get(key(context,scope))??[])add(child,childApplication(scope,child,path));
                for(const [,model]of requirement?.bindings??[])add(model,path);
                const fallback=requirement?.defaultMapping;
                if(fallback?.resolution==='resolved'){const target=context.scopeAs(fallback.targetResource!,fallback.targetPointer!,'schema');if(target)add(target,path);}
                for(const fact of referencesByScope.get(key(context,scope))??[])for(const reached of [...(fact.target?[fact.target]:[]),...fact.candidates])add(reached,path);
            }
            mediaBinary.set(source,selection(selected,deltas));
        }
    }
    const binaryKeys=compileMigrationBinaryProgramKeys(dependencies,directPrograms,id=>id.slice(0,id.indexOf('\0')));
    for(const [index,selected]of binarySelections.entries())selected.keys=binaryKeys[index];
    const binarySelection=(context:ReferenceGraph,use?:SchemaUse)=>use&&mediaBinary.get(schemaUseSource(use))||neutralBinary.get(context);
    const binaryUsePath=(use:SchemaUse|undefined,path:readonly BinaryStep[])=>use&&mediaBinary.has(schemaUseSource(use))?path:undefined;
    const binaryOutput=(context:ReferenceGraph,scope:GraphScope,use?:SchemaUse,path:readonly BinaryStep[]=[])=>{
        const binary=binaries.get(context);if(!binary)return;const {analysis}=binary;
        const selected=binarySelection(context,use);return selected?selected.effects.get(binaryApplication(context,scope,binaryUsePath(use,path))):compileMigrationBinaryOutput(analysis,context,scope,target,issue);
    };
    const binaryEffects=(node:MutableCaptured,context:ReferenceGraph,scope:GraphScope,output:MigrationBinaryOutput|undefined)=>{
        if(!output)return;
        for(const name of output.omitted){node.omitted.add(name);node.fields.delete(name);}
        for(const [name,member]of output.fields){node.omitted.delete(name);node.fields.set(name,member);}
        for(const location of output.history)retain(context,scope,location.pointer);
        if(output.conjunctions.length){
            const authored=node.fields.get('allOf'),members=authored?.kind==='array'?[...authored.members]:authored?.kind==='captured'?[...authored.document.dataNode(authored.pointer)!.children.keys()].map(index=>capturedField(context,scope,authored.pointer+'/'+index)):
                [...node.document.dataNode(node.pointer+'/allOf')?.children.keys()??[]].map(index=>capturedField(context,scope,node.pointer+'/allOf/'+index));
            node.fields.set('allOf',array([...members,...output.conjunctions]));
        }
    };
    const frameKey=(context:ReferenceGraph,scope:GraphScope)=>JSON.stringify([resourceViews.get(context)!.get(schemaResourceContextIdentity(scope))?.members.some(member=>varying.has(useIdentity(member)))?context.root:null,schemaResourceContextIdentity(programScope(context,scope))]);
    // A fixed resource needs root-file discovery for cross-resource targets.
    // Follow the existing resource members/reference facts transitively: an
    // implicit target becomes fixed when its captured base is declared.
    const fixedTargets=new Set<string>(),resourceRequests:{context:ReferenceGraph;scope:GraphScope}[]=[],requestedResources=new Set<string>();
    const requestResource=(context:ReferenceGraph,scope:GraphScope)=>{
        const id=JSON.stringify([context.root,schemaResourceContextIdentity(scope)]);if(requestedResources.has(id))return;
        requestedResources.add(id);resourceRequests.push({context,scope});
    };
    const targetResource=(context:ReferenceGraph,owner:GraphScope,reference:GraphReference)=>{
        if(reference.connection||reference.resolution!=='resolved')return;
        const reached=context.scopeAs(reference.targetResource!,reference.targetPointer!,'schema');
        if(!reached||!modernFamily(reached.family)||schemaResourceContextIdentity(owner)===schemaResourceContextIdentity(reached))return;
        fixedTargets.add(JSON.stringify([context.root,schemaResourceContextIdentity(programScope(context,reached))]));requestResource(context,reached);
    };
    if(modernFamily(target)){
        for(const fact of referenceRequirements.references){
            const {context,scope}=fact,group=resourceViews.get(context)!.get(schemaResourceContextIdentity(scope)),document=context.docs.get(scope.resource)!;
            if(scope.baseOrigin==='schema'||group?.anchors.size||group?.dynamicAnchors.size||
                typeof document.dataNode(scope.resourcePointer+'/$schema')?.value==='string'||
                context.specifications.get(scope.resource)?.family==='3.2'&&typeof document.dataNode('/$self')?.value==='string')requestResource(context,scope);
        }
        for(let index=0;index<resourceRequests.length;index++){
            const {context,scope}=resourceRequests[index],group=resourceViews.get(context)!.get(schemaResourceContextIdentity(scope));
            for(const member of group?.members??[])for(const fact of referencesByScope.get(key(context,member))??[])targetResource(context,member,fact.reference);
        }
    }
    const frameFor=(context:ReferenceGraph,scope:GraphScope):Frame|undefined=>{
        if(!modernFamily(scope.family)||!modernFamily(target))return;
        const resource=resourceViews.get(context)!.get(schemaResourceContextIdentity(scope));if(!resource)return;
        const document=context.docs.get(scope.resource)!,api=context.specifications.get(scope.resource),self=scope.resourcePointer===''&&api?.family==='3.2'&&typeof document.dataNode('/$self')?.value==='string';
        const contextual=resource.members.some(member=>varying.has(useIdentity(member)));
        // A retained native $self already declares this exact resource. Its
        // Schema members stay in that native document rather than introducing
        // a second declaration with the same identity.
        if(self&&target==='3.2'&&(context.root===scope.resource||!contextual))return;
        const identified=typeof document.dataNode(scope.resourcePointer+'/$id')?.value==='string',dialect=typeof document.dataNode(scope.resourcePointer+'/$schema')?.value==='string';
        if(!identified&&!dialect&&!self&&!resource.anchors.size&&!resource.dynamicAnchors.size&&!fixedTargets.has(JSON.stringify([context.root,schemaResourceContextIdentity(programScope(context,scope))])))return;
        const id=frameKey(context,scope),known=frames.get(id);if(known){(known.node.namespaces as Set<string>).add(context.root);return known;}
        // An API-looking Schema is a complete member of its resource frame,
        // not another native API at a generated document root.
        const boundary=resource.boundary,full=boundary!==undefined&&selectedScopes.get(context)!.has(boundary)&&
            !(boundary.pointer===''&&api!==undefined),members=new Map<string,MigrationOutputOccurrence>();
        const node=full?mutable(context,boundary!):mapping([],boundary?{...source(context,boundary),complete:false}:undefined);
        Object.assign(node,{nativeKind:'schema',namespaces:new Set([context.root]),...(!full?{metadataOnly:true,application:{identity:'resource-metadata'}}:{})});
        const fields=(node as Extract<MigrationOutputOccurrence,{kind:'mapping'|'captured'}>).fields as Map<string,MigrationOutputOccurrence>;
        // A differently bound implicit resource gets its own final retrieval
        // resource. It has no authored ID to duplicate across entry programs.
        if(identified||!contextual)fields.set('$id',value(scope.base,boundary&&identified?source(context,boundary,boundary.pointer+'/$id'):undefined));
        const originalDialect=authoredSchemaDialect(context,scope),declaredDialect=typeof document.dataNode(scope.pointer+'/$schema')?.value==='string'?scope.pointer+'/$schema':boundary&&typeof document.dataNode(boundary.pointer+'/$schema')?.value==='string'?boundary.pointer+'/$schema':undefined;
        fields.set('$schema',declaredDialect?capturedField(context,scope,declaredDialect):value(originalDialect??defaultSchemaDialect(target as '3.1'|'3.2')));
        if(!full&&boundary)for(const name of ['$schema','$anchor','$dynamicAnchor']){
            const pointer=boundary.pointer+'/'+name;if(typeof document.dataNode(pointer)?.value==='string')fields.set(name,capturedField(context,boundary,pointer));
        }
        const frame={context,resource,document,node,pointer:scope.resourcePointer,scope,members,full};frames.set(id,frame);
        return frame;
    };
    const intrinsicWithin=(context:ReferenceGraph,scope:GraphScope,root:GraphScope):boolean=>{
        const pending=[scope],seen=new Set<GraphScope>();
        for(let index=0;index<pending.length;index++){
            if(index>=2000000)throw new SourceError('limit.migration.resources','Schema resource containment exceeds 2000000 typed edges');
            const current=pending[index];if(current===root||current.resource===root.resource&&current.pointer===root.pointer&&programIdentity(context,current)===programIdentity(context,root))return true;if(seen.has(current))continue;seen.add(current);
            pending.push(...context.schemaParentsOf(current));
        }
        return false;
    };
    const bindFrame=(context:ReferenceGraph,scope:GraphScope,node:MigrationOutputOccurrence)=>{
        const frame=frameFor(context,scope);if(!frame)return;
        if(scope.pointer!==frame.pointer&&scope.schemaParent===undefined&&typeof frame.document.dataNode(scope.pointer+'/$schema')?.value==='string'&&node.kind==='captured'){
            (node.omitted as Set<string>).add('$schema');(node.fields as Map<string,MigrationOutputOccurrence>).delete('$schema');
        }
        if(frame.full&&frame.resource.boundary&&programIdentity(context,scope)===programIdentity(frame.context,frame.resource.boundary)){
            const fields=node.kind==='captured'||node.kind==='mapping'?node.fields as Map<string,MigrationOutputOccurrence>:undefined;
            if(fields){fields.set('$id',value(scope.base,source(context,scope,scope.pointer+'/$id')));if(!frame.document.dataNode(scope.pointer+'/$schema'))fields.set('$schema',value(authoredSchemaDialect(context,scope)??defaultSchemaDialect(target as '3.1'|'3.2')));}
            for(const namespace of frame.node.namespaces??[])(node.namespaces as Set<string>).add(namespace);
            frame.node=node;return;
        }
        // Only intrinsic typed children belong inside the original assertion
        // tree. A separately entered Schema in data gets a distinct $defs
        // membership, never an edit through its physical source prefix.
        if(frame.full&&frame.resource.boundary&&intrinsicWithin(context,scope,frame.resource.boundary))return;
        const name='_migrated_'+digest(scopeIdentity(scope));frame.members.set(name,node);
    };
    const stateKey=(context:ReferenceGraph,scope:GraphScope,state:SwaggerDispatchState|undefined,subject?:Subject,property=false,projection?:MigrationSchemaProjection,use?:SchemaUse,path:readonly BinaryStep[]=[])=>
        JSON.stringify([programIdentity(context,scope),varying.has(useIdentity(scope))?context.root:null,state?.active.map(scopeIdentity),subject??null,subject!==undefined&&requirementsByScope.get(key(context,scope))?.propertySensitive===true&&(property||/\/properties\/[^/]+$/.test(scope.pointer)),projection?.identity,binarySelection(context,use)?.keys.get(binaryApplication(context,scope,binaryUsePath(use,path)))]);
    const schema=(context:ReferenceGraph,scope:GraphScope,subject?:Subject,property=false,state=dispatchByScope.get(key(context,scope)),projection?:MigrationSchemaProjection,use?:SchemaUse,path:readonly BinaryStep[]=[]):MigrationOutputOccurrence=>{
        path=binaryPath(path);
        const flatOwner=use&&('use'in use?use.context:use);
        if(target==='2.0'&&flatOwner&&['parameter','header'].includes(flatOwner.kind)&&
            context.docs.get(flatOwner.resource)!.dataNode(flatOwner.pointer)?.value?.in!=='body'&&!projection?.flatItems)
            projection={...projection,identity:JSON.stringify([projection?.identity,'flat-items']),flatItems:true};
        if(target==='2.0'&&scope.family==='2.0')state=undefined;
        if(scope.family==='2.0'&&subject==='response'){subject=undefined;property=false;}
        if(subject&&!(state?sensitive.has(state):directedSubjects[subject].has(key(context,scope)))){subject=undefined;property=false;}
        const identity=stateKey(context,scope,state,subject,property,projection,use,path),known=schemas.get(identity);if(known){
            const namespaces=known.namespaces as Set<string>;if(!namespaces.has(context.root)){namespaces.add(context.root);schemaNamespaces.push({occurrence:known,namespace:context.root});}if(!projection&&!subject)bindFrame(context,scope,known);return known;
        }
        if((subject||state?.active.length)&&++specialized>2048)throw new SourceError('limit.migration.output','Final Schema specialization exceeds 2048 generated output occurrences');
        const doc=context.docs.get(scope.resource)!,original=doc.dataNode(scope.pointer)!,raw=original.value,referenceObject=context.referenceObject(raw,scope);
        if(typeof raw==='boolean'){
            const result={...compileMigrationReferenceOutput(context,scope,target,issue,{references:[],boolean:booleansByScope.get(key(context,scope)),schema:(context,scope)=>schema(context,scope)}).boolean!,
                namespaces:new Set([context.root]),nativeKind:'schema'};schemas.set(identity,result);schemaNamespaces.push({occurrence:result,namespace:context.root});bindFrame(context,scope,result);return result;
        }
        if(target!=='2.0'&&!referenceObject&&scope.family==='2.0'&&subject==='request'&&raw?.readOnly===true&&(property||/\/properties\/[^/]+$/.test(scope.pointer))){
            const denied=mapping([['not',mapping([])]],source(context,scope));Object.assign(denied,{namespaces:new Set([context.root]),nativeKind:'schema'});schemas.set(identity,denied);schemaNamespaces.push({occurrence:denied,namespace:context.root});return denied;
        }
        const node=mutable(context,scope),wrapperFields=new Map<string,MigrationOutputOccurrence>();
        if(subject)Object.assign(node,{view:{subject,property}});
        const result:MigrationOutputOccurrence=subject&&scope.family==='2.0'&&target!=='2.0'?{kind:'mapping',fields:wrapperFields,origin:source(context,scope)}:node;
        if(projection){Object.assign(node,{application:projection});if(result!==node)Object.assign(result,{application:projection});}
        Object.assign(result,{namespaces:new Set([context.root]),nativeKind:'schema'});schemas.set(identity,result);schemaNamespaces.push({occurrence:result,namespace:context.root});
        if(!projection&&!subject)bindFrame(context,scope,result);
        schemaJobs.push(async()=>{
        const binary=binaryOutput(context,scope,use,path);
        if(binary?.omitted.has('contentSchema'))node.omitted.add('contentSchema');
        for(const fact of binary?.unapplied??[])inactiveContent.push({context,application:scope,...fact});
        if(modernFamily(scope.family)&&typeof raw?.$id==='string')node.fields.set('$id',value(scope.base,source(context,scope,scope.pointer+'/$id')));
        if(subject&&scope.family==='2.0'&&target!=='2.0'){
            wrapperFields.set('allOf',array([migrationReferenceOccurrence(schema(context,scope,undefined,false,dispatchByScope.get(key(context,scope)),projection)),node]));
            for(const name of ['example','examples','default','readOnly'])if(original.children.has(name))node.omitted.add(name);
        }
        for(const name of projection?.omitted??[])node.omitted.add(name);
        if(projection?.omitBodyExamples)for(const name of ['example','examples'])node.omitted.add(name);
        if(target==='2.0'&&scope.family!=='2.0'&&subject==='request'&&requirementsByScope.get(key(context,scope))?.flags.readOnly)node.omitted.add('readOnly');
        let tuple:ReturnType<typeof migrationSchemaTuple>;
        const finiteFields=new Set<string>();
        const selected=(name:string)=>!finiteFields.has(name)&&!projection?.omitted?.includes(name)&&!(projection?.omitBodyExamples&&['example','examples'].includes(name));
        const additions:MigrationOutputOccurrence[]=[];
        const application=(output:Readonly<{omitted:ReadonlySet<string>;conjunctions:readonly MigrationOutputOccurrence[];fields?:ReadonlyMap<string,MigrationOutputOccurrence>;names?:ReadonlyMap<string,string>;retained?:readonly string[];history?:readonly {resource:string;pointer:string}[]}>|undefined)=>{
            if(!output)return;
            for(const name of output.omitted){node.omitted.add(name);node.fields.delete(name);}
            for(const [name,member]of output.fields??[]){node.omitted.delete(name);node.fields.set(name,member);}
            for(const [before,after]of output.names??[])node.names.set(before,after);
            for(const name of output.retained??[])retain(context,scope,scope.pointer+'/'+escape(name));
            for(const at of output.history??[])retain(context,scope,at.pointer);
            additions.push(...output.conjunctions);
        };
        const projectedSchema=(context:ReferenceGraph,reached:GraphScope,projected?:MigrationSchemaProjection)=>schema(context,reached,subject,property,undefined,projected,use,path);
        const project=(context:ReferenceGraph,plan:Parameters<typeof compileMigrationGuardOutput>[1])=>compileMigrationGuardOutput(context,plan,target,projectedSchema);
        const referenceOutput=compileMigrationReferenceOutput(context,scope,target,issue,{
            references:referencesByScope.get(key(context,scope))??[],requiredAnchor:requiredAnchors.has(key(context,scope)),application:projection,
            schema:(context,reached,projected)=>schema(context,reached,subject,property,state?.reference?.target,projection?.omitBodyExamples?{...projected,identity:JSON.stringify([projected?.identity,'omit-body-examples']),omitBodyExamples:true}:projected,use,path),selected,
        });
        for(const name of referenceOutput.omitted){node.omitted.add(name);node.fields.delete(name);}
        for(const field of referenceOutput.history)retain(context,scope,field.pointer);
        for(const [name,member]of referenceOutput.fields)node.fields.set(name,member);
        if(referenceOutput.retain)retain(context,scope);
        if(!referenceObject&&!modernFamily(target)){
            application(compileMigrationInactiveAnnotationsOutput(context,scope,target));
            const content=compileMigrationContentOutput(context,scope,target);application(content);
            if(!projection)inactiveContent.push(...content?.unapplied??[]);
            const constant=compileMigrationConstantApplicatorsOutput(context,scope,target,{independent:scope=>independent(context,scope),projected:projection!==undefined,selected,schema:projectedSchema});
            application(constant);
            const finiteInput=!projection||projection.flatItems&&!projection.omitted?.length&&!projection.omittedConjunct&&!projection.fields&&!projection.omitBodyExamples;
            if(finiteInput&&(!subject||projection?.flatItems)&&constant?.replacement?.context!=='whole'){
                const finite=await compileMigrationFiniteDomainOutput(context,scope,target,captured.examples,{schema:projectedSchema},projection?.flatItems);
                application(finite);for(const field of finite?.replacement.proof.result.fields??[])finiteFields.add(field);
            }
            if(selected('contains')){
                application(migrationConstantContainsOutput(context,scope,target));
                application(migrationSchemaContainsOutput(context,scope,target,tupleBounds.get(context)!,reached=>projectedSchema(context,reached)));
            }
            if(selected('not'))application(migrationSchemaStringComplementOutput(context,scope,target));
            if(selected('anyOf'))application(migrationArrayAlternativesOutput(context,scope,target,reached=>projectedSchema(context,reached)));
            if(selected('propertyNames')&&!node.omitted.has('propertyNames')&&original.children.has('propertyNames'))application(migrationPropertyNamesOutput(context,scope,target,issue,await domains(context).restriction(scope,captured.examples)));
            if(selected('patternProperties')&&!node.omitted.has('patternProperties'))application(pattern(context).output(scope,target,reached=>projectedSchema(context,reached)));
            if(['if','then','else'].some(name=>selected(name)&&!node.omitted.has(name)&&original.children.has(name))){
                const output=compileMigrationConditionsOutput(context,scope,target,issue,{
                    independent:scope=>independent(context,scope),schema:projectedSchema,project,raw:binary?.representation,application:projection,
                });
                application(output);
                if(output?.equivalent)relateSchemas(context,...output.equivalent);
                if(output?.replacement&&!projection&&!subject&&!state?.active.length)conditionalPrograms.push({proof:output.replacement,occurrence:result});
            }
            if(['dependentRequired','dependentSchemas'].some(name=>selected(name)&&original.children.has(name))){
                const output=compileMigrationDependenciesOutput(context,scope,target,issue,{requirements:presence(context),schema:projectedSchema,project,selected});
                application(output);
            }
            const local=compileMigrationUnevaluatedOutput(context,scope,target,projectedSchema,selected);
            const composed=!local&&selected('unevaluatedItems')?migrationComposedUnevaluatedTupleOutput(context,scope,target,tupleBounds.get(context)!, (scope,projection)=>projectedSchema(context,scope,projection)):undefined;
            if(composed)application(composed);
            tuple=!selected(Array.isArray(raw?.prefixItems)?'prefixItems':'items')||node.omitted.has(Array.isArray(raw?.prefixItems)?'prefixItems':'items')?undefined:migrationSchemaTuple(context,scope,target,tupleBounds.get(context)!,issue,local?.tail?.pointer);
            if(local){
                if(tuple&&local.tail){
                    application({...local,fields:new Map([...local.fields].filter(([name])=>name!=='unevaluatedItems')),names:new Map([...local.names].filter(([name])=>name!=='unevaluatedItems')),omitted:new Set([...local.omitted,'unevaluatedItems'])});
                }else application(local);
            }
            if(selected('unevaluatedProperties')&&!local?.names.has('unevaluatedProperties')&&!node.omitted.has('unevaluatedProperties')&&original.children.has('unevaluatedProperties'))application(propertyCoverage(context).output(scope,target,reached=>projectedSchema(context,reached)));
            if(selected('unevaluatedItems')&&!local?.names.has('unevaluatedItems')&&!node.omitted.has('unevaluatedItems')&&original.children.has('unevaluatedItems'))application(itemCoverage(context).output(scope,target,reached=>projectedSchema(context,reached)));
        }
        if(!tuple&&modernFamily(target))tuple=projection?.omitted?.some(name=>name==='items'||name==='prefixItems')||node.omitted.has(Array.isArray(raw?.prefixItems)?'prefixItems':'items')?undefined:migrationSchemaTuple(context,scope,target,tupleBounds.get(context)!,issue);
        const replacedApplications=new Set([...node.fields].filter(([,member])=>member.kind==='value'||member.kind==='array'||member.kind==='reference'||member.nativeKind==='schema'||member.kind==='captured'&&(member.members!==undefined||member.scope?.kind==='schema'&&member.scope.pointer===member.pointer)).map(([name])=>name));
        const childrenByPointer=new Map(state?.children.map(child=>[child.scope.pointer,child.target])??[]);
        const visit=(originalValue:unknown,kind:string,pointer:string,field='')=>{
            for(const [name,item,next]of children(originalValue,kind,scope.family)){
                const at=pointer+'/'+escape(name),keyword=field||name;
                if(pointer===scope.pointer&&(tuple&&name===tuple.keyword||node.omitted.has(name)||replacedApplications.has(name))||projection?.omittedConjunct?.resource===scope.resource&&projection.omittedConjunct.pointer===at)continue;
                if(next==='schema'){
                    const nested=context.scopeAs(scope.resource,at,'schema');if(!nested)throw new SourceError('migration.output.schema','A typed Schema child is missing from its original capture');
                    if(!selectedScopes.get(context)!.has(nested)){put(node,at.slice(scope.pointer.length),capturedField(context,scope,at));continue;}
                    const childState=childrenByPointer.get(at),childProperty=keyword==='properties'||['allOf','anyOf','oneOf','not','if','then','else'].includes(keyword)&&property;
                    const boolean=booleansByScope.get(key(context,nested));
                    const sameInstance=['allOf','anyOf','oneOf','dependentSchemas'].includes(keyword)||keyword==='if'||['then','else'].includes(keyword)&&original.children.has('if')&&(typeof raw.if!=='boolean'||raw.if===(keyword==='then'));
                    const childPath=childApplication(scope,nested,path);
                    const member=boolean?.additionalPropertiesParent&&!modernFamily(target)?capturedField(context,scope,at):schema(context,nested,subject,childProperty,childState,projection?.omitBodyExamples&&sameInstance?{identity:'omit-body-examples',omitBodyExamples:true}:undefined,childPath===undefined?undefined:use,childPath);
                    put(node,at.slice(scope.pointer.length),member);
                }else if(next==='schema-map'||next==='schema-array')visit(item,next,at,keyword);
                else{
                    const nested=context.scopeAs(scope.resource,at,next);
                    if(nested)put(node,at.slice(scope.pointer.length),native(context,nested,undefined,subject,use&&'use'in use?use:undefined,path));
                }
            }
        };
        if(!referenceObject&&raw&&typeof raw==='object'&&!Array.isArray(raw))visit(raw,'schema',scope.pointer);
        const bindings=requirementsByScope.get(key(context,scope))?.bindings;
        if(scope.family==='3.0'&&modernFamily(target)&&bindings?.length){
            const discriminator=node.fields.get('discriminator');
            if(discriminator?.kind==='captured'){
                const fields=discriminator.fields as Map<string,MigrationOutputOccurrence>;
                const existing=fields.get('mapping'),mappingFields=existing?.kind==='mapping'||existing?.kind==='captured'?existing.fields as Map<string,MigrationOutputOccurrence>:new Map<string,MigrationOutputOccurrence>();
                const mappingScope=context.scopeAs(scope.resource,scope.pointer+'/discriminator/mapping','discriminator-map');
                for(const [name,model]of bindings){
                    const pointer=scope.pointer+'/discriminator/mapping/'+escape(name);
                    mappingFields.set(name,migrationAddressOccurrence(schema(context,model,subject,false,undefined,undefined,use,path),mappingScope&&doc.dataNode(pointer)?source(context,mappingScope,pointer):undefined));
                }
                fields.set('mapping',existing??mapping(mappingFields));
            }
        }
        const primitive=migrationPrimitiveSchema(context,scope,target);
        effects(node,primitive,selected);
        if(primitive.constantAssertion&&selected('const')){
            const assertion=value(new RawJsonValue('['+primitive.constantAssertion.raw+']'),source(context,scope,primitive.constantAssertion.source.pointer));
            if(!primitive.enumeration){node.names.set('const','enum');node.fields.set('const',assertion);}
            else{
                node.omitted.add('const');node.fields.delete('const');
                appendConjunctions(node,[mapping([['enum',assertion]])]);
            }
        }
        for(const name of requiredPresence.get(key(context,scope))??[])additions.push(mapping([['not',mapping([['type',value('object')],['properties',mapping([[name,mapping([['not',mapping([])]])]])]])]]));
        if(splitAccess.has(key(context,scope))&&selected('writeOnly')){node.omitted.add('writeOnly');node.fields.delete('writeOnly');additions.push(mapping([['writeOnly',capturedField(context,scope,scope.pointer+'/writeOnly')]]));}
        additions.push(...referenceOutput.conjunctions);
        if(additions.length)appendConjunctions(node,additions);
        if(tuple){
            if(tuple.provedMaximum===0&&tuple.uniform&&!tuple.uniform.selected&&!projection&&!subject)unreachableTuplePrograms.push({fact:tuple,occurrence:result});
            const output=compileMigrationTupleOutput(tuple,(context,scope,factor)=>schema(context,scope,subject,false,childrenByPointer.get(scope.pointer),factor?{identity:JSON.stringify(['tuple-tail-factor',factor.conjunct?.resource,factor.conjunct?.pointer,factor.fields,factor.properties]),omitted:factor.fields,omittedConjunct:factor.conjunct,...(factor.properties?{fields:new Map([['properties',mapping(factor.properties.map(name=>[name,mapping([])] as const))]])}:{})}:undefined));
            for(const [name,member]of output.fields)node.fields.set(name,member);
            for(const [before,after]of output.names)node.names.set(before,after);
            for(const name of output.omitted){node.omitted.add(name);node.fields.delete(name);}
            if(output.conjunctions.length)appendConjunctions(node,output.conjunctions);
            if(tuple.uniform?.selected){
                const selected=output.fields.get('items')!;
                Object.assign(selected,{origins:[...selected.origins??[],...tuple.uniform.applications.filter(application=>application!==tuple.uniform!.selected).map(application=>source(context,application))]});
                const uniform=tuple.uniform;
                if(uniform.aliases.length)schemaJobs.push(async()=>{
                    // The selected Schema job emits an applicator reference
                    // under allOf. Bind its actual scalar after that job,
                    // rather than reading an empty or obsolete root field.
                    const fields=selected.kind==='captured'?selected.fields:undefined,allOf=fields?.get('allOf');
                    const groups=[fields,...(allOf?.kind==='array'?allOf.members.filter(member=>member.kind==='mapping').map(member=>member.fields):[])];
                    for(const group of groups){
                        const field=group?.get('$ref'),origin=field?.origin;
                        const keyword=origin?.pointer.slice(origin.pointer.lastIndexOf('/')+1);
                        if(field?.kind!=='address'||!origin?.context||!origin.scope||!['$ref','$dynamicRef'].includes(keyword!)||origin.pointer!==origin.scope.pointer+'/'+keyword||
                            programIdentity(origin.context,origin.scope)!==programIdentity(context,uniform.selected!))continue;
                        (group as Map<string,MigrationOutputOccurrence>).set('$ref',Object.freeze({...field,
                            origins:[...field.origins??[],...uniform.aliases.map(alias=>source(context,alias,alias.pointer+'/'+keyword))]}));
                    }
                });
            }
        }
        const required=subject&&selected('required')?requirementsByScope.get(key(context,scope))?.required?.[subject]:undefined;
        if(required&&Array.isArray(raw.required)&&required.length!==raw.required.length){
            if(required.length)node.fields.set('required',{...capturedMigrationOccurrence(doc,scope.pointer+'/required',{context,scope}) as Captured,
                members:required.map(index=>capturedField(context,scope,scope.pointer+'/required/'+index))});
            else node.omitted.add('required');
        }
        binaryEffects(node,context,scope,binary);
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
        applyNativeEffects(node);
        for(const [name,member]of projection?.fields??[]){node.omitted.delete(name);node.fields.set(name,member);}
        const present=(name:string)=>[...new Set([...original.children.keys(),...node.fields.keys()])].some(before=>!node.omitted.has(before)&&(node.names.get(before)??before)===name);
        const generatedNullable=projection?.fields?.has('nullable')||primitive.fields.some(field=>field.kind==='value'&&field.source.pointer===scope.pointer+'/nullable'&&field.value===true);
        for(const name of finishMigrationSchemaVocabulary(context,scope,target,issue,present))if(!(name==='nullable'&&generatedNullable)){node.omitted.add(name);node.fields.delete(name);}
        const finalType=node.fields.get('type'),type=finalType?.kind==='value'?finalType.value:!node.omitted.has('type')?raw?.type:undefined;
        if(target==='3.0'&&type==='array'&&!present('items'))node.fields.set('items',mapping([]));
        });
        return result;
    };
    const schemaUse=(context:ReferenceGraph,scope:GraphScope,subject?:Subject,use?:SchemaUse,path:readonly BinaryStep[]=[]):MigrationOutputOccurrence=>schema(context,scope,subject,false,undefined,undefined,use,path);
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
    const bodyApplicability=new Map<string,boolean[]>(),ignoredBodies:MigrationOperationBodyOutput[]=[];
    for(const context of contexts)for(const operation of migrationOperationUses(context))if(operation.source.family==='3.0'&&operation.method!==undefined){
        const id=key(context,operation.source),values=bodyApplicability.get(id)??[],active=!ignoresRequestBody('3.0',operation.method.toUpperCase());
        if(!values.includes(active))values.push(active);bodyApplicability.set(id,values);
    }
    const memberKey=(context:ReferenceGraph,scope:GraphScope,media?:readonly string[])=>key(context,scope)+(media?'|'+JSON.stringify(media):'');
    const flatSchema=(fact:MigrationSwaggerFlat):MigrationOutputOccurrence=>{
        const node={...mutable(fact.context,fact.scope),nativeKind:'schema'},allowed=new Set(fact.fields.map(field=>segments(field.pointer).at(-1)!));
        for(const name of node.document.dataNode(node.pointer)!.children.keys())if(!allowed.has(name))node.omitted.add(name);
        for(const primitive of fact.primitive)effects(node,primitive);
        return node;
    };
    const responseTarget=(context:ReferenceGraph,scope:GraphScope,media?:readonly string[]):MigrationOutputOccurrence=>{
        if(target==='2.0'||modernFamily(scope.family))return native(context,scope,media);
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
    const parameterMembers=new Map<MigrationParameterOutput,MigrationParameterMembersOutput>();
    const flatParameterMembers:{fact:MigrationParameterOutput;member:MigrationParameterMember;schema:MigrationOutputOccurrence;parameter:MigrationOutputOccurrence;complete?:true}[]=[];
    const parameterReplacements:{context:ReferenceGraph;reference:GraphReference;fact:MigrationParameterOutput;members:readonly MigrationOutputOccurrence[]}[]=[];
    const securityAliases=new Map<string,Captured>(),securityRequirements=new Map<string,Captured>();
    const renderedParameter=(fact:MigrationParameterOutput,alias?:GraphScope):MigrationParameterMembersOutput=>{
        const known=alias?undefined:parameterMembers.get(fact);if(known)return known;
        const media=fact.media&&fact.context.scopeAs(fact.media.resource,fact.media.pointer,'media');
        const planned=media?native(fact.context,media):undefined;
        const output=compileMigrationParameterMembers(fact,target,{schema:scope=>schemaUse(fact.context,scope,'request',target==='2.0'?fact.scope:undefined),
            ...(target==='2.0'?{flat:(schema:MigrationOutputOccurrence,member:MigrationParameterMember,parameter:MigrationOutputOccurrence)=>{flatParameterMembers.push({fact,member,schema,parameter});return parameter;}}:{}),
            ...(planned?.kind==='captured'||planned?.kind==='mapping'?{media:planned}:{})});
        if(!output)throw new SourceError('migration.output.parameter','An original Parameter proof has no final member representation');
        if(!alias)parameterMembers.set(fact,output);
        for(const member of output.members){
            if(alias&&member.kind==='captured')(member as MutableCaptured).origins=[...member.origins??[],{...source(fact.context,alias),complete:false}];nativeCreated.set(member,{context:fact.context,scope:fact.scope,subject:'request'});if(member.kind==='captured'){applyNativeEffects(member as MutableCaptured);uriEffects(member as MutableCaptured,fact.context,fact.scope);}}
        for(const field of [...output.history,...output.retired])retain(fact.context,fact.scope,field.pointer);
        for(const scope of output.preservedSchemas)nativePreserved.add(schema(fact.context,scope));
        return output;
    };
    const parameterFact=(context:ReferenceGraph,scope:GraphScope):Readonly<{fact:MigrationParameterOutput;edges:readonly GraphReference[]}>|undefined=>{
        const edges:GraphReference[]=[],seen=new Set<GraphScope>();let at=scope;
        for(let depth=0;depth<128;depth++){
            const fact=parameterFacts.get(key(context,at));if(fact)return {fact,edges};
            if(seen.has(at))return;seen.add(at);
            const edge=context.referenceAs(at.resource,at.pointer,'$ref','parameter');if(edge?.resolution!=='resolved')return;
            edges.push(edge);const target=context.scopeAs(edge.targetResource!,edge.targetPointer!,'parameter');if(!target)return;at=target;
        }
    };
    const parameterUses=(context:ReferenceGraph,scope:GraphScope):readonly MigrationOutputOccurrence[]=>{
        const selected=parameterFact(context,scope);if(!selected)return [native(context,scope)];
        const members=renderedParameter(selected.fact).members;
        if(!selected.edges.length)return members;
        for(const reference of selected.edges){
            if(!parameterReplacements.some(record=>record.context===context&&record.reference===reference))parameterReplacements.push({context,reference,fact:selected.fact,members});
            const owner=context.scopeAs(reference.resource,reference.pointer,'parameter')!,raw=context.docs.get(owner.resource)!.dataNode(owner.pointer)!;
            const annotations=modernFamily(owner.family)?['summary','description'].filter(name=>raw.children.has(name)):[];
            if(target==='3.0'&&annotations.length)issue(owner,'migration.reference.annotations','The target cannot retain these Reference Object annotation overrides','target-representation');
            if(raw.children.size>1)retain(context,owner);
        }
        return members.map((member,index)=>({...mapping([['$ref',migrationAddressOccurrence(member)]],source(context,scope)),nativeKind:'parameter',
            application:{identity:JSON.stringify(['parameter-reference-members',context.root,scope.resource,scope.pointer,index])}}));
    };
    type RestrictedDeclaration={context:ReferenceGraph;scope:GraphScope;terminal:GraphScope;input:MigrationRestrictedNativeInput;node:MutableCaptured;output?:MigrationRestrictedNativeOutput|null};
    const restrictedDeclarations=new Map<MigrationOutputOccurrence,RestrictedDeclaration>(),nativePreserved=new Set<MigrationOutputOccurrence>();
    const mediaEnvelopes:MigrationMediaEnvelopeOutput[]=[],mediaDeclarations:MigrationMediaEnvelopeOutput[]=[];
    const native=(context:ReferenceGraph,scope:GraphScope,responseMedia?:readonly string[],subject?:Subject,use?:MigrationMediaOccurrence,applicationPath:readonly BinaryStep[]=[]):MigrationOutputOccurrence=>{
        const actual=use?.chain.includes(scope)?use:mediaByUse.get(scope);
        if(scope.kind==='media'&&target!=='3.2'&&target!=='2.0'&&actual&&actual.chain.length>1){
            const output=compileMigrationMediaEnvelope(context,actual,{native:(terminal,use)=>nativeCaptured(context,terminal,responseMedia,subject,use,applicationPath) as Extract<MigrationOutputOccurrence,{kind:'captured'|'mapping'}>});
            mediaEnvelopes.push(output);nativeCreated.set(output.occurrence,{context,scope:actual.definition,subject,use:actual,path:applicationPath});
            for(const field of output.history)retain(context,context.scopeAs(field.source.resource,field.source.pointer,'media')!,field.source.pointer);
            return output.occurrence;
        }
        return nativeCaptured(context,scope,responseMedia,subject,use,applicationPath);
    };
    const nativeCaptured=(context:ReferenceGraph,scope:GraphScope,responseMedia?:readonly string[],subject?:Subject,use?:MigrationMediaOccurrence,applicationPath:readonly BinaryStep[]=[]):MigrationOutputOccurrence=>{
        if(!use?.chain.includes(scope)){const selected=mediaByUse.get(scope);if(selected){use=selected;applicationPath=[];}}
        if(scope.kind==='schema')return schemaUse(context,scope,subject,use,applicationPath);
        if(scope.kind==='security'){const selected=securityAliases.get(key(context,scope));if(selected)return selected;}
        if(scope.kind==='security-requirement'||scope.kind==='security-array'){const selected=securityRequirements.get(key(context,scope));if(selected)return selected;}
        const selectedParameter=scope.kind==='parameter'?parameterFact(context,scope):undefined;
        const parameterValue=scope.kind==='parameter'?context.docs.get(scope.resource)!.dataNode(scope.pointer)!.value:undefined;
        const namedParameterAlias=target==='2.0'&&scope.family!=='2.0'&&scope.kind==='parameter'&&typeof parameterValue?.$ref==='string'&&Object.keys(parameterValue).length===1&&segments(scope.pointer).length===3&&scope.pointer.startsWith('/components/parameters/')&&context.scopeAs(scope.resource,'/components/parameters','parameter-map')!==undefined;
        if(selectedParameter){
            if(namedParameterAlias&&!['retire-reserved','identity'].includes(selectedParameter.fact.kind)){
                parameterUses(context,scope);
                return renderedParameter(selectedParameter.fact,scope).members[0];
            }
            if(!namedParameterAlias)return parameterUses(context,scope)[0];
        }
        if(['request-body','parameter'].includes(scope.kind))subject='request';
        else if(scope.kind==='response')subject='response';
        else if(scope.kind==='header'&&subject===undefined)subject='response';
        const bodyFact=bodyFacts.get(key(context,scope));if(bodyParameters.has(key(context,scope)))return bodyUse(context,scope,responseMedia??bodyFact?.media??[]);
        const responseFact=scope.kind==='response'?responseFacts.get(key(context,scope)):undefined;
        const media=scope.kind==='response'?[...new Set([...(responseMedia??responseFact?.media??[]),...responseFact?.examples.map(example=>example.mediaType)??[]])]:scope.kind==='response-map'?responseMedia:undefined;
        const directedNative=['discriminator','discriminator-map'].includes(scope.kind)||subject!==undefined&&directionalHeaders[subject].has(key(context,scope))||['schema','itemSchema'].some(name=>{
            const child=context.scopeAs(scope.resource,scope.pointer+'/'+name,'schema');return child&&subject!==undefined&&directedSubjects[subject].has(key(context,child));
        });
        const schemaPrograms=use?[...['schema','itemSchema'].map(name=>{
            const child=context.scopeAs(scope.resource,scope.pointer+'/'+name,'schema');return child&&binarySelection(context,use)?.keys.get(binaryApplication(context,child,name==='itemSchema'?['item']:[]));
        }),...(scope.kind==='media'?[mediaPrograms.get(use.use)]:[])]:[];
        const mediaProgram=schemaPrograms.some(Boolean)?JSON.stringify(schemaPrograms):undefined;
        const identity=memberKey(context,scope,media)+(subject&&directedNative?'|'+subject:'')+(mediaProgram?'|'+mediaProgram:''),reusable=!(target==='2.0'&&scope.kind==='header')&&(referenceKinds.has(scope.kind)||['root','operation'].includes(scope.kind)),known=reusable?nodes.get(identity):undefined;if(known)return known;
        const node=mutable(context,scope);if(reusable)nodes.set(identity,node);nativeCreated.set(node,{context,scope,subject,use,path:applicationPath});
        const doc=context.docs.get(scope.resource)!,original=doc.dataNode(scope.pointer)!,raw=original.value,referenceObject=context.referenceObject(raw,scope);
        if(target==='2.0'&&scope.family!=='2.0'&&['header','parameter','request-body','response'].includes(scope.kind)&&(!(scope.kind==='parameter'&&referenceObject)||namedParameterAlias)){
            const edge=nativeReferences.get(key(context,scope))?.find(edge=>edge.kind===scope.kind&&edge.keyword==='$ref'&&!edge.connection),
                reached=edge?.resolution==='resolved'?context.scopeAs(edge.targetResource!,edge.targetPointer!,scope.kind):undefined,
                inherited=reached&&scope.kind!=='header'?restrictedDeclarations.get(native(context,reached,media,subject,use,applicationPath)):undefined,
                terminal=inherited?.terminal??(scope.kind==='header'?scope:reached??scope);
            let input:MigrationRestrictedNativeInput;
            if(scope.kind==='header'||scope.kind==='parameter'){
                const direct=context.scopeAs(terminal.resource,terminal.pointer+'/schema','schema'),
                    roots=direct?[direct]:(mediaByOwner.get(key(context,terminal))??[]).flatMap(use=>use.schema?[use.schema]:[]);
                input={kind:'flat',scope,schemaRoots:roots};
            }else{
                const owner=inherited?.input.kind==='media'?inherited.input.owner:{scope:terminal,media:(mediaByOwner.get(key(context,terminal))??[]).map(occurrence=>({occurrence,
                    planned:nativeCaptured(context,occurrence.definition,undefined,subject,occurrence) as Extract<MigrationOutputOccurrence,{kind:'captured'|'mapping'}>}))};
                input={kind:'media',scope,owner};
            }
            if(scope.kind==='request-body')Object.assign(node,{nativeKind:'parameter'});
            restrictedDeclarations.set(node,{context,scope,terminal,input,node});return node;
        }
        applyNativeEffects(node);
        if(target==='2.0'&&scope.family!=='2.0'&&['operation','path-item'].includes(scope.kind))node.omitted.add('servers');
        if(scope.kind==='root'&&scope.family!=='2.0'&&!modernFamily(target))node.omitted.add('jsonSchemaDialect');
        if(scope.kind==='components'){
            if(target!=='3.2')node.omitted.add('mediaTypes');
            if(target==='3.0')node.omitted.add('pathItems');
        }
        const bodyOutput=migrationOperationBodyOutput(context,scope,target,bodyApplicability.get(key(context,scope))??[],issue);
        if(bodyOutput){node.omitted.add(bodyOutput.omitted);retain(context,scope,bodyOutput.history.pointer);ignoredBodies.push(bodyOutput);}
        const example=examplesByScope.get(key(context,scope));
        if(example){
            for(const name of example.omitted)node.omitted.add(name);
            for(const [before,after]of example.names)node.names.set(before,after);
            for(const [name,member]of example.fields)node.fields.set(name,member);
            for(const history of example.history)retain(context,scope,history.pointer);
        }
        const op=operations.get(key(context,scope));
        const reference=nativeReferences.get(key(context,scope))?.find(edge=>edge.kind===scope.kind&&edge.keyword==='$ref'&&!edge.connection);
        if(reference?.resolution==='resolved'){
            const reached=context.scopeAs(reference.targetResource!,reference.targetPointer!,scope.kind);
            if(!reached)throw new SourceError('migration.output.reference','A native reference has no captured typed target');
            node.fields.set('$ref',migrationAddressOccurrence(native(context,reached,media,subject,use,applicationPath),source(context,scope,scope.pointer+'/$ref')));
            if(referenceObject){
                if(scope.family==='2.0'&&target==='2.0')return node;
                const annotations=modernFamily(scope.family)?new Set(['summary','description']):new Set<string>();
                const ignored=[...original.children.keys()].filter(name=>name!=='$ref'&&!annotations.has(name));
                if(!modernFamily(target)&&[...annotations].some(name=>original.children.has(name)))issue(scope,'migration.reference.annotations','The target cannot retain these Reference Object annotation overrides','target-representation');
                if(modernFamily(scope.family))return node;
                if(ignored.length&&modernFamily(target))issue(scope,'migration.reference.ignored-siblings','The target would activate ignored Reference Object siblings; explicitly discard those preserved values or revise the source','decision',['discard-ignored-siblings']);
                for(const name of ignored)node.omitted.add(name);
                if(ignored.length)retain(context,scope);return node;
            }
        }
        const visit=(at:MutableCaptured,kind:string,pointer:string,originalValue:unknown)=>{
            for(const [name,item,next]of children(originalValue,kind,scope.family)){
                if(at.omitted.has(name))continue;
                if(scope.kind==='media'&&pointer===scope.pointer&&name==='schema'&&(nativeEffects.get(key(context,scope))??[]).some(effect=>
                    (effect.named?.certificate||effect.item?.mode==='sequence')&&effect.occurrence?.use===use?.use&&effect.fields.get('schema')===at.fields.get('schema')))continue;
                const path=pointer+'/'+escape(name),childScope=context.scopeAs(scope.resource,path,next);
                if(!childScope)continue;
                if(target!=='2.0'&&scope.kind==='response'&&name==='schema')continue;
                let member:MigrationOutputOccurrence;
                if(next==='schema')member=schemaUse(context,childScope,subject??(scope.kind==='header'?'response':undefined),scope.kind==='media'?use:undefined,scope.kind==='media'&&name==='itemSchema'?['item']:[]);
                else if(next==='response')member=responseTarget(context,childScope,op?.produces??media);
                else member=native(context,childScope,next==='response-map'?op?.produces:undefined,subject,use,applicationPath);
                // A Requirement's member is both its captured scope array
                // and the semantic connection field owned by that Requirement.
                // Keep both original views on the same final occurrence.
                if(scope.kind==='security-requirement'&&member.kind==='captured')
                    (member.origins as MigrationOutputSource[]).push(source(context,scope,path));
                at.fields.set(name,member);
            }
        };
        if(scope.kind==='parameter-array'&&scope.family!=='2.0'){
            const members=[...original.children.keys()].flatMap(name=>{
                const member=context.scopeAs(scope.resource,scope.pointer+'/'+escape(name),'parameter');
                if(!member)throw new SourceError('migration.output.parameter','An original Parameter array member has no captured native scope');
                return parameterUses(context,member);
            });
            (node as {members?:readonly MigrationOutputOccurrence[]}).members=members;return node;
        }
        const arrayFact=parameterArrays.get(key(context,scope));
        if(arrayFact){
            const members=arrayFact.members.filter(parameter=>!['body','formData'].includes(parameter.location??'')).map(parameter=>{
                const member=context.scopeAs(parameter.source.resource,parameter.source.pointer,'parameter');if(!member)throw new SourceError('migration.output.parameter','A captured Parameter member is missing');
                return native(context,member);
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
        if(target!=='2.0'&&scope.kind==='response'){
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
        const inherited=inheritedOperations.get(key(context,scope));
        if(inherited){
            if(inherited.parameters.length){
                const local=node.fields.get('parameters'),members=local?.kind==='array'?local.members:local?.kind==='captured'?local.members??[]:[];
                node.fields.set('parameters',array([...inherited.parameters.flatMap(parameter=>parameterUses(context,parameter)),...members]));
            }
            if(inherited.servers)node.fields.set('servers',native(context,inherited.servers));
        }
        const scheme=security.get(key(context,scope));if(scheme){
            if(scheme.type==='basic'){node.fields.set('type',value('http',source(context,scope,scope.pointer+'/type')));node.fields.set('scheme',value('basic'));}
            else if(scheme.type==='oauth2'){
                const flow=new Map<string,MigrationOutputOccurrence>();for(const field of scheme.fieldSources){const name=segments(field.pointer).at(-1)!;flow.set(name,capturedField(context,scope,field.pointer));node.omitted.add(name);}
                node.omitted.add('flow');node.fields.set('flows',mapping([[scheme.flow!,mapping(flow)]]));
            }
        }
        const serverDefault=serverDefaults.get(key(context,scope));if(serverDefault){
            const at=scope.pointer+'/enum',captured=doc.dataNode(at)!;
            node.fields.set('enum',{...capturedMigrationOccurrence(doc,at,{context,scope}) as Captured,
                members:[...captured.children.keys()].map(index=>capturedField(context,scope,at+'/'+index)).concat(value(serverDefault.value))});
        }
        if(scope.kind==='root'&&scope.family==='3.2'&&target==='3.2'&&typeof raw.$self==='string')node.fields.set('$self',value(scope.base,source(context,scope,scope.pointer+'/$self')));
        if(scope.kind==='root'&&scope.family==='3.2'&&target!=='3.2')node.omitted.add('$self');
        if(scope.kind==='components'&&target!=='3.2'){node.omitted.add('mediaTypes');node.fields.delete('mediaTypes');}
        if(scope.kind==='components'&&target==='3.0'){node.omitted.add('pathItems');node.fields.delete('pathItems');}
        for(const fallback of captured?.defaultMappings??[])if(fallback.graph===context&&key(context,fallback.owner)===key(context,scope))
            node.fields.set('defaultMapping',migrationAddressOccurrence(schemaUse(context,fallback.target,subject,use,applicationPath)));
        for(const connection of nativeReferences.get(key(context,scope))??[]){
            if(connection.resolution!=='resolved'||!['security','discriminator','operationId','operationRef'].includes(connection.connection??''))continue;
            if(connection.connection==='operationId'&&contexts.length===1&&scope.family===target&&target!=='2.0')continue;
            if(connection.connection==='security'){
                if(implicitNameReference(connection))continue;
                const reached=context.scopeAs(connection.targetResource!,connection.targetPointer!,'security');
                if(!reached)throw new SourceError('migration.output.connection','An original security key has no captured Scheme endpoint');
                node.names.set(connection.keyword,{...migrationAddressOccurrence(native(context,reached),source(context,scope,connection.pointer+'/'+escape(connection.keyword))),binding:connection.value});continue;
            }
            const reached=context.scopeAs(connection.targetResource!,connection.targetPointer!,connection.kind);
            if(!reached)throw new SourceError('migration.output.connection','An original native connection has no captured typed endpoint');
            const targetOccurrence=reached.kind==='schema'?schemaUse(context,reached,subject,use,applicationPath):native(context,reached);
            if(connection.connection==='operationId')node.names.set(connection.keyword,'operationRef');
            node.fields.set(connection.keyword,migrationAddressOccurrence(targetOccurrence,source(context,scope,connection.pointer+'/'+escape(connection.keyword))));
        }
        uriEffects(node,context,scope);
        return node;
    };
    const completeRestrictedNative=async()=>{
        let completed=0;
        while(true){
            await completeSchemas();
            for(const member of flatParameterMembers)if(!member.complete){
                member.complete=true;
                const output=compileMigrationFlatParameterMember(member.fact,member.member,member.schema,member.parameter,issue);if(!output)continue;
                for(const name of Object.keys(member.parameter))delete (member.parameter as unknown as Record<string,unknown>)[name];Object.assign(member.parameter,output.occurrence);
                for(const field of output.history)retain(member.fact.context,member.fact.scope,field.source.pointer);
                for(const scope of output.preserved)if(scope.kind==='schema')nativePreserved.add(schema(member.fact.context,scope));
            }
            const pending=[...restrictedDeclarations.values()].filter(declaration=>declaration.output===undefined);
            if(!pending.length){
                for(const [node,input]of nativeCreated)if(node.kind==='captured'&&input.scope.kind==='header-map')for(const [name,member]of node.fields??[]){
                    const declaration=restrictedDeclarations.get(member);
                    if(declaration?.output?.kind==='flat'&&declaration.output.output.ignored){
                        (node.omitted as Set<string>).add(name);(node.fields as Map<string,MigrationOutputOccurrence>).delete(name);
                    }
                }
                return;
            }
            if((completed+=pending.length)>400000)throw new SourceError('limit.migration.output','Native declaration composition exceeds its bounded work');
            for(const context of contexts){
                const declarations=pending.filter(declaration=>declaration.context===context);if(!declarations.length)continue;
                const outputs=await compileMigrationRestrictedNativeOutput(context,declarations.map(declaration=>declaration.input),issue,{
                    schema:(context,scope,projection,use)=>{
                        const subject=use&&('use'in use?use.context.kind==='response':use.kind==='response'||use.kind==='header')?'response':'request';
                        const sequence=use&&'use'in use&&scope===use.schema?(nativeEffects.get(key(context,use.definition))??[]).find(effect=>
                            effect.occurrence?.use===use.use&&effect.item?.mode==='sequence'):undefined;
                        if(sequence&&!projection)return sequence.fields.get('schema')!;
                        const whole=schema(context,scope,subject,false,undefined,projection,use);
                        return sequence?migrationSequenceSchemaOutput(whole,schema(context,sequence.item!.item,subject,false,undefined,undefined,use,['item']),context.root):whole;
                    },
                    native:(context,scope)=>native(context,scope),example:(context,scope)=>native(context,scope),
                    rawSchema:(context,scope,use)=>schemaUse(context,scope,'request',use),drain:completeSchemas,
                    external:{read:(source,namespace)=>captured.external(source,namespace),literal:source=>{const doc=context.docs.get(source.resource);return doc?.dataNode(source.pointer)?doc.dataJson(source.pointer):undefined;}},
                });
                if(outputs.length!==declarations.length){for(const declaration of declarations)declaration.output=null;continue;}
                for(const [index,output]of outputs.entries()){
                    const declaration=declarations[index];declaration.output=output;
                    if(output.kind==='form')for(const member of output.output.parameters)nativeCreated.set(member,{context,scope:declaration.scope,subject:'request'});
                    if(output.kind!=='form'&&output.output.occurrence){
                        for(const name of Object.keys(declaration.node))delete (declaration.node as unknown as Record<string,unknown>)[name];
                        Object.assign(declaration.node,output.output.occurrence);
                    }
                    for(const field of output.output.history)retain(context,context.scope(field.source.resource,field.source.pointer),field.source.pointer);
                    for(const scope of output.output.preserved){
                        if(scope.kind==='schema')nativePreserved.add(schema(context,scope));
                        else if(scope.kind==='header')nativePreserved.add(native(context,scope));
                    }
                }
            }
            await completeSchemas();
        }
    };
    const newer=compileMigrationNewerOutput({...newerFacts,pathItems:[]},{schema:(context,scope,use,path)=>schemaUse(context,scope,use?.context.kind==='response'?'response':use?'request':undefined,use,path??(scope===use?.itemSchema?['item']:[])),native:(context,scope,use)=>native(context,scope,undefined,undefined,use)});
    for(const effect of newer.effects){const id=key(effect.context,effect.scope),effects=nativeEffects.get(id)??[];effects.push(effect);nativeEffects.set(id,effects);}
    const securityBindings=compileMigrationSecurityBindings(contexts,[...new Set(contexts.flatMap(context=>[...context.entryScopes()].map(scope=>scope.family)))],target as '3.0'|'3.1'|'3.2',{
        reservedNames:captured?.securityNames,
        reserveName:(context,scope,label,identity,reserved)=>{const stem='_migrated_'+label+'_'+digest(identity);let name=stem,index=0;while(reserved.has(name))name=stem+'_'+(++index);return name;},
        native:(context,scope)=>native(context,scope) as Captured,
    });
    for(const alias of securityBindings.aliases){securityAliases.set(key(alias.context,alias.scope),alias.occurrence);nativeCreated.set(alias.occurrence,{context:alias.context,scope:alias.scope});}
    for(const requirement of securityBindings.requirements)securityRequirements.set(key(requirement.context,requirement.scope),requirement.occurrence);
    const swaggerSecurity=compileMigrationSecurityOutput(contexts,target,issue,{
        reservedNames:captured?.securityNames,reserveName:(_context,_scope,label,identity,reserved)=>{const stem='_migrated_'+label+'_'+digest(identity);let name=stem,index=0;while(reserved.has(name))name=stem+'_'+(++index);return name;},
    });
    const securityFlowDefinitions:MigrationSecurityDefinition[]=swaggerSecurity.definitions.map(definition=>{
        const original=definition.occurrence,node={...original,fields:new Map(original.fields),omitted:new Set(original.omitted),names:new Map(original.names),origins:[...original.origins??[]]};
        nativeCreated.set(node,{context:definition.context,scope:definition.sourceScope});applyNativeEffects(node as MutableCaptured);
        for(const [name,field]of node.fields)if(field.kind==='captured'&&field.scope){
            const uri=uris.get(key(definition.context,field.scope))?.find(uri=>uri.pointer===field.pointer);
            if(uri)node.fields.set(name,value(uriValue(definition.context,uri),source(definition.context,field.scope,field.pointer)));
        }
        return {...definition,occurrence:node};
    });
    for(const definition of securityFlowDefinitions)if(definition.first&&!securityAliases.has(key(definition.context,definition.sourceScope)))
        securityAliases.set(key(definition.context,definition.sourceScope),definition.occurrence);
    for(const requirement of swaggerSecurity.requirements)securityRequirements.set(key(requirement.context,requirement.scope),{
        ...capturedMigrationOccurrence(requirement.context.docs.get(requirement.scope.resource)!,requirement.scope.pointer,{context:requirement.context,scope:requirement.scope}) as Captured,members:[...requirement.members]});
    for(const item of swaggerSecurity.history)retain(item.context,item.context.scope(item.source.resource,item.source.pointer),item.source.pointer);
    for(const item of securityBindings.history)retain(item.context,item.context.scope(item.source.resource,item.source.pointer),item.source.pointer);
    const newerPathItems=compileMigrationNewerOutput({...newerFacts,native:[],xml:[],discriminators:[],media:[]},{schema:(context,scope,use)=>schemaUse(context,scope,use?.context.kind==='response'?'response':use?'request':undefined,use),native:(context,scope,use)=>native(context,scope,undefined,undefined,use)}).pathItems;
    for(const fact of nativeRoots){
        const {context,scope}=fact,node=native(context,scope) as MutableCaptured;
        if(target==='2.0'){
            node.fields.set('swagger',value('2.0'));
            if(scope.family!=='2.0'){
                const components=node.fields.get('components'),fields=components?.kind==='captured'||components?.kind==='mapping'?components.fields:undefined;
                for(const [from,to]of [['schemas','definitions'],['parameters','parameters'],['responses','responses']] as const){const field=fields?.get(from);if(field)node.fields.set(to,field);}
                for(const name of ['openapi','components','servers','$self','jsonSchemaDialect']){node.omitted.add(name);node.fields.delete(name);}
            }
            roots.push({source:context.docs.get(scope.resource)!,occurrence:node});deliveredDocuments.add(scope.resource);continue;
        }
        if(scope.family!=='2.0'){
            node.fields.set('openapi',value(declaredVersion));
            if(!node.document.dataNode(scope.pointer+'/servers')||Array.isArray(node.document.dataNode(scope.pointer)!.value.servers)&&!node.document.dataNode(scope.pointer)!.value.servers.length){
                const original=context.scopeAs(scope.resource,scope.pointer+'/servers','server-array');
                node.fields.set('servers',value([{url:resolveUri('/',context.retrievals.get(scope.resource)!).href}],original?source(context,original):undefined));
            }
            roots.push({source:context.docs.get(scope.resource)!,occurrence:node});deliveredDocuments.add(scope.resource);continue;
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
        roots.push({source:context.docs.get(scope.resource)!,occurrence:node});deliveredDocuments.add(scope.resource);
    }
    const independentHeaders:MigrationOutputOccurrence[]=[];
    for(const context of contexts)for(const scope of migrationObjectMetadataScopes(context))if(scope.kind==='header')independentHeaders.push(native(context,scope));
    const serverRouteApplications:MigrationServerRouteApplication[]=[];
    if(target==='2.0'){
        await completeRestrictedNative();
        for(const [node,input]of nativeCreated)if(node.kind==='captured'&&input.scope.kind==='operation'&&input.scope.family!=='2.0'){
            const mutable=node as MutableCaptured,body=mutable.fields.get('requestBody'),declaration=body&&restrictedDeclarations.get(body),output=declaration?.output;
            if(output&&(output.kind==='form'||output.kind==='media')){
                const members=output.kind==='form'?output.output.parameters:[declaration!.node],before=mutable.fields.get('parameters'),
                    original=before?.kind==='array'?before.members:before?.kind==='captured'?before.members??[]:[];
                const parameters=[...original,...members];
                mutable.fields.set('parameters',before?.kind==='captured'?{...before,members:parameters}:array(parameters));
                const media=declaration!.input.kind==='media'?declaration!.input.owner.media.map(media=>media.occurrence.mediaType):[];
                if(media.length)mutable.fields.set('consumes',value([...new Set(media)]));
            }
            mutable.omitted.add('requestBody');mutable.fields.delete('requestBody');
            const responses=mutable.fields.get('responses'),produces=new Set<string>();
            if(responses?.kind==='captured'||responses?.kind==='mapping')for(const response of responses.fields?.values()??[]){
                const declaration=restrictedDeclarations.get(response);if(declaration?.input.kind==='media')for(const media of declaration.input.owner.media)produces.add(media.occurrence.mediaType);
            }
            if(produces.size)mutable.fields.set('produces',value([...produces]));
        }
    }
    for(const node of new Set([...nativeCreated.keys()].filter((node):node is MutableCaptured=>node.kind==='captured'&&node.context!==undefined&&node.scope!==undefined)))applyNativeEffects(node);
    for(const item of newer.history){const owner=item.context.scope(item.source.resource,item.source.pointer);retain(item.context,owner,item.source.pointer);}
    for(const output of encodingOutputs)for(const location of output.history)retain(output.context,output.scope,location.pointer);
    await completeSchemas();
    if(captured?.directionDefaults&&target==='3.2'){
        const views=new Map<ReferenceGraph,{scope:GraphScope;subject:Subject}[]>(),seen=new Set<string>();
        for(const node of schemas.values())if(node.kind==='captured'&&node.context&&node.scope?.family==='3.0'&&node.view){
            const raw=node.document.dataNode(node.pointer)?.value;
            if(typeof raw?.discriminator?.propertyName!=='string'||node.context.referenceObject(raw,node.scope))continue;
            const id=JSON.stringify([key(node.context,node.scope),node.view.subject]);if(seen.has(id))continue;seen.add(id);
            const selected=views.get(node.context)??[];selected.push({scope:node.scope,subject:node.view.subject});views.set(node.context,selected);
        }
        const defaults=new Map<string,MigrationDefaultMapping>();
        for(const [context,selected]of views)for(const choice of await captured.directionDefaults(context,{selected,applies:(scope,name,subject)=>{
            const requirement=requirementsByScope.get(key(context,scope));
            if(requirement?.flags.active===false)return false;
            const indices=requirement?.required?.[subject];
            return indices===undefined||indices.some(index=>requirement!.flags.required?.[index]===name);
        }}))defaults.set(JSON.stringify([key(choice.graph,choice.owner),choice.subject]),choice);
        for(const [node,input]of nativeCreated){
            const choice=defaults.get(JSON.stringify([key(input.context,input.scope),input.subject]));if(!choice||node.kind!=='captured')continue;
            if(node.document.dataNode(choice.field.pointer))retain(input.context,input.scope,choice.field.pointer);
            (node.fields as Map<string,MigrationOutputOccurrence>).set('defaultMapping',migrationAddressOccurrence(schemaUse(input.context,choice.target,input.subject,input.use,input.path)));
        }
        await completeSchemas();
    }
    // Declarations without an entered root still have resource/anchor
    // obligations. They become passive frames; their original assertions stay
    // opaque and are not activated merely by native delivery.
    for(const context of contexts)for(const resource of resourceViews.get(context)!.values()){
        const representative=resource.boundary??resource.members[0];if(representative)frameFor(context,representative);
    }
    for(const frame of frames.values()){
        if(frame.resource.boundary&&selectedScopes.get(frame.context)!.has(frame.resource.boundary))schema(frame.context,frame.resource.boundary);
        for(const anchor of new Set([...frame.resource.anchors.values(),...frame.resource.dynamicAnchors.values()])){
            schema(frame.context,anchor);
        }
        await completeSchemas();
    }
    for(const frame of frames.values()){
        if(frame.members.size){
            const fields=(frame.node.kind==='captured'||frame.node.kind==='mapping'?frame.node.fields:undefined) as Map<string,MigrationOutputOccurrence>|undefined;
            if(!fields)throw new SourceError('migration.output.resource','A resource declaration has no Schema membership');
            const existing=fields.get('$defs'),definitions=existing?.kind==='mapping'||existing?.kind==='captured'?existing.fields as Map<string,MigrationOutputOccurrence>:new Map<string,MigrationOutputOccurrence>();
            if(existing&&existing.kind!=='mapping'&&existing.kind!=='captured')throw new SourceError('migration.output.resource','A generated Schema namespace conflicts with captured resource membership');
            for(const [stem,member]of frame.members){let name=stem,index=0;while(definitions.has(name)||existing?.kind==='captured'&&existing.document.dataNode(existing.pointer+'/'+escape(name)))name=stem+'_'+(++index);definitions.set(name,member);}fields.set('$defs',existing??mapping(definitions));
        }
    }
    for(const node of nativeCreated.keys())if(node.kind==='captured')applyNativeEffects(node as MutableCaptured);
    const frameRoots:MigrationOutputRoot[]=[];
    const rootByContext=new Map(nativeRoots.map(fact=>[fact.context,roots.find(root=>root.source.id===fact.scope.resource&&root.resource===undefined)!]));
    const nativeNamespace=(context:ReferenceGraph,group:string,create=true):Map<string,MigrationOutputOccurrence>|undefined=>{
        const root=rootByContext.get(context)?.occurrence;if(root?.kind!=='captured')return;
        const rootFields=root.fields as Map<string,MigrationOutputOccurrence>;
        if(target==='2.0'){
            const name=group==='schemas'?'definitions':group==='requestBodies'?'parameters':group==='securitySchemes'?'securityDefinitions':group;
            let container=rootFields.get(name);if(!container){if(!create)return;container=mapping([]);rootFields.set(name,container);}
            return container.kind==='captured'||container.kind==='mapping'?container.fields as Map<string,MigrationOutputOccurrence>:undefined;
        }
        let components=rootFields.get('components');
        if(!components){if(!create)return;components=mapping([]);rootFields.set('components',components);}
        const componentFields=components.kind==='mapping'||components.kind==='captured'?components.fields as Map<string,MigrationOutputOccurrence>:undefined;
        if(!componentFields)throw new SourceError('migration.output.container','A native components namespace is not a mapping');
        let container=componentFields.get(group);
        if(!container){if(!create)return;container=mapping([]);componentFields.set(group,container);}
        const fields=container.kind==='mapping'||container.kind==='captured'?container.fields as Map<string,MigrationOutputOccurrence>:undefined;
        if(!fields)throw new SourceError('migration.output.container','A native reusable namespace is not a mapping');
        return fields;
    };
    if(target==='2.0'){
        const domains=[...new Set(nativeRoots.map(root=>root.scope.family))].filter(family=>family!=='2.0')
            .flatMap(family=>migrationServerDomains(primary,family,issue,contexts));
        const choiceKey=(context:ReferenceGraph,operation:{source:{resource:string;pointer:string};method?:string;pathItem?:{resource:string;pointer:string}})=>
            JSON.stringify([context.root,operation.source.resource,operation.source.pointer,operation.method,operation.pathItem?.resource,operation.pathItem?.pointer]);
        const choices=new Map<string,readonly string[]>(),programs=new Map<string,{schemes:readonly string[];uniform:boolean}>();
        for(const domain of domains){
            const root=rootByContext.get(domain.graph)?.occurrence;if(root?.kind!=='captured')continue;
            const fields=root.fields as Map<string,MigrationOutputOccurrence>,omitted=root.omitted as Set<string>;
            fields.set('basePath',value(domain.basePath));
            for(const [name,selected]of [['host',domain.host],['schemes',domain.schemes]] as const){
                if(selected.length){fields.set(name,value(selected));omitted.delete(name);}else{fields.delete(name);omitted.add(name);}
            }
            for(const scope of domain.retainedServers)retain(domain.graph,scope);
            for(const {use,schemes}of domain.operations){
                choices.set(choiceKey(domain.graph,use),schemes);
                const id=key(domain.graph,use.source),prior=programs.get(id);
                if(prior)prior.uniform&&=JSON.stringify(prior.schemes)===JSON.stringify(schemes);
                else programs.set(id,{schemes,uniform:true});
            }
        }
        for(const [node,input]of nativeCreated)if(node.kind==='captured'&&['operation','path-item'].includes(input.scope.kind)&&input.scope.family!=='2.0'){
            const mutable=node as MutableCaptured;mutable.omitted.add('servers');mutable.fields.delete('servers');
            const program=programs.get(key(input.context,input.scope));
            if(input.scope.kind==='operation'&&program?.uniform){
                if(program.schemes.length)mutable.fields.set('schemes',value(program.schemes));
                else {mutable.fields.delete('schemes');mutable.omitted.add('schemes');}
            }
        }
        let routeWork=0;
        const copyEnvelope=(node:MigrationOutputOccurrence,root=false,depth=0):MigrationOutputOccurrence=>{
            if(++routeWork>2000000||depth>128)throw new SourceError('limit.migration.routes','Route membership exceeds its bounded native occurrences');
            const kind=node.nativeKind??(node.kind==='captured'&&node.pointer===node.scope?.pointer?node.scope.kind:undefined);
            if(!root&&kind&&['schema','parameter','response','path-item'].includes(kind))return migrationReferenceOccurrence(node);
            const copy=(child:MigrationOutputOccurrence)=>copyEnvelope(child,false,depth+1);
            const result:MigrationOutputOccurrence=node.kind==='mapping'?{...node,fields:new Map([...node.fields].map(([name,child])=>[name,copy(child)]))}:
                node.kind==='array'?{...node,members:node.members.map(copy)}:node.kind==='captured'?{...node,
                    ...(node.fields?{fields:new Map([...node.fields].map(([name,child])=>[name,copy(child)]))}:{}),
                    ...(node.omitted?{omitted:new Set(node.omitted)}:{}),
                    ...(node.members?{members:node.members.map(copy)}:{})}:{...node};
            const input=nativeCreated.get(node);if(input)nativeCreated.set(result,input);return result;
        };
        const operation=(context:ReferenceGraph,use:OperationOccurrence,inherited:readonly GraphScope[]):MigrationOutputOccurrence=>{
            const scope=context.scopeAs(use.source.resource,use.source.pointer,'operation')!,base=native(context,scope),program=programs.get(key(context,scope));
            if(!inherited.length&&program?.uniform)return base;
            const result=copyEnvelope(base,true);
            if(result.kind!=='captured')throw new SourceError('migration.output.operation','A routed Operation has no captured native members');
            const fields=result.fields as Map<string,MigrationOutputOccurrence>,omitted=result.omitted as Set<string>,schemes=choices.get(choiceKey(context,use));
            if(schemes){if(schemes.length){fields.set('schemes',value(schemes));omitted.delete('schemes');}else{fields.delete('schemes');omitted.add('schemes');}}
            if(inherited.length){
                const previous=fields.get('parameters'),members=previous?.kind==='array'?previous.members:previous?.kind==='captured'?previous.members??[]:[];
                fields.set('parameters',array([...inherited.flatMap(scope=>parameterUses(context,scope)).map(member=>migrationReferenceOccurrence(member)),...members]));
            }
            return result;
        };
        const pathOperations=new Map<string,OperationOccurrence[]>();
        for(const domain of domains)for(const use of domain.graph.operations())if(use.role==='operation'){
            const id=JSON.stringify([domain.graph.root,use.pathItem.resource,use.pathItem.pointer]),values=pathOperations.get(id)??[];values.push(use);pathOperations.set(id,values);
        }
        const pathItem=(context:ReferenceGraph,scope:GraphScope):MigrationOutputOccurrence=>{
            const base=native(context,scope),uses=pathOperations.get(JSON.stringify([context.root,scope.resource,scope.pointer]));
            if(!uses?.length)return base;
            const planned=uses.map(use=>({use,occurrence:operation(context,use,[])}));
            const bind=(node:MigrationOutputOccurrence,depth=0):MigrationOutputOccurrence=>{
                if(++routeWork>2000000||depth>128)throw new SourceError('limit.migration.routes','Path Item reference membership exceeds its bounded native occurrences');
                if(node.kind!=='captured')return node;
                const fields=new Map(node.fields);let changed=false;
                for(const {use,occurrence}of planned){
                    const input=fields.get(use.method),original=input&&nativeCreated.get(input)?.scope;
                    if(original?.resource===use.source.resource&&original.pointer===use.source.pointer&&input!==occurrence){fields.set(use.method,occurrence);changed=true;}
                }
                const reference=fields.get('$ref');
                if(reference?.kind==='address'||reference?.kind==='reference'){
                    const target=bind(reference.target,depth+1);if(target!==reference.target){fields.set('$ref',{...reference,target});changed=true;}
                }
                if(!changed)return node;
                const result=copyEnvelope(node,true) as MutableCaptured;
                for(const [name,member]of fields)if(member!==node.fields?.get(name))result.fields.set(name,member);
                return result;
            };
            return bind(base);
        };
        for(const output of compileMigrationServerRoutes(domains,issue,{native:(context,scope)=>scope.kind==='path-item'?pathItem(context,scope):native(context,scope),operation})){
            const root=rootByContext.get(output.context)?.occurrence;if(root?.kind==='captured')(root.fields as Map<string,MigrationOutputOccurrence>).set('paths',output.paths);
            for(const scope of output.preserved)nativePreserved.add(native(output.context,scope));
            serverRouteApplications.push(...output.applications);
        }
    }
    if(target==='2.0')for(const map of swaggerSecurity.maps){
        const container=mutable(map.context,map.scope),names=new Set(securityFlowDefinitions.filter(definition=>definition.context===map.context).map(definition=>definition.name));
        for(const name of container.document.dataNode(container.pointer)!.children.keys())if(!name.startsWith('x-')&&!names.has(name))container.omitted.add(name);
        const root=rootByContext.get(map.context)?.occurrence;if(root?.kind==='captured')(root.fields as Map<string,MigrationOutputOccurrence>).set('securityDefinitions',container);
    }
    for(const definition of securityFlowDefinitions){const fields=nativeNamespace(definition.context,'securitySchemes')!;fields.set(definition.name,definition.occurrence);}
    for(const definition of securityBindings.definitions){
        const fields=nativeNamespace(definition.context,'securitySchemes');if(!fields)throw new SourceError('migration.output.security','A captured security binding has no final entry namespace');
        fields.set(definition.name,definition.occurrence);
    }
    if(target==='2.0'){
        const documented=new Set<string>();
        for(const [node,input]of nativeCreated)if(node.kind==='captured'&&input.scope.kind==='path-item'&&input.scope.family!=='2.0'){
            const mutable=node as MutableCaptured;for(const name of ['summary','description']){mutable.omitted.add(name);mutable.fields.delete(name);}
            const id=key(input.context,input.scope);if(documented.has(id))continue;documented.add(id);
            const document=input.context.docs.get(input.scope.resource)!,raw=document.dataNode(input.scope.pointer)!.value;
            if(input.context.referenceObject(raw,input.scope)&&!modernFamily(input.scope.family))continue;
            const metadata=new Map<string,MigrationOutputOccurrence>();
            for(const [from,to]of [['summary','title'],['description','description']] as const)if(document.dataNode(input.scope.pointer+'/'+from))metadata.set(to,capturedField(input.context,input.scope,input.scope.pointer+'/'+from));
            if(!metadata.size)continue;
            const fields=nativeNamespace(input.context,'responses')!,stem='_migrated_path_item_docs_'+digest(scopeIdentity(input.scope));let name=stem,index=0;while(fields.has(name))name=stem+'_'+(++index);
            fields.set(name,mapping([['description',value('')],['schema',{...mapping(metadata),nativeKind:'schema'}]]));
        }
    }
    if(target!=='3.2'&&target!=='2.0')for(const context of contexts)for(const scope of context.entryScopes())if(scope.kind==='media'&&/^\/components\/mediaTypes\/[^/]+$/.test(scope.pointer)&&!inventory.get(context)!.some(use=>use.chain.includes(scope))){
        const output=compileMigrationMediaEnvelope(context,{inactive:true,definition:scope},{native:terminal=>nativeCaptured(context,terminal) as Extract<MigrationOutputOccurrence,{kind:'captured'|'mapping'}>});
        mediaDeclarations.push(output);
        for(const field of output.history)retain(context,context.scopeAs(field.source.resource,field.source.pointer,'media')!,field.source.pointer);
        const fields=nativeNamespace(context,'responses');if(!fields)throw new SourceError('migration.output.media','A reusable Media Type has no final Response content namespace');
        const stem='_migrated_media_'+digest(scopeIdentity(scope));let name=stem,index=0;while(fields.has(name))name=stem+'_'+(++index);
        fields.set(name,mapping([['description',value('')],['content',mapping([['application/octet-stream',output.occurrence]])]]));
    }
    if(target!=='2.0')for(const holder of newerPathItems){
        const fields=nativeNamespace(holder.context,'callbacks');if(!fields)throw new SourceError('migration.output.path-item','A reusable Path Item has no final Callback namespace');
        const stem='_migrated_path_item_'+digest(scopeIdentity(holder.scope));let name=stem,index=0;while(fields.has(name))name=stem+'_'+(++index);fields.set(name,holder.callback);
    }
    const contained=new Set<MigrationOutputOccurrence>();
    const collect=(node:MigrationOutputOccurrence)=>{
        const fields=node.kind==='captured'?node.members??[...node.fields??[]].filter(([name])=>!node.omitted?.has(name)).map(([,child])=>child):node.kind==='mapping'?[...node.fields.values()]:node.kind==='array'?node.members:[];
        for(const child of fields){if(contained.has(child))continue;contained.add(child);collect(child);}
    };
    for(const root of roots)collect(root.occurrence);
    for(const frame of frames.values())collect(frame.node);
    const resourceMembers=new Map<string,MigrationOutputOccurrence>();
    for(const frame of frames.values()){
        // Unversioned source documents retain their exact data representation.
        // Their converted Schema program is a distinct resource, so it must
        // not redeclare the original data document's authored identities.
        if(!frame.context.specifications.has(frame.document.id)){
            const resource=newResource('schema-resource',frameKey(frame.context,frame.scope),frame.document);
            frame.outputResource=resource;frameRoots.push({source:frame.document,resource,occurrence:frame.node});continue;
        }
        // A cross-resource dependency must be discoverable from the delivered
        // file map before its native containing document has been opened.
        // Its declared resource identity therefore belongs at that file root.
        if([...frame.node.namespaces??[]].some(namespace=>fixedTargets.has(JSON.stringify([namespace,schemaResourceContextIdentity(programScope(frame.context,frame.scope))])))){
            const resource=newResource('schema-resource',frameKey(frame.context,frame.scope),frame.document);
            frameRoots.push({source:frame.document,resource,occurrence:frame.node});continue;
        }
        if(contained.has(frame.node)){
            // An embedded resource inherits the delivered document's default.
            // Only an authored dialect needs a new local declaration here.
            if(authoredSchemaDialect(frame.context,frame.scope)===undefined)
                ((frame.node as Extract<MigrationOutputOccurrence,{kind:'mapping'|'captured'}>).fields as Map<string,MigrationOutputOccurrence>).delete('$schema');
            continue;
        }
        if(frame.resource.members.some(member=>varying.has(useIdentity(member)))&&!frame.document.dataNode(frame.pointer+'/$id')){
            const resource=newResource('schema-resource',[frame.context.root,frame.resource.identity],frame.document);
            frameRoots.push({source:frame.document,resource,occurrence:frame.node});continue;
        }
        const stem='resource_'+digest(frame.resource.identity);let name=stem,index=0;
        while(resourceMembers.has(name))name=stem+'_'+(++index);resourceMembers.set(name,frame.node);
    }
    if(resourceMembers.size){
        const resource=newResource('schema-resources',[primary.root,target],registrySource);
        frameRoots.push({source:registrySource,resource,occurrence:{...mapping([
            ['$schema',value(defaultSchemaDialect(target as '3.1'|'3.2'))],['$defs',mapping(resourceMembers)],
        ]),nativeKind:'schema'}});
    }
    roots.push(...frameRoots);
    for(const [doc,fields]of history)roots.push({source:doc,resource:newResource('history',doc.id,doc),occurrence:mapping(fields)});
    for(const [resource,doc]of resources)if(!deliveredDocuments.has(resource))roots.push({source:doc,occurrence:capturedMigrationOccurrence(doc,'',{opaque:true})});
    const referenceUse=migrationReferenceOccurrence;
    const placements=new Set<MigrationOutputOccurrence>();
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
        const publicMember=(name:string)=>name==='components'||target==='2.0'&&parent.kind==='captured'&&parent.scope?.kind==='root'&&['definitions','parameters','responses','securityDefinitions'].includes(name);
        fields.sort(([a],[b])=>Number(publicMember(b))-Number(publicMember(a)));
        for(const [name,member]of fields){
            const at=path+'/'+escape(name);
            if(placements.has(member)){replaceMember(parent,name,referenceUse(member));continue;}
            placements.add(member);selectMembers(member,at);
        }
    };
    for(const root of roots)placements.add(root.occurrence);
    // A declared Schema resource owns its programs before native members
    // become aliases. A logical resource must not point back through a fixed
    // physical destination that stops existing when the outputs are moved.
    for(const frame of frames.values())selectMembers(frame.node,'');
    for(const root of [...frameRoots,...roots.filter(root=>!frameRoots.includes(root))])selectMembers(root.occurrence,'');
    const inline=new Set<MigrationOutputOccurrence>(),pending:MigrationOutputOccurrence[]=[];
    const walk=(occurrence:MigrationOutputOccurrence)=>{
        if(inline.has(occurrence))return;inline.add(occurrence);
        if(occurrence.kind==='reference'||occurrence.kind==='address'){pending.push(occurrence.target);return;}
        if(occurrence.kind==='mapping')for(const child of occurrence.fields.values())walk(child);
        else if(occurrence.kind==='array')for(const child of occurrence.members)walk(child);
        else if(occurrence.kind==='captured'){
            for(const name of occurrence.names?.values()??[])if(typeof name!=='string')pending.push(name.target);
            if(occurrence.members)for(const child of occurrence.members)walk(child);
            else for(const [name,child]of occurrence.fields??[])if(!occurrence.omitted?.has(name))walk(child);
        }
    };
    for(const root of roots)walk(root.occurrence);
    for(const output of parameterMembers.values())pending.push(...output.members);
    pending.push(...independentHeaders,...nativePreserved);
    for(const declaration of restrictedDeclarations.values()){
        if(declaration.output?.kind==='form')pending.push(...declaration.output.output.parameters);
        else if(declaration.output?.kind==='media'&&declaration.scope.kind==='request-body')pending.push(declaration.node);
    }
    // An addressed native child keeps its real containing declaration. For
    // example an operationRef cannot turn a Path Item method into a $ref.
    // Discover the existing reference closure before choosing detached roots.
    const referencedMembers=new Set<MigrationOutputOccurrence>(),discovered=new Set<MigrationOutputOccurrence>();
    for(let index=0;index<pending.length;index++){
        const work=[pending[index]];
        while(work.length){
            const node=work.pop()!;if(discovered.has(node))continue;discovered.add(node);
            if(discovered.size>400000)throw new SourceError('limit.migration.output','Final conversion placement exceeds its bounded work');
            if(node.kind==='reference'||node.kind==='address'){pending.push(node.target);continue;}
            if(node.kind==='captured')for(const name of node.names?.values()??[])if(typeof name!=='string')pending.push(name.target);
            const members=node.kind==='mapping'?[...node.fields.values()]:node.kind==='array'?node.members:
                node.kind==='captured'?node.members??[...node.fields??[]].filter(([name])=>!node.omitted?.has(name)).map(([,member])=>member):[];
            for(const member of members){referencedMembers.add(member);work.push(member);}
        }
    }
    for(let index=0;index<pending.length;index++){
        const occurrence=pending[index];if(inline.has(occurrence)||referencedMembers.has(occurrence))continue;placements.add(occurrence);
        if(occurrence.nativeKind==='schema'){
            // Preserved programs need real native containment. Response
            // declarations carry no executable route and introduce no
            // implicit discriminator model names.
            if(target==='2.0'||nativePreserved.has(occurrence)){
                for(const context of contexts)if(occurrence.namespaces?.has(context.root)){
                    const fields=nativeNamespace(context,'responses')!,stem='_migrated_schema_'+digest([context.root,index]);let name=stem,suffix=0;
                    while(fields.has(name))name=stem+'_'+(++suffix);
                    const member=inline.has(occurrence)?referenceUse(occurrence):occurrence,
                        holder=mapping([['description',value('')],target==='2.0'?['schema',member]:['content',mapping([['application/json',mapping([['schema',member]])]])]]);
                    fields.set(name,holder);selectMembers(member,(target==='2.0'?'/responses/':'/components/responses/')+escape(name)+(target==='2.0'?'/schema':'/content/application~1json/schema'));walk(holder);
                }
            }else{
                // Keep assertion variants outside the authored model table.
                registryMembers.push(occurrence);selectMembers(occurrence,'/allOf/'+(registryMembers.length-1));walk(occurrence);
            }
            continue;
        }
        const input=nativeCreated.get(occurrence);if(!input)throw new SourceError('migration.output.placement','A generated reference has no planned final native membership');
        const root=roots.find(root=>root.source.id===input.context.root&&root.resource===undefined)?.occurrence;
        if(target==='2.0'&&input.scope.kind==='header'&&root?.kind==='captured'){
            const fields=nativeNamespace(input.context,'responses')!,stem='_migrated_header_'+digest(scopeIdentity(input.scope));let name=stem,index=0;while(fields.has(name))name=stem+'_'+(++index);
            const holder=mapping([['description',value('')],['headers',mapping([['Value',occurrence]])]]);fields.set(name,holder);
            selectMembers(occurrence,'/responses/'+escape(name)+'/headers/Value');walk(holder);continue;
        }
        const group=target==='2.0'&&input.scope.kind==='request-body'?'parameters':input.scope.kind==='parameter'&&bodyParameters.has(key(input.context,input.scope))?'requestBodies':
            input.scope.kind==='response'?'responses':input.scope.kind==='parameter'?'parameters':input.scope.kind==='header'?'headers':input.scope.kind==='security'?'securitySchemes':undefined;
        const fields=group?nativeNamespace(input.context,group):undefined;
        if(root?.kind==='captured'&&group&&fields){
            const stem='_migrated_'+group+'_'+digest([input.context.root,key(input.context,input.scope),index]);let name=stem,suffix=0;
            while(fields.has(name))name=stem+'_'+(++suffix);
            fields.set(name,occurrence);selectMembers(occurrence,'/components/'+escape(group)+'/'+escape(name));walk(occurrence);
        }else{
            const resource=newResource('object',[input.context.root,key(input.context,input.scope),index],input.context.docs.get(input.scope.resource)!);
            roots.push({source:input.context.docs.get(input.scope.resource)!,resource,occurrence:occurrence});selectMembers(occurrence,'');walk(occurrence);
        }
    }
    if(registryMembers.length){
        const resource=newResource('schemas',[primary.root,target],registrySource),fields=new Map<string,MigrationOutputOccurrence>([['allOf',array(registryMembers)]]);
        if(modernFamily(target))fields.set('$schema',value(defaultSchemaDialect(target as '3.1'|'3.2')));
        roots.push({source:registrySource,resource,occurrence:mapping(fields)});
    }
    // Only documentation which actually lost its rendered native field
    // needs another representation. It keeps the captured field's own URI
    // context and does not claim the original object's semantic identity.
    for(const missing of missingMigrationMarkdown(captured?.markdown??[],roots.map(root=>root.occurrence),target)){
        const context=contexts.find(context=>context.root===missing.namespace)!;
        const node={...mapping([['description',capturedField(context,missing.scope,missing.original.pointer)]]),nativeKind:'schema',namespaces:new Set([context.root])};
        const fields=nativeNamespace(context,'schemas');
        if(fields){const stem='_migrated_documentation_'+digest([scopeIdentity(missing.scope),missing.original.pointer]);let name=stem,index=0;while(fields.has(name))name=stem+'_'+(++index);fields.set(name,node);}
        else{const doc=context.docs.get(missing.original.resource)!,resource=newResource('documentation',[context.root,missing.original],doc);roots.push({source:doc,resource,occurrence:node});}
    }
    // Literal operands have a delivery obligation, not an asserting owner.
    // Match the source views of actual delivered occurrences. Only missing
    // operands get an opaque captured field; proof-only Schema candidates do
    // not become unused components.
    type PayloadNeed={source:ReturnType<typeof migrationPayloads>[number];covered:boolean};
    const payloads:PayloadNeed[]=migrationPayloads(primary).map(source=>({source,covered:false})),payloadsAt=new Map<string,PayloadNeed[]>();
    for(const need of payloads)for(let pointer=need.source.pointer;;pointer=pointer.slice(0,pointer.lastIndexOf('/'))){
        const id=JSON.stringify([need.source.resource,pointer]),values=payloadsAt.get(id)??[];values.push(need);payloadsAt.set(id,values);if(!pointer)break;
    }
    const checkedPayloads=new Set<MigrationOutputOccurrence>();
    const coverPayloads=(node:MigrationOutputOccurrence)=>{
        if(checkedPayloads.has(node))return;checkedPayloads.add(node);
        for(const view of migrationOccurrenceSources(node).flatMap(correspondingSources))for(const need of payloadsAt.get(JSON.stringify([view.document.id,view.pointer]))??[])
            if(migrationOccurrenceSourceTail(view,need.source)!==undefined)need.covered=true;
        const members=node.kind==='mapping'?[...node.fields.values()]:node.kind==='array'?node.members:node.kind==='captured'?node.members??[...node.fields??[]].filter(([name])=>!node.omitted?.has(name)).map(([,member])=>member):[];
        for(const member of members)coverPayloads(member);
    };
    for(const root of roots)coverPayloads(root.occurrence);
    const newHistory=new Map<SourceDocument,Map<string,MigrationOutputOccurrence>>();
    for(const need of payloads)if(!need.covered){
        const doc=primary.docs.get(need.source.resource)!,fields=newHistory.get(doc)??new Map<string,MigrationOutputOccurrence>();
        fields.set('_migrated_payload_'+digest(need.source.pointer),capturedMigrationOccurrence(doc,need.source.pointer,{opaque:true}));newHistory.set(doc,fields);
    }
    for(const [doc,fields]of newHistory)roots.push({source:doc,resource:newResource('payloads',doc.id,doc),occurrence:mapping(fields)});
    const paths=new Map<string,string>(),declaredAddresses=new Set([...contexts.flatMap(context=>[...context.identities.keys()]),...captured.examples.packets().flatMap(resource=>[resource.id,...(resource.aliases??[]).map(alias=>resolveUri(alias,resource.id).href)])]),occupiedPaths=new Set<string>();
    for(const root of roots){
        const id=root.resource??root.source.id,stem=id===primary.root?'openapi':nativeRoots.some(native=>native.scope.resource===id)?'openapi-'+digest(id):'resources/'+digest(id);
        let path=stem+'.'+root.source.format,index=0;
        while(occupiedPaths.has(path)||destination&&declaredAddresses.has(new URL(path,destination).href))path=stem+'-'+(++index)+'.'+root.source.format;
        occupiedPaths.add(path);paths.set(id,path);
    }
    const identifiers=new Map([...paths].map(([id,path])=>[id,destination?new URL(path,destination).href:id]));
    for(const frame of frames.values())if(frame.outputResource){
        const fields=(frame.node as Extract<MigrationOutputOccurrence,{kind:'mapping'|'captured'}>).fields as Map<string,MigrationOutputOccurrence>;
        fields.set('$id',value(identifiers.get(frame.outputResource)!,frame.document.dataNode(frame.pointer+'/$id')?source(frame.context,frame.scope,frame.pointer+'/$id'):undefined));
    }
    const securityNames=new Set(captured?.securityNames),securitySpellings=new Map<string,string>();
    for(const context of contexts){
        for(const reference of context.entryReferences())if(reference.connection==='security')securityNames.add(reference.value);
        const fields=nativeNamespace(context,'securitySchemes',false);for(const name of fields?.keys()??[])securityNames.add(name);
    }
    const emitted=layoutMigrationOccurrences(roots,(target,from,keyword,_target,source,retrieval)=>{
        const binding=source.kind==='address'?source.binding:undefined,excluded=binding===undefined?undefined:new Set([...securityNames,...[...securitySpellings].filter(([,owner])=>owner!==binding).map(([name])=>name)]);
        excluded?.delete(binding!);
        // An unfixed native owner must retrieve the delivered file before
        // references can use identities declared inside that file, including
        // an identity declared at its root. Fixed
        // Schema bases keep their original resource transition; a named
        // dynamic reference must also retain its actual initial resource.
        const located=keyword==='$ref'&&(target.resource!==retrieval.target.resource||target.pointer!==retrieval.target.pointer)&&
            retrieval.source.resource!==retrieval.target.resource&&from.resource===retrieval.source.resource?retrieval.target:target;
        const address=located===target&&('anchor'in source)&&source.anchor?encodeURIComponent(source.anchor):encodeURI(located.pointer).replaceAll('#','%23').replaceAll('?','%3F');
        const value=migrationReferenceAddress(located.resource,from.resource,'#'+address,excluded);
        if(binding!==undefined)securitySpellings.set(value,binding);return value;
    },{},identifiers,target,(view,namespaces)=>{
        if(view.opaque||!view.context||!view.scope)return [];
        const original=view.scope,program=programIdentity(view.context,original);
        const qualified=contexts.flatMap(context=>{
            if(context===view.context||!namespaces.has(context.root))return [];
            const scope=context.scopeAs(original.resource,original.pointer,original.kind);
            if(!scope||!selectedScopes.get(context)!.has(scope)||programIdentity(context,scope)!==program)return [];
            if(original.kind==='schema'?varying.has(useIdentity(original)):!equivalentSchemas.has(key(context,scope)))return [];
            return [{...view,context,scope}];
        });
        return [...correspondingSources(view).slice(1),...qualified.flatMap(correspondingSources)];
    });
    const parameterGroups=[...parameterMembers].filter(([,output])=>output.members.every(emitted.placed)).map(([fact,output])=>({context:fact.context,scope:fact.scope,outputs:output.members.map(member=>emitted.location(member))}));
    for(const record of parameterReplacements){
        if(!record.members.every(emitted.placed))continue;
        const scope=record.context.referenceOwner(record.reference)!;
        if(!parameterGroups.some(group=>group.context===record.context&&group.scope===scope))parameterGroups.push({context:record.context,scope,outputs:record.members.map(member=>emitted.location(member))});
    }
    const connectionSubstitutions:MigrationConnectionSubstitution[]=[
        ...serverRouteApplications.filter(application=>application.occurrences.every(emitted.placed)).flatMap(application=>application.chain.slice(0,-1).map(scope=>({
            kind:'server-route-application' as const,context:application.context,reference:application.context.referenceAs(scope.resource,scope.pointer,'$ref','path-item')!,
            application,outputs:application.occurrences.map(emitted.location),
        }))),
        ...mediaEnvelopes.filter(output=>emitted.placed(output.occurrence)).flatMap(output=>output.inlinedReferences.map(record=>({kind:'media-envelope' as const,context:record.context,reference:record.reference,occurrence:record.occurrence,outputs:[emitted.location(output.occurrence)]}))),
        ...mediaDeclarations.filter(output=>emitted.placed(output.occurrence)).flatMap(output=>output.declarationReferences.map(record=>({kind:'media-declaration' as const,context:record.context,reference:record.reference,declaration:record.declaration,chain:record.chain,outputs:[emitted.location(output.occurrence)]}))),
        ...parameterReplacements.filter(record=>record.members.every(emitted.placed)).map(record=>({kind:'parameter-serialization' as const,context:record.context,reference:record.reference,fact:record.fact,outputs:record.members.map(member=>emitted.location(member))})),
        ...[...parameterMembers].filter(([,output])=>output.members.every(emitted.placed)).flatMap(([fact,output])=>{
            const outputs=output.members.map(member=>emitted.location(member)),records:MigrationConnectionSubstitution[]=[];
            const reference=fact.schema&&fact.context.referenceAs(fact.schema.resource,fact.schema.pointer,'$ref','schema');
            if(reference?.resolution==='resolved')records.push({kind:'parameter-application',context:fact.context,reference,fact,outputs});
            for(const media of mediaByOwner.get(key(fact.context,fact.scope))??[])for(const scope of media.chain.slice(0,-1)){
                const reference=fact.context.referenceAs(scope.resource,scope.pointer,'$ref','media');
                if(reference?.resolution==='resolved')records.push({kind:'parameter-application',context:fact.context,reference,fact,occurrence:media,outputs});
            }
            return records;
        }),
        ...newer.effects.flatMap(effect=>{
            const certificate=effect.named?.certificate,schema=effect.fields.get('schema');
            if(!certificate||effect.named!.qualifiedTarget!==target||!schema||!emitted.placed(schema))return [];
            const scopes=new Set([certificate.schema,certificate.item,...certificate.roots].filter((scope):scope is GraphScope=>scope!==undefined));
            for(const root of certificate.roots){
                const item=effect.context.scopeAs(root.resource,root.pointer+'/items','schema');if(item)scopes.add(item);
                for(const index of effect.context.docs.get(root.resource)!.dataNode(root.pointer+'/prefixItems')?.children.keys()??[]){
                    const scope=effect.context.scopeAs(root.resource,root.pointer+'/prefixItems/'+index,'schema');if(scope)scopes.add(scope);
                }
            }
            return [...scopes].flatMap(scope=>(referencesByScope.get(key(effect.context,scope))??[]).filter(fact=>fact.reference.keyword==='$ref'&&fact.reference.resolution==='resolved').map(fact=>({
                kind:'named-multipart-application' as const,context:effect.context,reference:fact.reference,effect,outputs:[emitted.location(schema)],
            })));
        }),
        ...securityFlowDefinitions.filter(definition=>emitted.placed(definition.occurrence)).flatMap(definition=>definition.inlinedReferences.map(edge=>({kind:'security-flow' as const,context:edge.context,reference:edge.reference,definition,outputs:[emitted.location(definition.occurrence)]}))),
        ...[...restrictedDeclarations.values()].flatMap(declaration=>{
            const output=declaration.output;if(!output?.output.replacement)return [];
            const replacement=output.output.replacement,members=output.kind==='form'?output.output.parameters:[declaration.node];
            if(!members.every(emitted.placed))return [];
            const outputs=members.map(member=>emitted.location(member)),records:MigrationConnectionSubstitution[]=[];
            for(const edge of output.output.inlinedReferences??[])records.push({kind:'native-declaration',context:edge.context,reference:edge.reference,replacement,outputs});
            const media=declaration.input.kind==='media'?declaration.input.owner.media.map(media=>media.occurrence):mediaByOwner.get(key(declaration.context,replacement.scope))??[];
            for(const occurrence of media)for(const scope of occurrence.chain.slice(0,-1)){
                const reference=declaration.context.referenceAs(scope.resource,scope.pointer,'$ref','media');
                if(reference?.resolution==='resolved')records.push({kind:'native-declaration',context:declaration.context,reference,replacement,occurrence,outputs});
            }
            return records;
        }),
        ...securityBindings.aliases.flatMap(alias=>{
            const delivered=[...(inline.has(alias.occurrence)?[alias.occurrence]:[]),...securityBindings.definitions.filter(definition=>definition.context===alias.context&&definition.sourceScope===alias.scope&&emitted.placed(definition.occurrence)).map(definition=>definition.occurrence)];
            return delivered.length?alias.inlinedReferences.map(record=>({kind:'security-definition' as const,...record,outputs:delivered.map(occurrence=>emitted.location(occurrence))})):[];
        }),
    ];
    const inlineExamples:MigrationInlineExampleTarget[]=[],literalProofs:MigrationInlineExampleProof[]=[];
    for(const declaration of restrictedDeclarations.values())if(declaration.output?.kind==='media'){
        for(const record of declaration.output.output.inlined)if(emitted.placed(record.occurrence))inlineExamples.push({source:record.source,namespace:record.namespace,location:emitted.location(record.occurrence),media:record.media});
        for(const record of declaration.output.output.literalProofs)if(emitted.placed(record.occurrence)){
            const location=emitted.location(record.occurrence);
            literalProofs.push({location,media:record.media,base64:record.base64,source:{resource:declaration.scope.resource,pointer:declaration.scope.pointer,range:declaration.context.docs.get(declaration.scope.resource)!.dataLocation(declaration.scope.pointer).range}});
            for(const chain of record.examples)for(const scope of chain.slice(0,-1)){
                const reference=declaration.context.referenceAs(scope.resource,scope.pointer,'$ref','example');
                if(reference?.resolution==='resolved')connectionSubstitutions.push({kind:'example-literal',context:declaration.context,reference,chain,proof:record,outputs:[location]});
            }
        }
    }
    const conditionalComplements=conditionalPrograms.filter(record=>emitted.placed(record.occurrence)&&emitted.placed(record.proof.complement)).map(record=>({proof:record.proof,output:emitted.location(record.occurrence),complement:emitted.location(record.proof.complement)}));
    const unreachableTuples=unreachableTuplePrograms.filter(record=>emitted.placed(record.occurrence)).map(record=>({fact:record.fact,output:emitted.location(record.occurrence)}));
    return Object.freeze({...emitted,paths,identifiers,roots:Object.freeze(roots),createdResources:generated,ignoredBodies:Object.freeze(ignoredBodies),inactiveEncodings:Object.freeze(encodingOutputs.flatMap(output=>output.inactiveResponse?[output.inactiveResponse]:[])),connectionSubstitutions:Object.freeze(connectionSubstitutions),inactiveContent:Object.freeze(inactiveContent),conditionalComplements:Object.freeze(conditionalComplements),unreachableTuples:Object.freeze(unreachableTuples),parameterGroups:Object.freeze(parameterGroups),inlineExamples:Object.freeze(inlineExamples),literalProofs:Object.freeze(literalProofs),
        referenceKind:(context:ReferenceGraph,reference:GraphReference)=>{
            if(target==='2.0'&&reference.kind==='request-body')return 'parameter';
            if(reference.kind!=='parameter'||reference.resolution!=='resolved')return reference.kind;
            const parameter=context.scopeAs(reference.targetResource!,reference.targetPointer!,'parameter');
            return parameter&&bodyParameters.has(key(context,parameter))?'request-body':'parameter';
        }});
}
