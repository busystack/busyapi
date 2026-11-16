import type {ExternalExampleResourcePacket} from './external_examples';
import {externalExampleRequests} from './external_examples';
import {assertRoleAnnotations} from './schema_role_annotations';
import {referenceKinds} from './contexts';
import {createHash} from 'node:crypto';
import {analyse,createGraph,parseResource,Resource} from './engine';
import {SourceDocument,SourceError,escape,segments} from './document';
import {specificationDeclaration,modernFamily,defaultSchemaDialect} from './specification';
import {SourcePlan,SourceLocation,sourceValueIdentity,sourceLocations} from './source_plan';
import {emitMigrationDocument,emitMigrationFields} from './migration_emission';
import {planMigrationRelocation,type RelocationField} from './migration_relocation';
import {migrateSchemas,MigrationProblem,MigrationIssue,type MigrationChoose,type MigrationIssueLocation} from './migration_schema';
import {migrationPayloads} from './migration_payloads';
import {planSwaggerUpgrade} from './migration_swagger';
import {compileMigrationOutput} from './migration_output';
import {downgradeSwagger} from './migration_downgrade';
import {migrateNewerObjects,relocatePathItemComponents} from './migration_newer_objects';
import {materializeMediaReferences,relocateMediaComponents,migrationMediaTypes} from './migration_media_objects';
import {checkReusableSwaggerTargets} from './migration_reusable_targets';
import {planMigrationExampleVersions} from './migration_example_versions';
import {inactiveMigrationHeader} from './migration_media_schema';
import {evaluateSchemas} from './schema_evaluation';
import {coldGraph} from './reference_selection';
import {pointerFragment as fragment,planningOccurrences,type PlanningOccurrence,type GraphScope,type GraphReference} from './reference_graph';
import {captureMigrationMarkdown,planMigrationMarkdown,planCapturedMigrationMarkdown,proveMigrationMarkdown} from './migration_markdown';
import {proveMigrationPositionalEncoding,prepareMigrationRequestProfiles,migrationOperationPairs,migrationSecurityAlternativeProjection,proveMigrationOperationMedia,proveMigrationObjectMetadata,proveMigrationServerSelections} from './migration_invariants';
import {planMigrationEncodings} from './migration_encoding';
import {migrateNamedMultipart,prepareNamedMultipart} from './migration_named_multipart';
import {projectMigrationMultipartConfiguration} from './migration_multipart_configuration';
import {migrateBinarySchemas} from './migration_binary';
import {specializeBinarySchemaUses} from './migration_binary_uses';
import {checkOperationTarget,checkRequestBodyTarget,migrateOperationBodies} from './migration_operation';
import {migrationBodyApplicability} from './migration_operation_contexts';
import {checkSecurityRequirementTarget,migrateSecurityBindings,migrationSecurityUriSpellings} from './migration_security';
import {migrationDocumentContexts,migrationScopes,migrationReferences,migrationReferenceUses,proveMigrationConnections,type DocumentContext} from './migration_documents';
import {migrationBatches,entryMigrationRoutes,type MigrationBatch} from './migration_routes';
import {MigrationAccess} from './migration_access';
import {planDirectionalSchemas} from './migration_direction';
import {planMigrationDiscriminatorDefaults,type MigrationDefaultMapping} from './migration_discriminator_defaults';
import {migrateDocumentIdentities} from './migration_identity';
import {migrateRequiredPresence} from './migration_required_presence';
import {planSwaggerDispatch} from './migration_discriminator';
import {MigrationExamples,proveMigrationExamples,proveInlinedMigrationExamples,type MigrationExampleCopy,type MigrationInlineExampleProof} from './migration_examples';
import {migrateTerms} from './migration_terms';
import {logicalSourcePointers} from './source_yaml_ownership';
import {separateMigrationEntryUses,materializeMigrationOperationConnections} from './migration_schema_uses';
import {captureMigrationOwnerReferences,repairMigrationOwnerReferences} from './migration_owner_references';
import {authoredSchemaDialect,proveMigrationSchemaResources} from './migration_schema_resource_contexts';
import {MigrationSchemaOwners,MigrationSemanticOrigins} from './migration_schema_owners';
import {projectSchemaReference} from './schema_reference_projection';
import {proveMigrationConfiguredOperationSelections,type MigrationConfigurationProjection,type MigrationServerSelectionContext} from './migration_server_configuration';
import {securityConfigurationNames,type SecurityBindingChange} from './security_configuration';
import {migrationSecurityConfiguration} from './migration_security_configuration';
import {securityRequirementDefinition} from './security_requirements';
import {planSwaggerSecurity} from './migration_security_flows';
import {migrateParameterSerialization,proveMigrationParameterSerialization,type MigrationParameterChange} from './migration_parameter_serialization';
import {projectMigrationParameterConfiguration} from './migration_parameter_configuration';

const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const migrationProducerVersion='107';
const key=(resource:string,pointer:string)=>JSON.stringify([resource,pointer]);
const referenceLocator=(reference:GraphReference)=>!reference.connection&&['$ref','$dynamicRef'].includes(reference.keyword)||
    reference.connection==='operationRef'&&reference.keyword==='operationRef';
const patch:Record<string,string>={'2.0':'2.0','3.0':'3.0.4','3.1':'3.1.2','3.2':'3.2.1'};
export type MigrationInput=Readonly<{
    root:string;
    snapshot:string;
    resources:Resource[];
    configuration?:Resource;
    exampleResources?:readonly ExternalExampleResourcePacket[];
    targetVersion:string;
    destination:string;
    decisions?:Readonly<Record<string,string>>;
}>;
export type MigrationDisposition='faithfully-convertible'|'requires-decision'|'blocked';

/** Explicit, bounded graph transformation over captured CST planning copies.
 * Opening/checking/exporting never invokes this operation. Every successful
 * stage and the relocated output receive their own native validation. */
export async function planMigration(input:MigrationInput) {
    const targetDeclaration=specificationDeclaration(input.targetVersion==='2.0'?{swagger:input.targetVersion}:{openapi:input.targetVersion});
    if(targetDeclaration.status!=='supported')throw new SourceError('migration.target','Select an approved target specification version');
    const target=targetDeclaration.specification;
    input={...input,resources:[...input.resources].sort((first,last)=>first.id.localeCompare(last.id))};
    const initial=createGraph(input,'ordinary'),original=initial.docs,from=initial.graph.specifications.get(input.root)!;
    const configurationDoc=input.configuration?new SourceDocument(input.configuration.text,input.configuration.id):undefined;
    let configurationNames:ReadonlySet<string>|undefined;
    const capturedSecurityNames=()=>configurationNames??=securityConfigurationNames(input.configuration,configurationDoc);
    if(typeof input.destination!=='string'||!input.destination.endsWith('/')||!['file:','https:'].includes(new URL(input.destination).protocol))throw new SourceError('migration.destination','Choose an independent absolute output directory identity');
    if(input.resources.length>256)throw new SourceError('limit.migration.resources','Migration is bounded to 256 captured resources');
    const decisions=input.decisions??{};
    if(!decisions||typeof decisions!=='object'||Array.isArray(decisions)||Object.keys(decisions).length>2048)throw new SourceError('migration.decisions','Expected bounded explicit migration decisions');
    let resources:Resource[]=input.resources.map((resource:Resource)=>({...resource}));
    const exampleOwnership=(input.exampleResources??[]).map(resource=>({id:resource.id,identity:resource.identity,
        generation:resource.generation,aliases:resource.aliases,state:resource.state})).sort((a,b)=>a.id.localeCompare(b.id));
    const documentOwnership=input.resources.map(resource=>({id:resource.id,generation:resource.generation,
        text:resource.text,aliases:resource.aliases}));
    const decisionRevision=digest(JSON.stringify({producerVersion:migrationProducerVersion,snapshot:input.snapshot,
        targetVersion:input.targetVersion,resources:documentOwnership,examples:exampleOwnership,configuration:input.configuration}));
    const decisionChoices=new Map<string,string[]>();
    const problems:MigrationProblem[]=[],accepted=new Set<string>(),stages:{from:string;to:string}[]=[],presentationChanges:{resource:string;pointer:string}[]=[];
    const parameterChanges=new Map<string,MigrationParameterChange>();
    const ignoredBodyOmissions:SourceLocation[]=[];
    const omittedMarkdownOwners=new Set<string>();
    const retiredExampleLocators=new Set<string>();
    const relocatedResources=new Map<string,string>();
    let outputSourcePointer:((resource:string,pointer:string)=>string)|undefined;
    const createdResources=new Map<string,string>();
    const planningOrigins=new Map<string,{resource:string;pointer:string;range:number[]}>();
    let origins=new Map<string,SourceLocation[]>(),legacyCoordinates=false;
    let occurrenceOutput:Awaited<ReturnType<typeof compileMigrationOutput>>|undefined;
    const sourceLocation=(resource:string,pointer:string)=>{
        const captured=relocatedResources.get(resource);
        if(captured){resource=captured;pointer=outputSourcePointer?.(resource,pointer)??pointer;}
        if(configurationDoc?.id===resource)return {resource,pointer,range:configurationDoc.dataNode(pointer)?.range??configurationDoc.root.range};
        if(!legacyCoordinates){
            const location=original.has(resource)?{resource,pointer}:occurrenceOutput?.sourceLocation({resource,pointer}),document=location&&original.get(location.resource);
            if(location&&document)return {...location,range:document.dataNode(location.pointer)?.range??document.root.range};
        }
        let at=pointer;
        while(true){
            const specialized=planningOrigins.get(key(resource,at));
            if(specialized)return specialized;
            for(const [origin,locations]of origins)if(locations.some(location=>location.resource===resource&&location.pointer===at)){
                const [id,source]=JSON.parse(origin) as [string,string],node=original.get(id)?.dataNode(source);
                return {resource:id,pointer:source,range:node?.range??original.get(id)!.root.range};
            }
            if(!at)break;at=at.slice(0,at.lastIndexOf('/'));
        }
        return {resource:input.root,pointer:'',range:original.get(input.root)!.root.range};
    };
    const issueIdentity=(location:MigrationIssueLocation,code:string)=>{
        const source=location.original?{...location.original,range:original.get(location.original.resource)!.dataNode(location.original.pointer)!.range}:sourceLocation(location.resource,location.pointer);
        return {source,id:digest(JSON.stringify([source.resource,source.pointer,location.decisionKey??'',code,decisionRevision])).slice(0,24)};
    };
    const issue:MigrationIssue=(location,code,message,reason,choices,choiceDetails)=>{
        const {source,id}=issueIdentity(location,code);
        if(reason==='decision'&&choices)decisionChoices.set(id,choices);
        if(reason==='decision'&&choices?.includes(decisions[id])){accepted.add(id);return true;}
        if(!problems.some(problem=>problem.id===id))problems.push({...source,id,code,message,reason,...(choices?{choices}:{}),...(choiceDetails?{choiceDetails}:{})});
        return false;
    };
    const choose:MigrationChoose=(location,code,message,choices)=>{
        if(!issue(location,code,message,'decision',choices.map(choice=>choice.value),choices))return;
        return decisions[issueIdentity(location,code).id];
    };
    const refused=(error:unknown,location:SourceLocation)=>{
        if(!(error instanceof SourceError))throw error;
        const proofLimit=['limit.migration.parameters','limit.migration.binary','limit.migration.media-schema','limit.migration.media-objects','limit.migration.positional-encoding','limit.migration.example-versions','limit.migration.servers','limit.migration.form','limit.migration.examples','limit.migration.literal','limit.request.encoding','limit.migration.proof','limit.migration.array-bounds','limit.migration.finite']
            .some(prefix=>error.code.startsWith(prefix));
        issue(error.source??location,error.code,error.message,error.code==='migration.configuration.alternative'?'target-representation':proofLimit?'unavailable-proof':'implementation');
    };
    const schemaRegistryIds=new Set<string>();
    let planningScopes:ReadonlyMap<string,readonly PlanningOccurrence[]>=new Map();
    const capturedInput=(values:Resource[],root=input.root)=>({...input,resources:values,root,[planningOccurrences]:planningScopes});
    const validate=async(values:Resource[],root:string,phase:'source'|'target'='target',exampleResources=input.exampleResources,captured?:readonly DocumentContext[])=>{
        const roots=captured?.map(context=>context.graph.root)??[root,...values.filter(value=>value.id!==root&&specificationDeclaration(parseResource(value).root.value).status==='supported').map(value=>value.id)];
        for(const root of roots){
            const capture={...capturedInput(values,root),exampleResources},context=captured?.find(context=>context.graph.root===root)??createGraph(capture),analysis=analyse(capture,context),schemas=await evaluateSchemas(capture,undefined,context);
            const incomplete=(finding:{code:string;incomplete?:boolean})=>finding.incomplete===true||
                finding.code==='dialect.unsupported'||finding.code==='schema.dialect.incomplete'||finding.code==='reference.family.unsupported';
            const findings=[...analysis.findings,...schemas.findings].filter(finding=>finding.severity==='error'||incomplete(finding)||finding.code==='example.serialization.incompatible');
            if((!analysis.complete||!schemas.complete)&&!findings.length)
                issue({resource:root,pointer:''},'migration.validation.incomplete','Native validation did not complete; no migration can be published','source-incomplete');
            for(const finding of findings)issue(finding,'migration.validation.'+finding.code,finding.message,incomplete(finding)?
                finding.condition==='unavailable'||finding.code.includes('dialect')||finding.code==='reference.family.unsupported'?'unavailable-proof':'implementation':phase==='source'?'source-incomplete':'target-representation');
        }
    };
    const initialContexts=migrationDocumentContexts(input,initial,issue,true,'ordinary');
    let semanticOrigins:MigrationSemanticOrigins|undefined;
    let directOccurrencePublication=false;
    const compiledNamespaces=new Set(target.family==='2.0'?[]:initialContexts.filter(context=>context.graph.family==='2.0'||context.graph.family==='3.0'&&modernFamily(target.family)||modernFamily(context.graph.family)&&target.family==='3.2').map(context=>context.graph.root));
    await validate(resources,input.root,'source',input.exampleResources,initialContexts);
    if(!problems.length)try{checkReusableSwaggerTargets(initialContexts.map(context=>context.graph),target.family,issue);}
    catch(error){refused(error,{resource:input.root,pointer:''});}
    if(!problems.length)try{const graphs=initialContexts.map(context=>context.graph).filter(graph=>!compiledNamespaces.has(graph.root));if(graphs.length)semanticOrigins=new MigrationSemanticOrigins(graphs);}
    catch(error){refused(error,{resource:input.root,pointer:''});}
    let externalExamples:MigrationExamples|undefined;
    if(!problems.length)try{externalExamples=new MigrationExamples(initialContexts.map(context=>context.graph),input.exampleResources);}
    catch(error){refused(error,{resource:input.root,pointer:''});}
    const markdownContexts=problems.length?[]:captureMigrationMarkdown(initial.graph,issue,initialContexts.map(context=>context.graph));
    if(!problems.length)for(const context of initialContexts){checkOperationTarget(context.graph,target.family,issue);checkRequestBodyTarget(context,resources,target.family,issue);}
    if(!problems.length)for(const context of initialContexts)checkSecurityRequirementTarget(context.graph,target.family,issue);
    const capturedDefaults:MigrationDefaultMapping[]=[];
    const originalDiscriminatorChoice=(location:SourceLocation)=>{
        const doc=original.get(location.resource)!,node=doc.dataNode(location.pointer)!,value=node.value;
        return {...location,range:node.range,label:Array.from(typeof value?.title==='string'?value.title:segments(location.pointer).at(-1)??new URL(location.resource).pathname.split('/').at(-1)??'#').slice(0,240).join('')};
    };
    if(!problems.length&&target.family==='3.2')try{
        for(const context of initialContexts)if(compiledNamespaces.has(context.graph.root))
            capturedDefaults.push(...await planMigrationDiscriminatorDefaults(input,context,issue,choose,originalDiscriminatorChoice));
    }catch(error){refused(error,{resource:input.root,pointer:''});}
    let workingCapture=initial,workingContexts=initialContexts;
    if(!problems.length&&compiledNamespaces.size)try{
        const graphs=initialContexts.map(context=>context.graph),native=planSwaggerUpgrade(initial.graph,issue,graphs,target.family);
        if(!problems.length){
            occurrenceOutput=await compileMigrationOutput(graphs,graphs.filter(graph=>compiledNamespaces.has(graph.root)).map(context=>({context,scope:context.scopeAs(context.root,'','root')!})),native,planSwaggerDispatch(graphs),target.family,target.declaredVersion,issue,initialContexts.every(context=>compiledNamespaces.has(context.graph.root))?input.destination:undefined,
                {external:(location,namespace)=>externalExamples!.inlineCapture(location,namespace),resources:input.exampleResources??[],securityNames:capturedSecurityNames(),markdown:markdownContexts,defaultMappings:capturedDefaults,
                    directionDefaults:(graph,views)=>planMigrationDiscriminatorDefaults(input,initialContexts.find(context=>context.graph===graph)!,issue,choose,originalDiscriminatorChoice,views)});
            directOccurrencePublication=initialContexts.every(context=>compiledNamespaces.has(context.graph.root));
            if(!directOccurrencePublication)resources=occurrenceOutput.emit().map(document=>({...input.resources.find(resource=>resource.id===document.resource),
                id:document.resource,text:document.text,generation:0,identity:digest(document.text)}));
            for(const [resource,origin]of occurrenceOutput.createdResources)createdResources.set(resource,origin);
            ignoredBodyOmissions.push(...occurrenceOutput.ignoredBodies.map(output=>output.history));
            for(const resource of occurrenceOutput.schemaResources)schemaRegistryIds.add(resource);
            for(const record of occurrenceOutput.origins)if(record.document.id!==record.location.resource||record.pointer!==record.location.pointer)
                presentationChanges.push({resource:record.document.id,pointer:record.pointer});
            for(const from of new Set(graphs.filter(graph=>compiledNamespaces.has(graph.root)).map(graph=>graph.family)))if(from!==target.family)stages.push({from,to:target.family});
            // This is the complete emitted output, not a planning
            // reseed. Reuse its immutable interpretation through remaining
            // independent families and the common publication proof boundary.
            if(!directOccurrencePublication){workingCapture=createGraph({...input,resources});
                workingContexts=migrationDocumentContexts({...input,resources},workingCapture,issue);}
        }
    }catch(error){refused(error,{resource:input.root,pointer:''});}
    const route=directOccurrencePublication?[]:migrationBatches(workingCapture.graph.specifications,target.family);
    const onlyCompiledOutput=occurrenceOutput!==undefined&&initialContexts.every(context=>compiledNamespaces.has(context.graph.root));
    // Same-family originals still need their existing ownership conversion.
    // A completed immutable Swagger route has already planned every final use.
    const batches:readonly MigrationBatch[]=route.length?route:onlyCompiledOutput?[]:[{sources:[],to:target.family}];
    if(batches.length){
        legacyCoordinates=true;
        for(const doc of original.values())for(const pointer of logicalSourcePointers(doc))origins.set(key(doc.id,pointer),
            occurrenceOutput?[...occurrenceOutput.capturedLocations(undefined,{resource:doc.id,pointer})]:[{resource:doc.id,pointer}]);
    }
    for(const [stageIndex,stage]of batches.entries()){
        if(problems.length)break;
        const after=stage.to,context=stageIndex===0?workingCapture:createGraph(capturedInput(resources));
        let contexts=stageIndex===0?workingContexts:migrationDocumentContexts(capturedInput(resources),context,issue,true);
        if(problems.length)break;
        const active=[...contexts].sort((a,b)=>Number(b.graph.root===input.root)-Number(a.graph.root===input.root)||a.graph.root.localeCompare(b.graph.root))
            .find(context=>stage.sources.length?stage.sources.includes(context.graph.specifications.get(context.graph.root)!.family):context.graph.root===input.root);
        if(!active)throw new SourceError('migration.route.owner','The conversion stage has no captured source entry');
        let graph=active.graph;
        const sources=new Map([...context.docs].map(([id,doc])=>[id,new SourcePlan(doc)]));
        // Virtual description fields keep logical alias provenance through
        // existing container moves; they do not acquire ordinary edit rights.
        for(const captured of markdownContexts)for(const location of origins.get(key(captured.original.resource,captured.original.pointer))??[]){
            const source=sources.get(location.resource);
            if(source?.doc.dataNode(location.pointer)&&!source.origins.has(location.pointer))
                source.origins.set(location.pointer,new Set([location.pointer]));
        }
        try {
            const schemaResources=new Map<string,SourcePlan>();
            const createSchemaResource=(format=sources.get(graph.root)!.doc.format,schemaOnly=true):SourcePlan=>{
                if(schemaOnly)format=initial.docs.get(input.root)!.format;
                const cacheKey=JSON.stringify([format,schemaOnly]);
                const existing=schemaOnly?[...schemaRegistryIds].map(id=>sources.get(id)).find(source=>source!==undefined):undefined;
                const cached=existing??schemaResources.get(cacheKey);
                if(cached)return cached;
                if(sources.size>=256)throw new SourceError('limit.migration.resources','Generated schema resources exceed the 256-resource migration bound');
                const stem=(schemaOnly?'migration-schemas-':'migration-objects-')+digest(JSON.stringify([input.root,schemaOnly?null:after,migrationProducerVersion])).slice(0,24);
                let id=new URL(stem+'.'+format,graph.root).href,index=0;
                const unavailable=(id:string)=>sources.has(id)||graph.identities.has(id)||
                    input.exampleResources?.some(resource=>resource.id===id||resource.aliases?.includes(id));
                while(unavailable(id))id=new URL(stem+'-'+(++index)+'.'+format,graph.root).href;
                const schemaResource=new SourcePlan(new SourceDocument(schemaOnly?format==='yaml'?'allOf: []\n':'{"allOf":[]}\n':'{}\n',id));
                schemaResources.set(cacheKey,schemaResource);if(schemaOnly)schemaRegistryIds.add(id);
                sources.set(id,schemaResource);createdResources.set(id,graph.root);
                return schemaResource;
            };
            const owners=new MigrationSchemaOwners(graph,sources,createSchemaResource,
                (input.exampleResources??[]).flatMap(resource=>[resource.id,...resource.aliases]),
                contexts.map(context=>context.graph),capturedSecurityNames(),scope=>{
                    const origin=sourceLocation(scope.resource,scope.pointer);
                    for(const context of initialContexts){
                        const captured=context.graph.scopeAs(origin.resource,origin.pointer,scope.kind);
                        if(captured)return authoredSchemaDialect(context.graph,captured);
                    }
                });
            const sourceContexts=contexts;
            const specialized=new Map<string,readonly SourceLocation[]>();
            const captureContext=(scope:GraphScope,destination:SourceLocation,preserveBase:boolean,expectedBase?:string,namespace=graph.root)=>
                owners.rememberContext(namespace,scope,destination,preserveBase,expectedBase);
            let convertedScopes=false;
            const sourceGraphs=new Map(sourceContexts.map(context=>[context.graph.root,context.graph]));
            const plannedContexts=()=>{
                const current=sourceLocations(sources),selected=new Map<string,Map<string,PlanningOccurrence>>();
                const admit=(namespace:string,scope:GraphScope,location:SourceLocation,base?:string,metadataOnly?:true)=>{
                    if(!sources.get(location.resource)?.doc.dataNode(location.pointer)||owners.retainedValue(location))return;
                    let kind=scope.kind;
                    const converted=convertedScopes&&stage.sources.includes(scope.family as typeof after),family=converted?after:scope.family;
                    const value=sources.get(location.resource)!.doc.dataNode(location.pointer)!.value;
                    if(converted&&kind==='parameter'&&scope.family==='2.0'&&value?.content&&value.in===undefined)kind='request-body';
                    if(converted&&kind==='request-body'&&after==='2.0'&&value?.in==='body')kind='parameter';
                    const declared=owners.authoredDialect(scope);
                    const inferred=converted&&!declared;
                    const dialect=converted&&(!modernFamily(scope.family)||!modernFamily(after)||inferred)?defaultSchemaDialect(after as typeof target.family):scope.dialect;
                    const occurrence:PlanningOccurrence={...location,kind,family,dialect,...(metadataOnly?{metadataOnly}:{}),
                        ...(base!==undefined&&(!converted||modernFamily(after))?{expectedBase:base}:{})};
                    const entries=selected.get(namespace)??new Map<string,PlanningOccurrence>();
                    const id=JSON.stringify([location.resource,location.pointer,kind]),previous=entries.get(id);
                    if(!previous||previous.metadataOnly)entries.set(id,occurrence);
                    selected.set(namespace,entries);
                };
                for(const [namespace,seeds]of planningScopes)for(const seed of seeds){
                    const scope=sourceGraphs.get(namespace)?.scopeAs(seed.resource,seed.pointer,seed.kind);if(!scope)continue;
                    for(const location of owners.entryLocations(namespace,seed,scope,current))admit(namespace,scope,location,seed.expectedBase,seed.metadataOnly);
                }
                for(const {namespace,scope,location,base,metadataOnly}of owners.planningContexts(current))admit(namespace,scope,location,base,metadataOnly);
                // Resource declarations belong to the authored output, even
                // when only another entry uses their assertions. Index their
                // existing frames in every context before a foreign typed
                // pointer can inherit the retrieval document's wrong base.
                const frames=[...selected.values()].flatMap(entries=>[...entries.values()].filter(entry=>entry.metadataOnly));
                for(const namespace of sourceGraphs.keys()){
                    const entries=selected.get(namespace)??new Map<string,PlanningOccurrence>();
                    for(const frame of frames){
                        const id=JSON.stringify([frame.resource,frame.pointer,frame.kind]);
                        if(!entries.has(id))entries.set(id,frame);
                    }
                    selected.set(namespace,entries);
                }
                return new Map([...selected].map(([root,entries])=>[root,Object.freeze([...entries.values()].map(entry=>Object.freeze(entry)))]));
            };
            const preparationInput=()=>({...capturedInput([...sources].map(([id,source])=>({
                ...resources.find(resource=>resource.id===id),id,text:source.doc.text,generation:0})),graph.root),[planningOccurrences]:plannedContexts()});
            // Different entry contexts acquire owners before role/literal
            // copying. Otherwise the first parsed entry could choose another
            // use's family or overwrite a shared incoming locator.
            const securityComponentNames=after!=='3.2'&&stage.sources.includes('3.2');
            const identities=stage.sources.includes('3.2')?migrateDocumentIdentities(graph,sources,after):new Map<string,readonly string[]>();
            for(const [origin,locations]of separateMigrationEntryUses(contexts,sources,issue,captureContext,owners,securityComponentNames,target.family))
                specialized.set(origin,locations);
            if(problems.length)break;
            if(identities.size){
                // Document identity lowering and final Schema resource ownership
                // publish together, before indexing either changed identity.
                const schemaIdentities=new Set(owners.planningContexts(sourceLocations(sources)).flatMap(({scope,base})=>
                    scope.kind==='schema'&&typeof base==='string'?[base]:[]));
                resources=resources.map(resource=>identities.has(resource.id)?
                    {...resource,aliases:[...new Set([...identities.get(resource.id)!,...(resource.aliases??[])])].filter(uri=>!schemaIdentities.has(uri))}:resource);
            }
            if(problems.length)break;
            let materializedConnections=false;
            if(specialized.size){
                // Static entry locators determine which resource frames are
                // entered. Emit that independent batch before indexing dynamic
                // anchors, so literal source declarations stay inactive.
                repairMigrationOwnerReferences(sourceContexts,sources,owners,issue,[],'static');
                if(problems.length)break;
                const repairInput=preparationInput();
                const repairContexts=migrationDocumentContexts(repairInput,createGraph(repairInput),issue,true);
                repairMigrationOwnerReferences(sourceContexts,sources,owners,issue,repairContexts.map(context=>context.graph),'contextual');
                if(problems.length)break;
                materializedConnections=materializeMigrationOperationConnections(sourceContexts,sources,owners,issue);
                if(problems.length)break;
            }
            if(specialized.size||materializedConnections){
                for(const [origin,copies]of specialized){
                    const [resource,pointer]=JSON.parse(origin) as [string,string];
                    const original=sourceLocation(resource,pointer);
                    for(const copy of copies)planningOrigins.set(key(copy.resource,copy.pointer),original);
                }
                for(const [id]of createdResources)if(!resources.some(resource=>resource.id===id))
                    resources.push({id,text:sources.get(id)!.doc.text,generation:0,identity:digest(sources.get(id)!.doc.text)});
                const ownedInput=preparationInput();
                const owned=createGraph(ownedInput);
                contexts=migrationDocumentContexts(ownedInput,owned,issue);
                owned.graph.assertReferenceEditsSupported();
                const proofIssue:MigrationIssue=(location,code,message,reason)=>
                    issue({resource:location.resource,pointer:location.pointer},code,message,reason);
                // No omission or family conversion has happened yet: prove
                // every typed static edge as well as dynamic/implicit ones.
                const prepared=sourceLocations(sources);
                for(const sourceContext of sourceContexts){
                    const targetContext=contexts.find(context=>context.graph.root===sourceContext.graph.root)!;
                    proveMigrationConnections(sourceContext.graph,targetContext.graph,
                        (location,scope)=>owners.entryLocations(sourceContext.graph.root,location,scope,prepared),proofIssue,true);
                    proveMigrationSchemaResources(sourceContext.graph,targetContext.graph,
                        (location,scope)=>owners.entryLocations(sourceContext.graph.root,location,scope,prepared),proofIssue,true);
                }
                graph=owned.graph;
                if(problems.length)break;
            }
            const retainNativeCopies=(copies:ReadonlyMap<string,readonly SourceLocation[]>)=>{
                if(!copies.size)return;
                for(const [origin,locations]of copies)specialized.set(origin,[...specialized.get(origin)??[],...locations]);
                for(const [origin,locations]of copies){
                    const [resource,pointer]=JSON.parse(origin) as [string,string];
                    for(const copy of locations)planningOrigins.set(key(copy.resource,copy.pointer),sourceLocation(resource,pointer));
                }
                const securedInput=preparationInput(),secured=createGraph(securedInput);
                contexts=migrationDocumentContexts(securedInput,secured,issue);
                graph=secured.graph;
            };
            const configuredNames=new Set(capturedSecurityNames());
            // Environment scheme settings are shared by captured roots. A
            // fresh alias in one entry must not configure an unchanged name
            // in another entry, even when that name has no settings yet.
            for(const context of contexts)for(const reference of context.graph.entryReferences())
                if(reference.connection==='security')configuredNames.add(reference.value);
            if(after!=='2.0')retainNativeCopies(migrateSecurityBindings(contexts.map(context=>context.graph),sources,stage.sources,after,owners,configuredNames));
            if(problems.length)break;
            const securityPlan=after==='2.0'?planSwaggerSecurity(contexts.map(context=>context.graph),sources,stage.sources,owners,issue,configuredNames):undefined;
            if(problems.length)break;
            const capturedMediaContexts=contexts.map(context=>context.graph),capturedMediaTypes=['3.0','3.1'].includes(after)?migrationMediaTypes(capturedMediaContexts):new Map<string,ReadonlySet<string>>();
            if(materializeMediaReferences(capturedMediaContexts,sources,stage.sources,after,owners,issue)){
                const mediaInput=preparationInput(),mediaGraph=createGraph(mediaInput);
                contexts=migrationDocumentContexts(mediaInput,mediaGraph,issue);graph=mediaGraph.graph;
            }
            if(problems.length)break;
            const parameterExampleContexts=contexts.map(context=>context.graph);
            const parametersChanged=await migrateParameterSerialization(parameterExampleContexts,sources,stage.sources,after,owners,issue,input.exampleResources);
            if(parametersChanged){
                repairMigrationOwnerReferences(contexts,sources,owners,issue,[],'static');
                if(problems.length)break;
                const parameterInput=preparationInput(),parameterGraph=createGraph(parameterInput);
                contexts=migrationDocumentContexts(parameterInput,parameterGraph,issue);graph=parameterGraph.graph;
            }
            if(problems.length)break;
            const exampleFields=await planMigrationExampleVersions(contexts.map(context=>context.graph),sources,stage.sources,after,owners,issue,
                (location,namespace)=>externalExamples!.inlineCapture(sourceLocation(location.resource,location.pointer),namespace),parametersChanged?parameterExampleContexts:[],input.exampleResources);
            if(problems.length)break;
            if(emitMigrationFields(exampleFields,sources,owners)){
                const examplesInput=preparationInput(),examplesGraph=createGraph(examplesInput);
                contexts=migrationDocumentContexts(examplesInput,examplesGraph,issue);graph=examplesGraph.graph;
            }
            if(problems.length)break;
            retainNativeCopies(await specializeBinarySchemaUses(contexts.map(context=>context.graph),sources,stage.sources,after,owners));
            if(problems.length)break;
            for(const context of contexts)context.graph.assertReferenceEditsSupported();
            owners.useCapture(graph,contexts.map(context=>context.graph));
            const terms=new Map<string,string>();
            for(const context of contexts)migrateTerms(context.graph,sources,stage.sources,terms,issue);
            if(problems.length)break;
            const priorOmissions=ignoredBodyOmissions.length;
            for(const before of stage.sources)for(const context of contexts)ignoredBodyOmissions.push(...migrateOperationBodies(context.graph,sources,before,after,scope=>{
                const origin=sourceLocation(scope.resource,scope.pointer),entry=initialContexts.find(entry=>entry.graph.root===context.graph.root)!.graph;
                const captured=entry.scopeAs(origin.resource,origin.pointer,scope.kind)??entry.scope(origin.resource,origin.pointer);
                return {family:captured.family,applicability:migrationBodyApplicability(entry,captured)};
            },issue));
            // An omitted use can detach a fragment. Only surviving graph
            // occurrences retain a dialect and participate in conversion;
            // the captured fragment bytes still belong to the output copy.
            if(ignoredBodyOmissions.length!==priorOmissions){
                const beforeContexts=contexts,retainedInput=preparationInput(),retained=createGraph(retainedInput);
                contexts=migrationDocumentContexts(retainedInput,retained,issue);
                const useKey=(scope:GraphScope)=>JSON.stringify([scope.resource,scope.pointer,scope.kind]);
                const activeUses=new Set([...migrationScopes(contexts.map(context=>context.graph))].map(useKey));
                const detached=new Set([...migrationScopes(beforeContexts.map(context=>context.graph))]
                    .filter(scope=>!activeUses.has(useKey(scope))).map(scope=>key(scope.resource,scope.pointer)));
                const examples=new Set(contexts.flatMap(context=>externalExampleRequests(context.graph)).map(location=>key(location.resource,location.pointer)));
                for(const context of beforeContexts)for(const location of externalExampleRequests(context.graph))if(!examples.has(key(location.resource,location.pointer))){
                    const original=sourceLocation(location.resource,location.pointer);
                    retiredExampleLocators.add(key(original.resource,original.pointer));
                }
                // The explicit omission also removes these rendered uses.
                // Detached resource bytes remain intact, while shared uses
                // still present in the canonical graph retain their proofs.
                for(const [origin,locations]of origins)if(locations.length&&locations.every(location=>detached.has(key(location.resource,location.pointer))))omittedMarkdownOwners.add(origin);
                graph=retained.graph;
            }
            const presence=new Set<string>();
            for(const before of stage.sources)for(const id of migrateRequiredPresence(graph,sources,before,after,contexts.map(context=>context.graph)))presence.add(id);
            const access=new MigrationAccess(graph,presence);
            const referencedHeaders=new Set([...migrationReferences(contexts.map(context=>context.graph))].filter(edge=>edge.kind==='header'&&edge.resolution==='resolved')
                .map(edge=>key(edge.targetResource!,edge.targetPointer!)));
            for(const scope of migrationScopes(contexts.map(context=>context.graph))){
                const doc=graph.docs.get(scope.resource)!,value=doc.dataNode(scope.pointer)?.value,source=sources.get(scope.resource)!;
                const before=scope.family;
                if(!stage.sources.some(family=>family===before)||source.current(scope.pointer)===undefined)continue;
                if(graph.referenceObject(value,scope)&&scope.kind!=='path-item'){
                    const siblings=Object.keys(value).filter(name=>name!=='$ref');
                    const ownerContext=owners.contextOf(scope)??graph;
                    if(siblings.length&&!modernFamily(after)&&scope.kind==='header'&&inactiveMigrationHeader(ownerContext,scope)&&!referencedHeaders.has(key(scope.resource,scope.pointer))){
                        const at=source.current(scope.pointer);
                        if(at!==undefined)owners.retainNativeHistory(scope,source,at,'ignored_header_reference',ownerContext);
                        continue;
                    }
                    if(siblings.length&&before==='3.0'&&after==='2.0'&&scope.kind==='schema')for(const name of siblings){
                        const at=source.current(scope.pointer+'/'+escape(name));
                        if(at!==undefined)owners.retainLiteralValue({...scope,pointer:scope.pointer+'/'+escape(name)},source,at,'ignored_reference_sibling',true);
                    }
                    if(siblings.length&&modernFamily(after)&&!modernFamily(before)&&issue(scope,'migration.reference.ignored-siblings','The target would activate ignored Reference Object siblings; explicitly discard those preserved values or revise the source','decision',['discard-ignored-siblings']))for(const name of siblings)source.remove(scope.pointer+'/'+escape(name));
                    if(siblings.some(name=>['summary','description'].includes(name))&&!modernFamily(after)&&modernFamily(before)&&scope.kind!=='schema'&&!(after==='2.0'&&scope.kind==='security'&&!siblings.includes('summary')))issue(scope,'migration.reference.annotations','The target cannot retain these Reference Object annotation overrides','target-representation');
                }
                const directionalUpgrade=before==='2.0'&&after!=='2.0'||before==='3.0'&&modernFamily(after);
                if(scope.kind==='schema'&&!directionalUpgrade&&!access.preserves(scope,before,after))issue(scope,'migration.schema.direction','Access annotations need a direction-specific schema mapping to preserve their captured property and required-list semantics in the target family','implementation');
            }
            await prepareNamedMultipart(contexts.map(context=>context.graph),after,input.exampleResources,target.family);
            migrateNewerObjects(contexts.map(context=>context.graph),sources,stage.sources,after,owners,issue);
            if(problems.length)break;
            const rawBinaryScopes=new Set<string>();
            for(const before of stage.sources)for(const id of await migrateBinarySchemas(graph,sources,before,after,issue,owners,contexts.map(context=>context.graph)))rawBinaryScopes.add(id);
            if(problems.length)break;
            if(rawBinaryScopes.size){
                // Binary ownership has projected selected occurrences into the
                // legacy octet-string domain. Ordinary JSON-domain schema
                // certificates must inspect that projection, not the original
                // modern type predicates (which reject every raw instance).
                const binaryInput=preparationInput(),binaryGraph=createGraph(binaryInput);
                contexts=migrationDocumentContexts(binaryInput,binaryGraph,issue);graph=binaryGraph.graph;
                owners.useCapture(graph,contexts.map(context=>context.graph));
            }
            for(const before of stage.sources)await migrateSchemas(graph,sources,before,after,issue,owners,contexts.map(context=>context.graph),input.exampleResources);
            const encodingPlans=stage.sources.flatMap(before=>planMigrationEncodings(contexts.map(context=>context.graph),sources,before,after,owners,issue));
            if(problems.length)break;emitMigrationFields(encodingPlans,sources,owners);
            if(stage.sources.includes('3.2'))await prepareNamedMultipart(contexts.map(context=>context.graph),after,input.exampleResources,target.family);
            if(stage.sources.includes('3.2'))migrateNamedMultipart(contexts.map(context=>context.graph),sources,after,owners,issue);
            const referenceTargets=new Map<string,SourceLocation>();
            if(after==='2.0')for(const [key,target]of downgradeSwagger(graph,sources,stage.sources,issue,owners,contexts.map(context=>context.graph),{
                read:(location,namespace)=>externalExamples!.inlineCapture(sourceLocation(location.resource,location.pointer),namespace),
                materialized:(location,namespace,media)=>externalExamples!.materialized(sourceLocation(location.resource,location.pointer),namespace,media),
                represented:(location,namespace)=>externalExamples!.hasMaterialization(sourceLocation(location.resource,location.pointer),namespace),
                literal:location=>{
                    const origin=sourceLocation(location.resource,location.pointer),doc=original.get(origin.resource);
                    return doc?.dataNode(origin.pointer)?doc.dataJson(origin.pointer):undefined;
                },
            }))referenceTargets.set(key,target);
            if(problems.length)break;
            if(securityPlan){
                const fields=[...securityPlan.fields];
                for(const context of contexts){
                    const resource=context.graph.root,components=sources.get(resource)!.doc.dataNode('/components');
                    if(components?.children.size===1&&components.children.has('securitySchemes')&&fields.some(field=>field.kind==='omit'&&field.source.resource===resource&&field.source.pointer==='/components/securitySchemes'))
                        fields.push({kind:'omit',source:{resource,pointer:'/components'}});
                }
                emitMigrationFields(fields,sources,owners,securityPlan.sequences);
            }
            relocatePathItemComponents(contexts.map(context=>context.graph),sources,stage.sources,after,owners);
            // Named projections and neutral envelopes can introduce static
            // schema/Header/Example edges before their reusable parents move.
            // Capture those graph edges while the old targets still resolve,
            // then finish them through the common terminal-owner repair.
            const mediaReferences=stage.sources.includes('3.2')&&['3.0','3.1'].includes(after)?(()=>{
                const capture=preparationInput(),prepared=createGraph(capture);
                return migrationDocumentContexts(capture,prepared,issue,true);
            })():undefined;
            if(mediaReferences)captureMigrationOwnerReferences(mediaReferences,sources);
            relocateMediaComponents(contexts.map(context=>context.graph),sources,stage.sources,after,owners,capturedMediaContexts,capturedMediaTypes);
            if(mediaReferences){
                const capture=preparationInput(),prepared=createGraph(capture);
                const delivered=migrationDocumentContexts(capture,prepared,issue,true);
                repairMigrationOwnerReferences(mediaReferences,sources,owners,issue,delivered.map(context=>context.graph));
            }
            if(problems.length)break;
            for(const [id]of createdResources)if(!resources.some(resource=>resource.id===id))
                resources.push({id,text:sources.get(id)!.doc.text,generation:0,identity:digest(sources.get(id)!.doc.text)});
            for(const [id,specification]of graph.specifications){
                if(!stage.sources.includes(specification.family))continue;
                const source=sources.get(id)!;
                if(!modernFamily(after))source.remove('/jsonSchemaDialect');
                if(after!=='2.0')source.set('/openapi',after===target.family?target.declaredVersion:patch[after]);
            }
            convertedScopes=true;
            // Repair only established contract references at their mapped CST
            // occurrences. Example and extension payloads are never searched.
            const retainedInput=preparationInput();
            const retained=createGraph(retainedInput);
            // An unchanged spelling must be proved in its actual entry's
            // namespace. A foreign document's dormant interpretation in the
            // first graph cannot qualify another entry's model names.
            const retainedContexts=migrationDocumentContexts(retainedInput,retained,issue,true);
            const retainedReferences=new Set([...migrationReferences(retainedContexts.map(context=>context.graph))].filter(reference=>reference.resolution==='resolved').map(reference=>
                JSON.stringify([reference.resource,reference.pointer,reference.kind,reference.connection,reference.keyword,reference.value,reference.targetResource,reference.targetPointer])));
            const currentTargets=sourceLocations(sources),targetContexts=new Map(retainedContexts.map(context=>[context.graph.root,context.graph]));
            for(const {graph:referenceContext,reference} of migrationReferenceUses(contexts.map(context=>context.graph))){
                if(!referenceLocator(reference)&&reference.connection!=='discriminator'||reference.resolution!=='resolved')continue;
                // Discriminator mapping keys are arbitrary wire values. A key
                // spelled $dynamicRef is still a native connection, not a
                // dynamic schema applicator. Repair moved targets before the
                // converted graph is captured and validated.
                if(!reference.connection&&reference.keyword==='$dynamicRef'&&(modernFamily(after)||projectSchemaReference(reference).state!=='fixed'))continue;
                // Captured literal history and the selected native target
                // share source data, not target ownership. Follow the owned
                // semantic occurrence, then its final CST location; an opaque
                // history copy cannot compete with that native declaration.
                const capturedTarget=referenceContext.scopeAs(reference.targetResource!,reference.targetPointer!,reference.kind);
                const selected=owners.entryOwner(referenceContext.root,capturedTarget??{resource:reference.targetResource!,pointer:reference.targetPointer!},reference.kind);
                const current=currentTargets.get(key(selected.resource,selected.pointer))??[],view=targetContexts.get(referenceContext.root)!;
                const destinations=[...new Map(current.filter(at=>{
                    const scope=view.scopeAs(at.resource,at.pointer,reference.kind);return scope&&view.isEntryUse(scope);
                }).map(at=>[key(at.resource,at.pointer),at])).values()];
                const primary=(!reference.connection||['operationRef','discriminator'].includes(reference.connection)?referenceTargets?.get(reference.resource+'#'+reference.pointer):undefined)??
                    (destinations.length===1?destinations[0]:undefined);
                for(const [id,source]of sources){
                    const locations=id===reference.resource?source.origins.get(reference.pointer+'/'+escape(reference.keyword)):source.foreignOrigins.get(reference.resource+'#'+reference.pointer+'/'+escape(reference.keyword));
                    for(const pointer of locations??[]){
                        const destination=primary;
                        if(destination===undefined){issue(reference,'migration.reference.target','An established target has no surviving mapped source owner','implementation');continue;}
                        // An unchanged locator with the same proved target
                        // needs no physical edit, including shared YAML text.
                        const owner=pointer.slice(0,pointer.lastIndexOf('/'));
                        if(source.doc.dataNode(pointer)?.value===reference.value&&retainedReferences.has(JSON.stringify([id,owner,reference.kind,reference.connection,reference.keyword,reference.value,destination.resource,destination.pointer])))continue;
                        source.set(pointer,destination.resource+fragment(destination.pointer));
                    }
                }
            }
            if(problems.length)break;
            const direction=planDirectionalSchemas(contexts.map(context=>context.graph),stage.sources,after,issue,owners,
                (context,scope,label,layout,identity)=>owners.reserveOutputOccurrence(context,scope,label,layout,identity,after));
            if(!problems.length)emitMigrationFields(direction.fields,sources,owners);
            if(problems.length)break;
            for(const scope of graph.scopesFor('schema')){
                const source=sources.get(scope.resource)!,at=source.current(scope.pointer);
                if(at!==undefined||graph.hasOverlappingScope(scope.resource,scope.pointer))assertRoleAnnotations(graph,scope,source.doc,at??scope.pointer);
            }
            const changed=sources.size!==context.docs.size||[...sources.values()].some(source=>source.doc!==source.original);
            if(changed){
                const next=new Map<string,SourceLocation[]>(),current=sourceLocations(sources);
                for(const [origin,locations]of origins){
                    const mapped:SourceLocation[]=[];
                    for(const location of locations){
                        mapped.push(...(current.get(key(location.resource,location.pointer))??[]));
                        for(const copy of specialized.get(key(location.resource,location.pointer))??[])
                            mapped.push(...(current.get(key(copy.resource,copy.pointer))??[]));
                    }
                    next.set(origin,mapped);
                }
                origins=next;
            }
            for(const [resource,source]of sources)for(const pointer of source.presentationChanges)presentationChanges.push({resource,pointer});
            resources=resources.map(resource=>({...resource,text:sources.get(resource.id)!.doc.text}));
            for(const [id]of createdResources)if(!resources.some(resource=>resource.id===id))
                resources.push({id,text:sources.get(id)!.doc.text,generation:0,identity:digest(sources.get(id)!.doc.text)});
            planningScopes=plannedContexts();
            stages.push(...stage.sources.map(from=>({from,to:after})));
            if(changed){
                semanticOrigins?.advance(sourceContexts.map(context=>context.graph),owners,sourceLocations(sources));
                // The final stage is validated after its complete planned
                // output is emitted, including reviewed 3.2 fallback fields.
                if(stageIndex+1<batches.length)await validate(resources,input.root);
            }
        }catch(error){
            refused(error,{resource:input.root,pointer:''});
        }
    }
    const status=():MigrationDisposition=>problems.some(problem=>problem.reason!=='decision')?'blocked':problems.length?'requires-decision':'faithfully-convertible';
    const common=()=>{
        for(const [id,choice]of Object.entries(decisions)) {
            if(!decisionChoices.has(id))throw new SourceError('migration.decisions.stale','A supplied decision does not belong to this captured migration graph and target');
            if(!decisionChoices.get(id)!.includes(String(choice)))throw new SourceError('migration.decisions.choice','Choose a listed migration decision');
        }
        return ({version:1,snapshot:input.snapshot,producer:'busyapi-native-migration',producerVersion:migrationProducerVersion,from,target,stages,entryRoutes:entryMigrationRoutes(initial.graph.specifications,target),status:status(),complete:!problems.length,problems,acceptedDecisions:[...accepted],presentationChanges,parameterChanges:[...parameterChanges.values()],
        affectedResources:input.resources.map(resource=>({resource:resource.id,generation:resource.generation,identity:resource.identity})),
        affectedConfiguration:input.configuration?{resource:input.configuration.id,generation:input.configuration.generation,identity:input.configuration.identity}:null,
        affectedExampleResources:exampleOwnership,exampleOutputs:[],coverage:{source:'captured-native-graph',target:'native-structure-and-schema-evaluation',externalConsumers:'Only captured resources and their established connections are known'}});
    };
    if(problems.length)return {...common(),changes:[],outputs:[]};
    try{if(!directOccurrencePublication)(onlyCompiledOutput?workingCapture:createGraph({...input,resources})).graph.assertReferenceEditsSupported();}
    catch(error){refused(error,{resource:input.root,pointer:''});}
    if(problems.length)return {...common(),changes:[],outputs:[]};
    // This capture is immutable throughout publication planning. Family
    // transformations have finished; every relocation field is emitted once.
    let directFinal:Readonly<{capture:ReturnType<typeof createGraph>;contexts:readonly DocumentContext[];resources:Resource[];markdown:ReturnType<typeof planCapturedMigrationMarkdown>;examples:ReturnType<MigrationExamples['plan']>}>|undefined;
    if(directOccurrencePublication&&occurrenceOutput)try{
        const targets=markdownContexts.flatMap(source=>occurrenceOutput!.capturedBindings(source.namespace,source.original,source.scope).filter(binding=>binding.kind!==undefined).map(binding=>({
            source,location:binding.location,kind:binding.kind!,namespace:occurrenceOutput!.identifiers.get(source.namespace)!,bases:[binding.base],value:source.value,literal:binding.literal,
        })));
        const markdown=planCapturedMigrationMarkdown(markdownContexts,targets,issue),values=new Map(markdown.map(item=>[key(item.field.output.resource,item.field.output.pointer),item.field.value]));
        const copied=externalExamples!.plan((location,namespace,scope)=>occurrenceOutput!.capturedBindings(namespace,location,scope),
            input.destination,occurrenceOutput.paths.values(),retiredExampleLocators);
        for(const field of copied.fields){
            const at=key(field.output.resource,field.output.pointer);
            if(values.has(at)&&values.get(at)!==field.value)throw new SourceError('migration.emission','Two features claim different values for one final occurrence');
            values.set(at,field.value);
        }
        if(!problems.length){
            const emitted=occurrenceOutput.emit(values).map(document=>({id:document.resource,text:document.text,generation:0,identity:digest(document.text),aliases:[document.resource]}));
            const capture=createGraph({...input,root:occurrenceOutput.identifiers.get(input.root)!,resources:emitted,exampleResources:copied.resources});
            // Final occurrences already select their original interpretations.
            // Contextual dynamic populations are proved per entry below;
            // they do not require mutable physical-owner specialization.
            const contexts=migrationDocumentContexts({...input,root:capture.graph.root,resources:emitted},capture,issue,true);
            for(const context of contexts)context.graph.assertReferenceEditsSupported();
            directFinal={capture,contexts,resources:emitted,markdown,examples:copied};
        }
    }catch(error){refused(error,{resource:input.root,pointer:''});}
    if(problems.length)return {...common(),changes:[],outputs:[]};
    const context=directFinal?.capture??(onlyCompiledOutput?workingCapture:createGraph(capturedInput(resources)));
    const sourceOwnerContexts=directFinal?.contexts??(onlyCompiledOutput?workingContexts:migrationDocumentContexts(capturedInput(resources),context,issue)),sourceOwnerGraphs=sourceOwnerContexts.map(context=>context.graph);
    const defaultMappings:MigrationDefaultMapping[]=[];
    if(target.family==='3.2'&&!directFinal)try{for(const captured of sourceOwnerContexts)defaultMappings.push(...await planMigrationDiscriminatorDefaults(
        {...input,resources},captured,issue,choose,location=>{
            const source=sourceLocation(location.resource,location.pointer);
            const value=original.get(source.resource)!.dataNode(source.pointer)?.value;
            const name=typeof value?.title==='string'?value.title:segments(source.pointer).at(-1)??new URL(source.resource).pathname.split('/').at(-1)??'#';
            return {...source,label:Array.from(name||'#'+source.pointer).slice(0,240).join('')};
        }));}
    catch(error){refused(error,{resource:input.root,pointer:''});}
    if(problems.length)return {...common(),changes:[],outputs:[]};
    const paths=directFinal?new Map(occurrenceOutput!.paths):new Map(resources.map(resource=>[resource.id,(resource.id===input.root?'openapi':(context.graph.specifications.has(resource.id)?'openapi-':'resources/')+digest(resource.id).slice(0,24))+'.'+context.docs.get(resource.id)!.format]));
    if(new Set(paths.values()).size!==paths.size)throw new SourceError('migration.destination.collision','Migrated resources need distinct output names');
    const identifiers=directFinal?new Map(occurrenceOutput!.identifiers):new Map([...paths].map(([id,path])=>[id,new URL(path,input.destination).href]));
    if(!directFinal)for(const [source,destination]of identifiers)relocatedResources.set(destination,source);
    if([...identifiers.values()].some(id=>initial.graph.identities.has(id)))throw new SourceError('migration.destination','The output would replace a captured source identity');
    const outputRoot=identifiers.get(input.root)!;
    let relocation:ReturnType<typeof planMigrationRelocation>;
    let plannedMarkdown:ReturnType<typeof planMigrationMarkdown>=[];
    let exampleOutputs:readonly MigrationExampleCopy[]=[],outputExampleResources:readonly ExternalExampleResourcePacket[]=[],inlineExampleProofs:readonly MigrationInlineExampleProof[]=[];
    let outputResources:Resource[]=[];
    const mappings=new Map<string,string>();
    let copiedMappings:ReadonlyMap<string,string>=new Map();
    let copiedFields:readonly RelocationField[]=[];
    const mappedCapturedLocations=(location:SourceLocation,namespace:string,scope:GraphScope|undefined)=>occurrenceOutput&&compiledNamespaces.has(namespace)?
        occurrenceOutput.capturedLocations(namespace,location,scope):semanticOrigins?.locations(namespace,location,scope)??[];
    try{
        if(directFinal){
            relocation={fields:[],coordinates:{location:location=>location,sourcePointer:(_resource,pointer)=>pointer,scope:(_graph,scope)=>scope,bases:(_graph,scope)=>[scope.base]}};
            plannedMarkdown=directFinal.markdown;outputResources=directFinal.resources;
            const copied=directFinal.examples;exampleOutputs=copied.outputs;outputExampleResources=copied.resources;inlineExampleProofs=copied.inlined;copiedMappings=copied.mappings;
        }else{
        relocation=planMigrationRelocation(sourceOwnerGraphs,identifiers,target,schemaRegistryIds,defaultMappings,capturedSecurityNames());
        outputSourcePointer=relocation.coordinates.sourcePointer;
        const retainedMarkdown=markdownContexts.filter(context=>!omittedMarkdownOwners.has(key(context.owner.resource,context.owner.pointer)));
        plannedMarkdown=planMigrationMarkdown(retainedMarkdown,context.graph,mappedCapturedLocations,issue,relocation.coordinates.location,
            relocation.coordinates.bases,sourceOwnerGraphs,identifiers);
        const copied=externalExamples!.relocate(context.graph,mappedCapturedLocations,input.destination,paths.values(),sourceOwnerGraphs,retiredExampleLocators,
            relocation.coordinates.location,relocation.coordinates.bases);
        exampleOutputs=copied.outputs;outputExampleResources=copied.resources;inlineExampleProofs=copied.inlined;copiedMappings=copied.mappings;copiedFields=copied.fields;
        }
        for(const [resource,path]of paths){
            const current=directFinal?identifiers.get(resource)!:resource;
            const scope=context.graph.scope(current,''),value=context.docs.get(current)!.root.value;
            const declared=scope.kind==='schema'&&typeof value?.$id==='string'||scope.kind==='root'&&scope.family==='3.2'&&typeof value?.$self==='string';
            mappings.set(declared?scope.base:identifiers.get(resource)!,path);
        }
        for(const [uri,path]of copiedMappings){
            if(mappings.has(uri)&&mappings.get(uri)!==path)throw new SourceError('migration.example.identity','An example URI conflicts with a contract mapping');
            mappings.set(uri,path);
        }
        if(mappings.size>256)throw new SourceError('limit.migration.mappings','The migrated identity map exceeds the configured 256 URI mappings');
        if(!directFinal){
        const fields=new Map<string,RelocationField>();
        for(const field of [...relocation.fields,...plannedMarkdown.map(item=>item.field),...copiedFields]){
            const id=JSON.stringify([field.source.resource,field.source.pointer,field.kind]),previous=fields.get(id);
            if(previous&&JSON.stringify(previous.value)!==JSON.stringify(field.value)){
                const range=context.docs.get(field.source.resource)!.dataNode(field.source.pointer)?.range??context.docs.get(field.source.resource)!.root.range;
                throw new SourceError('migration.emission','Two features claim different values for one output occurrence',range,'unsupported',{...field.source,range});
            }
            fields.set(id,field);
        }
        outputResources=resources.map(resource=>{
            const values=new Map<string,unknown>(),names=new Map<string,string>();
            for(const field of fields.values())if(field.source.resource===resource.id){
                if(field.kind==='name')names.set(field.source.pointer,field.value as string);else values.set(field.source.pointer,field.value);
            }
            const emitted=emitMigrationDocument(context.docs.get(resource.id)!,values,names);
            for(const pointer of emitted.changed){const original=sourceLocation(resource.id,pointer);presentationChanges.push({resource:original.resource,pointer:original.pointer});}
            const id=identifiers.get(resource.id)!;
            return {...resource,id,text:emitted.text,identity:digest(emitted.text),aliases:[id],generation:0};
        });
        }
    }catch(error){refused(error,{resource:input.root,pointer:''});}
    if(problems.length)return {...common(),changes:[],outputs:[]};
    const mappedSemanticOutputLocations=(location:SourceLocation,namespace:string,scope:GraphScope|undefined)=>mappedCapturedLocations(location,namespace,scope).map(relocation.coordinates.location);
    // The first parsed output is the complete emitted output. It receives no
    // occurrence seeds, transient source aliases or subsequent source repairs.
    const finalInput={...input,root:outputRoot,resources:outputResources,exampleResources:outputExampleResources};
    const finalContext=directFinal?.capture??createGraph(finalInput);
    const finalOwnerContexts=directFinal?.contexts??migrationDocumentContexts(finalInput,finalContext,issue);
    try{
        for(const graph of finalOwnerContexts.map(context=>context.graph)){proveMigrationExamples(graph,exampleOutputs,outputExampleResources);proveInlinedMigrationExamples(graph,inlineExampleProofs);}
        proveMigrationMarkdown(plannedMarkdown,finalOwnerContexts.map(context=>context.graph),issue);
    }catch(error){refused(error,{resource:input.root,pointer:''});}
    await validate(outputResources,outputRoot,'target',outputExampleResources,finalOwnerContexts);
    const coldResources=()=>outputResources.map(resource=>({...resource,aliases:[...mappings].filter(([,path])=>new URL(path,input.destination).href===resource.id).map(([uri])=>uri).sort()}));
    const ownerKey=(at:{resource:string;pointer:string;kind:string})=>JSON.stringify([at.resource,at.pointer,at.kind]);
    const deliveredOwners=new Set([...migrationScopes(finalOwnerContexts.map(context=>context.graph))].map(ownerKey));
    const securityBindings:SecurityBindingChange[]=[];
    const credentialHeaders=new Set<string>();
    const serverConfiguration=new Map<string,MigrationConfigurationProjection>();
    const serverRequirements=new Map<string,Set<string>>(),serverContexts:MigrationServerSelectionContext[]=[];
    const alternativeChoices=new Map<number,ReadonlySet<number>>(),alternativeBounds:{before:number;after:number}[]=[];
    try {
        for(const context of initialContexts){
            const root=context.graph.root,output=identifiers.get(root)!,targetGraph=finalOwnerContexts.find(context=>context.graph.root===output)!.graph;
            const mapped=(location:SourceLocation,scope:GraphScope|undefined)=>mappedSemanticOutputLocations(location,root,scope);
            // A library's Path Item or media child can now live in an owner entered only
            // by another delivered entry. Prove its original namespace's
            // independent native interpretation too. Admit only material
            // native roles already reached by ordinary delivered graph closure;
            // these maintenance occurrences never authorize an output owner
            // or an executable route. Final validation/cold reopening remain
            // unseeded and the operation bijection uses the ordinary graph.
            const independentOwners=new Map<string,SourceLocation&{kind:string}>();
            if(target.family==='2.0')for(const scope of context.graph.entryScopes())for(const at of mapped(scope,scope)){
                const occurrence={...at,kind:scope.kind},id=ownerKey(occurrence);
                if(!targetGraph.isEntryUse(occurrence)&&deliveredOwners.has(id))independentOwners.set(id,occurrence);
            }
            const ownerGraph=independentOwners.size?createGraph({...input,root:output,resources:outputResources,
                occurrences:[...independentOwners.values()]}).graph:targetGraph;
            const operationPairs=migrationOperationPairs(context.graph,targetGraph,mapped,issue);
            const parameterProfiles=await proveMigrationParameterSerialization(context.graph,ownerGraph,mapped,issue,input.exampleResources,outputExampleResources);
            for(const change of parameterProfiles.changes){
                if(parameterChanges.size>=4096)throw new SourceError('limit.migration.parameters','Parameter review exceeds 4096 captured occurrences');
                parameterChanges.set(JSON.stringify(change),change);
            }
            await prepareNamedMultipart([context.graph],target.family,input.exampleResources);
            const beforeProfiles=await prepareMigrationRequestProfiles(context.graph,input.resources,parameterProfiles.before,target.family,input.exampleResources),
                afterProfiles=await prepareMigrationRequestProfiles(targetGraph,outputResources,parameterProfiles.after,undefined,outputExampleResources);
            for(const {before,after}of operationPairs)if(before.role==='operation'&&
                beforeProfiles.get(before.occurrence)!==afterProfiles.get(after.occurrence))
                issue(before.source,'migration.invariant.request','The captured operation changed effective URLs, serialization, authentication, request media or responses','implementation');
            proveMigrationPositionalEncoding(context.graph,ownerGraph,mapped,issue);
            proveMigrationOperationMedia(context.graph,ownerGraph,mapped,issue);
            proveMigrationObjectMetadata(context.graph,ownerGraph,mapped,issue,parameterProfiles);
            serverContexts.push({source:context.graph,target:targetGraph,pairs:operationPairs,parameters:parameterProfiles,targetEntryName:root===input.root?'migrated':'resource_'+digest(root).slice(0,24)});
            proveMigrationConnections(context.graph,ownerGraph,mapped,issue,compiledNamespaces.has(root),occurrenceOutput&&compiledNamespaces.has(root)?{family:target.family,kind:reference=>occurrenceOutput!.referenceKind(context.graph,reference),ignoredBodies:occurrenceOutput.ignoredBodies.map(output=>output.proof),inactiveEncodings:occurrenceOutput.inactiveEncodings}:undefined);
            if(modernFamily(target.family))proveMigrationSchemaResources(context.graph,targetGraph,mapped,issue);
            const alternatives=migrationSecurityAlternativeProjection(context.graph,targetGraph,input.resources,mapped);
            alternativeBounds.push(...alternatives.bounds);
            for(const [index,choices]of alternatives.choices){
                const previous=alternativeChoices.get(index);
                alternativeChoices.set(index,previous?new Set([...previous].filter(index=>choices.has(index))):choices);
            }
            const bindings=new Map(ownerGraph.entryReferences().filter(reference=>reference.connection==='security').map(reference=>[
                key(reference.resource,reference.pointer+'/'+escape(reference.keyword)),reference]));
            for(const before of context.graph.entryReferences())if(before.connection==='security'){
                if(before.resolution==='resolved'){
                    const target=securityRequirementDefinition(context.graph,{resource:before.targetResource!,pointer:before.targetPointer!,kind:'security'});
                    const scheme=target&&context.docs.get(target.resource)!.dataNode(target.pointer)?.value;
                    if(scheme?.type==='apiKey'&&scheme.in==='header'&&typeof scheme.name==='string')credentialHeaders.add(scheme.name.toLowerCase());
                }
                const field={resource:before.resource,pointer:before.pointer+'/'+escape(before.keyword)};
                for(const location of mappedCapturedLocations(field,root,context.graph.referenceOwner(before))){
                    const after=bindings.get(key(relocation.coordinates.location(location).resource,relocation.coordinates.location(location).pointer));
                    if(after)securityBindings.push({root,before,after});
                }
            }
        }
    }catch(error){
        if(!(error instanceof SourceError))throw error;
        issue({resource:input.root,pointer:''},error.code,'Request invariants could not be established for this migration','implementation');
    }
    for(const {resource,pointer}of migrationPayloads(initial.graph)){
        const expected=sourceValueIdentity(original.get(resource)!,pointer);
        // Typed interpretations of a payload have separate semantic owners.
        // Exact data belongs to surviving literal occurrences, including data
        // inside copied schemas, rather than native objects copied from it.
        const locations=(onlyCompiledOutput&&occurrenceOutput?occurrenceOutput.capturedLocations(undefined,{resource,pointer}):origins.get(key(resource,pointer))??[]).filter(location=>{
            const output=relocation.coordinates.location(location),resource=output.resource;
            return finalContext.graph.literalContainer(resource,output.pointer)!==undefined||
                !finalContext.graph.scopesAt(resource,output.pointer).some(scope=>finalContext.graph.isEntryUse(scope)&&
                    (referenceKinds.has(scope.kind)||scope.kind==='operation'));
        });
        // Only an explicit, graph-bound omission decision can remove values
        // inside an ignored declaration. Originals remain independent inputs.
        if(ignoredBodyOmissions.some(location=>location.resource===resource&&(pointer===location.pointer||pointer.startsWith(location.pointer+'/'))))continue;
        if(!locations.length)issue({resource,pointer},'migration.invariant.payload','An authored payload or extension lost its captured source owner','implementation');
        for(const location of locations){
            const output=relocation.coordinates.location(location),node=finalContext.docs.get(output.resource)?.dataNode(output.pointer);
            if(!node||sourceValueIdentity(finalContext.docs.get(output.resource)!,output.pointer)!==expected)issue({resource,pointer},'migration.invariant.payload','An authored payload, default, enum or extension changed its exact value','implementation');
        }
    }
    if(problems.length)return {...common(),changes:[],outputs:[]};
    // Cold reopen proves that relative files and explicit identity mappings are
    // sufficient; no original-source disk access is a migration dependency.
    // Core sorts approved mappings before choosing a retrieval identity. Prove
    // the delivered manifest with that same ordering, not transient old aliases.
    for(const context of initialContexts){
        const root=context.graph.root,reopened=coldGraph(identifiers.get(root)!,coldResources());
        if(reopened.issues.length)issue({resource:root,pointer:''},'migration.reference.cold-reopen','The copied files and root identity mappings cannot reopen every captured dependency; a nested-resource relocation needs an additional mapping','implementation');
        try{proveMigrationExamples(reopened,exampleOutputs,outputExampleResources);proveInlinedMigrationExamples(reopened,inlineExampleProofs);proveMigrationMarkdown(plannedMarkdown.filter(item=>item.namespace===identifiers.get(root)),[reopened],issue);}
        catch(error){refused(error,{resource:root,pointer:''});}
    }
    if(problems.length)return {...common(),changes:[],outputs:[]};
    const baseManifest={version:1,roots:initialContexts.map(({graph})=>({name:graph.root===input.root?'migrated':'resource_'+digest(graph.root).slice(0,24),path:paths.get(graph.root)})),resourceMappings:Object.fromEntries([...mappings].sort(([a],[b])=>a.localeCompare(b)))};
    const changedBindings=securityBindings.filter(binding=>binding.before.value!==binding.after.value);
    if(changedBindings.length>4096){
        issue({resource:input.root,pointer:''},'limit.migration.security','Authentication review exceeds 4096 captured binding changes','implementation');
        return {...common(),changes:[],outputs:[]};
    }
    for(const binding of changedBindings)if(binding.before.value.length>65536||binding.after.value.length>65536||
        (binding.before.pointer+'/'+escape(binding.before.keyword)).length>65536)
        issue(binding.before,'limit.migration.security','An authentication review field exceeds its 64 KiB bound','implementation');
    if(problems.length)return {...common(),changes:[],outputs:[]};
    let configurationProjections:MigrationConfigurationProjection[]=[];
    try{
        for(const context of serverContexts)for(const change of proveMigrationServerSelections(context.source,context.target,input.resources,outputResources,configurationDoc,issue,
            context.pairs,context.targetEntryName,serverContexts)){
            const requirements=serverRequirements.get(change.pointer)??new Set<string>();requirements.add(change.after);serverRequirements.set(change.pointer,requirements);
            const previous=serverConfiguration.get(change.pointer),required=previous?.required?previous:change.required?change:undefined;
            if(required&&[...requirements].some(value=>value!==required.after))issue({resource:configurationDoc!.id,pointer:change.pointer},'migration.server.configured-selection',
                'One saved configuration selection requires incompatible settings across captured entries','target-representation');
            else serverConfiguration.set(change.pointer,required??change);
        }
        configurationProjections=[...serverConfiguration.values()].filter(change=>change.required).map(({pointer,before,after})=>({pointer,before,after}));
        configurationProjections.push(...await projectMigrationParameterConfiguration(serverContexts,configurationDoc,issue,input.exampleResources));
        configurationProjections.push(...await projectMigrationMultipartConfiguration(serverContexts,configurationDoc,issue,input.exampleResources));
        proveMigrationConfiguredOperationSelections(serverContexts,configurationDoc,configurationProjections,issue);
    }catch(error){refused(error,{resource:configurationDoc?.id??input.root,pointer:''});}
    if(problems.length)return {...common(),changes:[],outputs:[]};
    let configuration:ReturnType<typeof migrationSecurityConfiguration>;
    try{configuration=migrationSecurityConfiguration(input.configuration,securityBindings,baseManifest,credentialHeaders,
        {choices:alternativeChoices,bounds:alternativeBounds},configurationProjections,configurationDoc);}
    catch(error){refused(error,{resource:input.root,pointer:''});return {...common(),changes:[],outputs:[]};}
    const {manifestText,alternatives:configurationAlternatives}=configuration;
    const configurationBindings=changedBindings.map(({root,before,after})=>({
        root,resource:before.resource,pointer:before.pointer+'/'+escape(before.keyword),before:before.value,after:after.value}));
    const outputs=outputResources.map(resource=>({path:[...paths].find(([id])=>identifiers.get(id)===resource.id)![1],id:resource.id,text:resource.text,hasBom:input.resources.find((source:Resource)=>identifiers.get(source.id)===resource.id)?.hasBom===true,identity:digest(resource.text)})).sort((a,b)=>a.path.localeCompare(b.path));
    const changes=[...paths.keys()].map(resource=>{
        const source=original.get(resource),createdFrom=createdResources.get(resource);
        if(!source&&!createdFrom)throw new SourceError('migration.resource.owner','A planned resource has no captured or derived owner');
        const destination=identifiers.get(resource)!;
        const output=outputResources.find(output=>output.id===destination);
        if(!output)throw new SourceError('migration.resource.output','A reviewed resource has no validated output');
        return {resource,destination,before:source?.text??'',after:output.text,...(createdFrom?{createdFrom}:{})};
    });
    for(const decision of Object.keys(decisions))if(!accepted.has(decision))throw new SourceError('migration.decisions.stale','A supplied decision does not belong to this captured migration plan');
    return {...common(),entry:paths.get(input.root),outputRoot,outputs,exampleOutputs,changes,manifestText,manifestIdentity:digest(manifestText),configurationBindings,configurationAlternatives,configurationProjections,identity:digest(JSON.stringify([migrationProducerVersion,input.snapshot,target,outputs,exampleOwnership,exampleOutputs,manifestText,decisions])),validation:{complete:true,family:target.family},invariants:{operations:'bijective-semantic-owners-method-and-effective-url',requests:'effective-url-serialization-security-and-media',references:'canonical-target-relocation',examples:'exact-cst-values-and-captured-wire-bytes'}};
}
