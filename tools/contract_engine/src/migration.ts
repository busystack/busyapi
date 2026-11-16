import type {ExternalExampleResourcePacket} from './external_examples';
import {referenceKinds} from './contexts';
import {createHash} from 'node:crypto';
import {analyse,createGraph,parseResource,Resource} from './engine';
import {SourceDocument,SourceError,escape,segments} from './document';
import {specificationDeclaration,modernFamily} from './specification';
import {SourceLocation,sourceValueIdentity} from './source_plan';
import {MigrationProblem,MigrationIssue,type MigrationChoose,type MigrationIssueLocation} from './migration_schema';
import {migrationPayloads} from './migration_payloads';
import {planSwaggerUpgrade} from './migration_swagger';
import {compileMigrationOutput} from './migration_output';
import {checkReusableSwaggerTargets} from './migration_reusable_targets';
import {evaluateSchemas} from './schema_evaluation';
import {coldGraph} from './reference_selection';
import type {GraphScope} from './reference_graph';
import {captureMigrationMarkdown,planCapturedMigrationMarkdown,proveMigrationMarkdown} from './migration_markdown';
import {proveMigrationPositionalEncoding,prepareMigrationRequestProfiles,migrationOperationPairs,migrationSecurityAlternativeProjection,proveMigrationOperationMedia,proveMigrationObjectMetadata,proveMigrationServerSelections} from './migration_invariants';
import {prepareNamedMultipart} from './migration_named_multipart';
import {projectMigrationMultipartConfiguration} from './migration_multipart_configuration';
import {checkOperationTarget,checkRequestBodyTarget} from './migration_operation';
import {checkSecurityRequirementTarget} from './migration_security';
import {migrationDocumentContexts,proveMigrationConnections,type DocumentContext} from './migration_documents';
import {entryMigrationRoutes} from './migration_routes';
import {planMigrationDiscriminatorDefaults,type MigrationDefaultMapping} from './migration_discriminator_defaults';
import {planSwaggerDispatch} from './migration_discriminator';
import {MigrationExamples,proveMigrationExamples,proveInlinedMigrationExamples,type MigrationInlineExampleProof} from './migration_examples';
import {proveMigrationSchemaResources} from './migration_schema_resource_contexts';
import {proveMigrationConfiguredOperationSelections,type MigrationConfigurationProjection,type MigrationServerSelectionContext} from './migration_server_configuration';
import {securityConfigurationNames,type SecurityBindingChange} from './security_configuration';
import {migrationSecurityConfiguration} from './migration_security_configuration';
import {securityRequirementDefinition} from './security_requirements';
import {proveMigrationParameterSerialization,type MigrationParameterChange} from './migration_parameter_serialization';
import {projectMigrationParameterConfiguration} from './migration_parameter_configuration';

const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const migrationProducerVersion='107';
const key=(resource:string,pointer:string)=>JSON.stringify([resource,pointer]);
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

/** Compile captured original interpretations into final occurrences, then
 * emit once and prove the delivered native graph and its cold reopen. */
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
    const resources=input.resources;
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
    const createdResources=new Map<string,string>();
    let occurrenceOutput:Awaited<ReturnType<typeof compileMigrationOutput>>|undefined;
    const sourceLocation=(resource:string,pointer:string)=>{
        if(configurationDoc?.id===resource)return {resource,pointer,range:configurationDoc.dataNode(pointer)?.range??configurationDoc.root.range};
        const location=original.has(resource)?{resource,pointer}:occurrenceOutput?.sourceLocation({resource,pointer}),document=location&&original.get(location.resource);
        if(location&&document)return {...location,range:document.dataNode(location.pointer)?.range??document.root.range};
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
    const validate=async(values:Resource[],root:string,phase:'source'|'target'='target',exampleResources=input.exampleResources,captured?:readonly DocumentContext[])=>{
        const roots=captured?.map(context=>context.graph.root)??[root,...values.filter(value=>value.id!==root&&specificationDeclaration(parseResource(value).root.value).status==='supported').map(value=>value.id)];
        for(const root of roots){
            const capture={...input,resources:values,root,exampleResources},context=captured?.find(context=>context.graph.root===root)??createGraph(capture),analysis=analyse(capture,context),schemas=await evaluateSchemas(capture,undefined,context);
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
    await validate(resources,input.root,'source',input.exampleResources,initialContexts);
    if(!problems.length)try{checkReusableSwaggerTargets(initialContexts.map(context=>context.graph),target.family,issue);}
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
        for(const context of initialContexts)
            capturedDefaults.push(...await planMigrationDiscriminatorDefaults(input,context,issue,choose,originalDiscriminatorChoice));
    }catch(error){refused(error,{resource:input.root,pointer:''});}
    if(!problems.length)try{
        const graphs=initialContexts.map(context=>context.graph),native=target.family==='2.0'?{contexts:graphs,models:[],flat:[],operations:[],roots:[],security:[],parameterArrays:[],parameterMaps:[],media:{bodies:[],responses:[]}}:planSwaggerUpgrade(initial.graph,issue,graphs,target.family);
        if(!problems.length){
            occurrenceOutput=await compileMigrationOutput(graphs,graphs.map(context=>({context,scope:context.scopeAs(context.root,'','root')!})),native,planSwaggerDispatch(target.family==='2.0'?[]:graphs),target.family,target.declaredVersion,issue,input.destination,
                {external:(location,namespace)=>externalExamples!.inlineCapture(location,namespace),resources:input.exampleResources??[],securityNames:capturedSecurityNames(),markdown:markdownContexts,defaultMappings:capturedDefaults,
                    directionDefaults:(graph,views)=>planMigrationDiscriminatorDefaults(input,initialContexts.find(context=>context.graph===graph)!,issue,choose,originalDiscriminatorChoice,views)});
            for(const [resource,origin]of occurrenceOutput.createdResources)createdResources.set(resource,origin);
            ignoredBodyOmissions.push(...occurrenceOutput.ignoredBodies.map(output=>output.history));
            for(const record of occurrenceOutput.origins)if(record.document.id!==record.location.resource||record.pointer!==record.location.pointer)
                presentationChanges.push({resource:record.document.id,pointer:record.pointer});
            for(const from of new Set(graphs.map(graph=>graph.family)))if(from!==target.family)stages.push({from,to:target.family});
        }
    }catch(error){refused(error,{resource:input.root,pointer:''});}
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
    // Final field spellings are selected before the sole emission and capture.
    let publication:Readonly<{capture:ReturnType<typeof createGraph>;contexts:readonly DocumentContext[];resources:Resource[];markdown:ReturnType<typeof planCapturedMigrationMarkdown>;examples:ReturnType<MigrationExamples['plan']>}>|undefined;
    if(!occurrenceOutput)throw new SourceError('migration.output','The captured source has no compiled final program');
    try{
        const targets=markdownContexts.flatMap(source=>occurrenceOutput!.capturedBindings(source.namespace,source.original,source.scope).filter(binding=>binding.kind!==undefined).map(binding=>({
            source,location:binding.location,kind:binding.kind!,namespace:occurrenceOutput!.identifiers.get(source.namespace)!,bases:[binding.base],value:source.value,literal:binding.literal,
        })));
        const markdown=planCapturedMigrationMarkdown(markdownContexts,targets,issue),values=new Map(markdown.map(item=>[key(item.field.output.resource,item.field.output.pointer),item.field.value]));
        const copied=externalExamples!.plan((location,namespace,scope)=>occurrenceOutput!.capturedBindings(namespace,location,scope),
            input.destination,occurrenceOutput.paths.values(),occurrenceOutput.inlineExamples);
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
            publication={capture,contexts,resources:emitted,markdown,examples:copied};
        }
    }catch(error){refused(error,{resource:input.root,pointer:''});}
    if(problems.length)return {...common(),changes:[],outputs:[]};
    if(!publication)throw new SourceError('migration.output','The final occurrence program was not emitted');
    const context=publication.capture;
    const paths=new Map(occurrenceOutput.paths);
    if(new Set(paths.values()).size!==paths.size)throw new SourceError('migration.destination.collision','Migrated resources need distinct output names');
    const identifiers=new Map(occurrenceOutput.identifiers);
    if([...identifiers.values()].some(id=>initial.graph.identities.has(id)))throw new SourceError('migration.destination','The output would replace a captured source identity');
    const outputRoot=identifiers.get(input.root)!;
    const plannedMarkdown=publication.markdown,outputResources=publication.resources;
    const copied=publication.examples,exampleOutputs=copied.outputs,outputExampleResources=copied.resources;
    const byteProofs=new Map<string,MigrationInlineExampleProof>();
    const mappings=new Map<string,string>();
    const mappedCapturedLocations=(location:SourceLocation,namespace:string,scope:GraphScope|undefined)=>occurrenceOutput!.capturedLocations(namespace,location,scope);
    try{
        for(const proof of [...copied.inlined,...occurrenceOutput.literalProofs]){
            const id=JSON.stringify([proof.location.resource,proof.location.pointer,proof.media]),previous=byteProofs.get(id);
            if(previous&&previous.base64!==proof.base64)throw new SourceError('migration.example.inline-bytes','One delivered example has conflicting captured entity-byte proofs',proof.source.range,'unsupported',proof.source);
            if(!previous)byteProofs.set(id,proof);
        }
        for(const [resource,path]of paths){
            const current=identifiers.get(resource)!;
            const scope=context.graph.scope(current,''),value=context.docs.get(current)!.root.value;
            const declared=scope.kind==='schema'&&typeof value?.$id==='string'||scope.kind==='root'&&scope.family==='3.2'&&typeof value?.$self==='string';
            mappings.set(declared?scope.base:identifiers.get(resource)!,path);
        }
        for(const [uri,path]of copied.mappings){
            if(mappings.has(uri)&&mappings.get(uri)!==path)throw new SourceError('migration.example.identity','An example URI conflicts with a contract mapping');
            mappings.set(uri,path);
        }
        if(mappings.size>256)throw new SourceError('limit.migration.mappings','The migrated identity map exceeds the configured 256 URI mappings');
    }catch(error){refused(error,{resource:input.root,pointer:''});}
    if(problems.length)return {...common(),changes:[],outputs:[]};
    const mappedSemanticOutputLocations=mappedCapturedLocations;
    const inlineExampleProofs=[...byteProofs.values()];
    // The first parsed output is the complete emitted output. It receives no
    // occurrence seeds, transient source aliases or subsequent source repairs.
    const finalContext=publication.capture,finalOwnerContexts=publication.contexts;
    try{
        for(const graph of finalOwnerContexts.map(context=>context.graph)){proveMigrationExamples(graph,exampleOutputs,outputExampleResources);proveInlinedMigrationExamples(graph,inlineExampleProofs);}
        proveMigrationMarkdown(plannedMarkdown,finalOwnerContexts.map(context=>context.graph),issue);
    }catch(error){refused(error,{resource:input.root,pointer:''});}
    await validate(outputResources,outputRoot,'target',outputExampleResources,finalOwnerContexts);
    const coldResources=()=>outputResources.map(resource=>({...resource,aliases:[...mappings].filter(([,path])=>new URL(path,input.destination).href===resource.id).map(([uri])=>uri).sort()}));
    const securityBindings:SecurityBindingChange[]=[];
    const credentialHeaders=new Set<string>();
    const serverConfiguration=new Map<string,MigrationConfigurationProjection>();
    const serverRequirements=new Map<string,Set<string>>(),serverContexts:MigrationServerSelectionContext[]=[];
    const alternativeChoices=new Map<number,ReadonlySet<number>>(),alternativeBounds:{before:number;after:number}[]=[];
    try {
        for(const context of initialContexts){
            const root=context.graph.root,output=identifiers.get(root)!,targetGraph=finalOwnerContexts.find(context=>context.graph.root===output)!.graph;
            const mapped=(location:SourceLocation,scope:GraphScope|undefined)=>mappedSemanticOutputLocations(location,root,scope);
            const ownerGraph=targetGraph;
            const representedParameters=new Map(occurrenceOutput.parameterGroups.filter(group=>group.context===context.graph).map(group=>[group.scope,group.outputs]));
            const mappedParameter=(location:SourceLocation,scope:GraphScope)=>scope.kind==='parameter'&&location.resource===scope.resource&&location.pointer===scope.pointer&&representedParameters.has(scope)?representedParameters.get(scope)!:mapped(location,scope);
            const operationPairs=migrationOperationPairs(context.graph,targetGraph,mapped,issue);
            const parameterProfiles=await proveMigrationParameterSerialization(context.graph,ownerGraph,mappedParameter,issue,input.exampleResources,outputExampleResources);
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
            proveMigrationObjectMetadata(context.graph,ownerGraph,mappedParameter,issue,parameterProfiles);
            serverContexts.push({source:context.graph,target:targetGraph,pairs:operationPairs,parameters:parameterProfiles,targetEntryName:root===input.root?'migrated':'resource_'+digest(root).slice(0,24)});
            proveMigrationConnections(context.graph,ownerGraph,mapped,issue,true,{family:target.family,kind:reference=>occurrenceOutput!.referenceKind(context.graph,reference),ignoredBodies:occurrenceOutput.ignoredBodies.map(output=>output.proof),inactiveEncodings:occurrenceOutput.inactiveEncodings,substitutions:occurrenceOutput.connectionSubstitutions,inactiveContent:occurrenceOutput.inactiveContent});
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
                    const after=bindings.get(key(location.resource,location.pointer));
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
        const locations=occurrenceOutput.capturedLocations(undefined,{resource,pointer}).filter(location=>{
            const output=location,resource=output.resource;
            return finalContext.graph.literalContainer(resource,output.pointer)!==undefined||
                !finalContext.graph.scopesAt(resource,output.pointer).some(scope=>finalContext.graph.isEntryUse(scope)&&
                    (referenceKinds.has(scope.kind)||scope.kind==='operation'));
        });
        // Only an explicit, graph-bound omission decision can remove values
        // inside an ignored declaration. Originals remain independent inputs.
        if(ignoredBodyOmissions.some(location=>location.resource===resource&&(pointer===location.pointer||pointer.startsWith(location.pointer+'/'))))continue;
        if(!locations.length)issue({resource,pointer},'migration.invariant.payload','An authored payload or extension lost its captured source owner','implementation');
        for(const location of locations){
            const output=location,node=finalContext.docs.get(output.resource)?.dataNode(output.pointer);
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
        configurationProjections=[...serverConfiguration.values()].filter(change=>change.required).map(({pointer,before,after,selector})=>({pointer,before,after,selector}));
        configurationProjections.push(...await projectMigrationParameterConfiguration(serverContexts,configurationDoc,issue,input.exampleResources));
        configurationProjections.push(...await projectMigrationMultipartConfiguration(serverContexts,configurationDoc,issue,input.exampleResources));
        proveMigrationConfiguredOperationSelections(serverContexts,configurationDoc,configurationProjections,issue);
        configurationProjections=configurationProjections.map(({selector,...change})=>change);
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
