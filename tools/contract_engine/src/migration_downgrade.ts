import type { GraphScope, GraphReference, ReferenceGraph } from './reference_graph';
import { type SourceLocation } from './source_plan';
import type { MigrationIssue } from './migration_schema';
import { escape, SourceError } from './document';
import { compileMigrationFormData, type MigrationFormDataOutput } from './migration_form_downgrade';
import type { MigrationFlatPlan } from './migration_flat_items';
import { formBinding } from './form_semantics';
import { isNativeFamily, modernFamily } from './specification';
import { planFlatOccurrence, migrationFlatValueJson } from './migration_flat_items';
import { capturedMigrationOccurrence, migrationValueOccurrence, type MigrationOutputOccurrence, type MigrationSchemaProjection } from './migration_occurrences';
import { commonMediaSchemaOccurrence, inactiveMigrationHeader } from './migration_media_schema';
import { compileMigrationMediaExamples, planFlatParameterMetadata, planFlatParameterContent, planIgnoredFlatHeader, type MigrationInlineExamples, type MigrationMediaExamplesOutput, type MigrationMediaExampleOwner } from './migration_object_metadata';
import type { MigrationMediaOccurrence } from './migration_media_objects';

/** Inspect a captured Schema reference chain before a Header/parameter loses
 * its schema wrapper. A referenced object is just as unrepresentable in a
 * Swagger flat Header as a directly declared object. No target role may be
 * invented by moving a schema $ref into a Header Reference Object position. */
function flatSchema(graph:ReferenceGraph,owner:GraphScope):unknown {
    let scope=graph.scopeAs(owner.resource,owner.pointer+'/schema','schema');
    const seen=new Set<string>();
    while(scope){
        const identity=scope.resource+'#'+scope.pointer;
        if(seen.has(identity))return;
        if(seen.size>=128)throw new SourceError('limit.migration.header','Flat schema inspection exceeds 128 references');
        seen.add(identity);
        const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        const reference=graph.referenceAs(scope.resource,scope.pointer,'$ref','schema');
        if(!reference)return value;
        if(modernFamily(scope.family)&&Object.keys(value).some(name=>name!=='$ref'))return value;
        if(reference.resolution!=='resolved')return;
        scope=graph.scopeAs(reference.targetResource!,reference.targetPointer!,'schema');
    }
}

export type MigrationFlatNativeOutput=Readonly<{
    occurrence?:MigrationOutputOccurrence;ignored:boolean;
    history:readonly Readonly<{source:SourceLocation;label:string}>[];preserved:readonly GraphScope[];
    replacement?:Readonly<{context:ReferenceGraph;application:GraphScope;scope:GraphScope;schema:GraphScope;
        proof:Readonly<{kind:'flat-native-declaration';plan:MigrationFlatPlan<MigrationOutputOccurrence>;chain:readonly GraphScope[]}>}>;
    inlinedReferences?:readonly Readonly<{context:ReferenceGraph;reference:GraphReference;target:GraphScope;complete:boolean}>[];
}>;

/** Emit the existing flat-field policy against intended native members.
 * Projected Parameters and ordinary Headers share collisions, exact fields,
 * Items and serialization; metadata selection stays with their original rule. */
export function compileMigrationFlatDeclaration(scope:GraphScope,declaration:Readonly<Record<string,any>>,
    parameter:Extract<MigrationOutputOccurrence,{kind:'captured'|'mapping'}>,plan:MigrationFlatPlan<MigrationOutputOccurrence>,
    issue:MigrationIssue):MigrationOutputOccurrence {
    const omitted=new Set([...(parameter.kind==='captured'?parameter.omitted??[]:[]),
        'schema','content','style','explode','deprecated','allowReserved','example','examples',
        ...(scope.kind==='header'?['required']:[]),...(scope.kind==='header'||declaration.in!=='query'?['allowEmptyValue']:[])]);
    const fields=new Map([...parameter.fields??[]].filter(([name])=>!omitted.has(name)));
    const authored=(name:string):MigrationOutputOccurrence|undefined=>{
        if(parameter.kind==='mapping')return parameter.fields.get(name);
        if(parameter.omitted?.has(name))return;
        return parameter.fields?.get(name)??(parameter.document.dataNode(parameter.pointer+'/'+escape(name))?
            capturedMigrationOccurrence(parameter.document,parameter.pointer+'/'+escape(name),{context:parameter.context,scope:parameter.scope}):undefined);
    };
    const literal=migrationFlatValueJson;
    const render=(plan:MigrationFlatPlan<MigrationOutputOccurrence>,root=true):MigrationOutputOccurrence=>{
        const values=new Map<string,MigrationOutputOccurrence>();
        for(const [name,value]of plan.fields){
            if(root&&name==='collectionFormat'&&plan.type==='array')continue;
            const existing=root?authored(name):undefined;
            if(existing&&literal(existing)!==literal(value)){
                issue(scope,'migration.parameter.annotation-collision','The Schema Object and flat declaration have different '+name+' values with no single faithful target field','target-representation');continue;
            }
            const origins=existing?.kind==='captured'?[{document:existing.document,pointer:existing.pointer,context:existing.context,scope:existing.scope}]:existing?.origin?[existing.origin]:[];
            values.set(name,origins.length?{...value,origins:[...value.origins??[],...origins]}:value);
        }
        if(plan.items)values.set('items',render(plan.items,false));
        return {kind:'mapping',fields:values};
    };
    const compiled=render(plan) as Extract<MigrationOutputOccurrence,{kind:'mapping'}>;
    for(const [name,value]of compiled.fields)fields.set(name,value);
    const style=declaration.content?declaration.in==='query'?'form':'simple':declaration.style??(['query','cookie'].includes(declaration.in)?'form':'simple'),explode=declaration.explode??style==='form';
    if(plan.type==='array'){
        const format=style==='simple'?'csv':style==='form'?explode?'multi':'csv':style==='spaceDelimited'?'ssv':style==='pipeDelimited'?'pipes':undefined;
        if(['spaceDelimited','pipeDelimited'].includes(style)&&explode)issue(scope,'migration.parameter.style-proof','An exploded delimited array has no defined equivalent Swagger serialization certificate','unavailable-proof');
        if(!format||format==='multi'&&!['query','formData'].includes(declaration.in))issue(scope,'migration.parameter.style','This style/explode combination cannot be faithfully represented by Swagger collectionFormat','target-representation');
        else{
            const authored=plan.fields.get('collectionFormat');
            if(authored&&literal(authored)!==JSON.stringify(format))issue(scope,'migration.parameter.annotation-collision','The Schema Object and flat declaration have different collectionFormat values with no single faithful target field','target-representation');
            else fields.set('collectionFormat',authored??migrationValueOccurrence(format));
        }
    }else if(!['simple','form'].includes(style))issue(scope,'migration.parameter.style','This primitive parameter serialization is unavailable in Swagger','target-representation');
    return parameter.kind==='captured'?{...parameter,fields,omitted,nativeKind:scope.kind}:
        {...parameter,fields,nativeKind:scope.kind};
}

/** Ordinary Header/Parameter presentation consumes the same original metadata
 * policy and concrete-field compiler. It never acquires a material owner or
 * reparses a lowered document. Parameter use sites retain references; Swagger's
 * definitions map and Headers require a concrete final occurrence. */
export function compileFlatNativeOutput(context:ReferenceGraph,scope:GraphScope,issue:MigrationIssue,
    schemaOutput:(scope:GraphScope)=>MigrationOutputOccurrence):MigrationFlatNativeOutput|undefined {
    if(scope.kind!=='header'&&scope.kind!=='parameter')return;
    const original=context.docs.get(scope.resource)!.dataNode(scope.pointer)!.value;
    const parameterAlias=scope.kind==='parameter'&&/^\/components\/parameters\/[^/]+$/.test(scope.pointer)&&
        typeof original?.$ref==='string'&&Object.keys(original).length===1;
    if(scope.kind==='parameter'&&typeof original?.$ref==='string'&&!parameterAlias)return;
    const history:{source:SourceLocation;label:string}[]=[],preserved:GraphScope[]=[];
    if(scope.kind==='header'&&inactiveMigrationHeader(context,scope)&&!context.entryReferences().some(reference=>
        reference.kind==='header'&&reference.resolution==='resolved'&&reference.targetResource===scope.resource&&reference.targetPointer===scope.pointer)){
        const ignored=planIgnoredFlatHeader(context,scope);preserved.push(...ignored.preserved);history.push(ignored.history);
        return Object.freeze({ignored:true,history:Object.freeze(history),preserved:Object.freeze(preserved)});
    }
    let terminal=scope;let description:Readonly<{source:SourceLocation;scope:GraphScope}>|undefined;
    const chain:GraphScope[]=[scope],references:{reference:GraphReference;target:GraphScope}[]=[];
    if(scope.kind==='header'||parameterAlias){
        const seen=new Set<string>();
        const unavailable=()=>issue(scope,scope.kind==='header'?'migration.header.reference':'migration.parameter.alias',
            scope.kind==='header'?'The captured Header chain has no bounded concrete target':'This reusable Parameter alias has no captured concrete target','source-incomplete');
        while(typeof context.docs.get(terminal.resource)!.dataNode(terminal.pointer)?.value?.$ref==='string'){
            const id=terminal.resource+'#'+terminal.pointer;
            if(seen.has(id)||seen.size>=128){unavailable();return;}
            seen.add(id);
            if(!description&&modernFamily(terminal.family)&&context.docs.get(terminal.resource)!.dataNode(terminal.pointer+'/description'))
                description={source:{resource:terminal.resource,pointer:terminal.pointer+'/description'},scope:terminal};
            if(Object.keys(context.docs.get(terminal.resource)!.dataNode(terminal.pointer)!.value).some(name=>name!=='$ref'))
                history.push({source:terminal,label:'native_reference'});
            const reference=context.referenceAs(terminal.resource,terminal.pointer,'$ref',scope.kind);
            const target=reference?.resolution==='resolved'?context.scopeAs(reference.targetResource!,reference.targetPointer!,scope.kind):undefined;
            if(!target){unavailable();return;}
            references.push({reference:reference!,target});chain.push(target);terminal=target;
        }
    }
    const document=context.docs.get(terminal.resource)!,declaration=document.dataNode(terminal.pointer)!.value;
    if(scope.kind==='parameter'&&!['query','path','header'].includes(declaration.in)){
        issue(scope,'migration.parameter.location','Swagger has no '+declaration.in+' parameter location','target-representation');return;
    }
    const metadata=planFlatParameterMetadata(context,scope,declaration,issue,terminal);history.push(...metadata.history);
    const content=declaration.content?planFlatParameterContent(context,scope,issue,terminal):undefined;
    if(declaration.content&&!content)return;
    if(content){history.push({source:content.history,label:'parameter_content'});preserved.push(...content.preserved);}
    const sourceSchema=content?.schema??context.scopeAs(terminal.resource,terminal.pointer+'/schema','schema');
    const shape=flatSchema(context,terminal) as {type?:unknown}|undefined;
    if(shape?.type==='object'||Array.isArray(shape?.type)){
        issue(scope,'migration.parameter.type','Swagger flat parameters cannot represent this schema type','target-representation');return;
    }
    if(!sourceSchema){issue(scope,'migration.parameter.schema','Swagger requires a concrete flat primitive declaration','implementation');return;}
    const plan=planFlatOccurrence(context,[sourceSchema],schemaOutput(sourceSchema),issue,{omitExamples:metadata.omitSchemaExamples});
    if(!plan){if(!declaration.content)issue(scope,'migration.parameter.schema','Swagger requires a concrete flat primitive declaration','implementation');return;}
    if(content&&!content.types.includes(plan.type)){
        issue(scope,'migration.parameter.content-domain','This content value requires quoting, framing or a decoder absent from a flat Swagger scalar declaration','target-representation');return;
    }
    preserved.push(sourceSchema);
    const parameter:Extract<MigrationOutputOccurrence,{kind:'captured'}>={
        ...capturedMigrationOccurrence(document,terminal.pointer,{context,scope:terminal}) as Extract<MigrationOutputOccurrence,{kind:'captured'}>,
        ...(description?{fields:new Map([['description',capturedMigrationOccurrence(context.docs.get(description.source.resource)!,description.source.pointer,{context,scope:description.scope})]]),
            application:{identity:JSON.stringify(['native-reference-description',scope.kind,context.root,scope.resource,scope.pointer]),omitted:['description']}}:{}),
        ...(scope!==terminal?{origins:[{document:context.docs.get(scope.resource)!,pointer:scope.pointer,context,scope,complete:true}]}:{}),
    };
    const occurrence=compileMigrationFlatDeclaration(scope,declaration,parameter,plan,issue);
    const descriptions:(SourceLocation|undefined)[]=[];
    let effective=document.dataNode(terminal.pointer+'/description')?{resource:terminal.resource,pointer:terminal.pointer+'/description'}:undefined;
    for(let index=chain.length-1;index>=0;index--){
        const owner=chain[index];
        if(index<chain.length-1&&modernFamily(owner.family)&&context.docs.get(owner.resource)!.dataNode(owner.pointer+'/description'))
            effective={resource:owner.resource,pointer:owner.pointer+'/description'};
        descriptions[index]=effective;
    }
    const same=(left:SourceLocation|undefined,right:SourceLocation|undefined)=>left?.resource===right?.resource&&left?.pointer===right?.pointer;
    return Object.freeze({occurrence,ignored:false,history:Object.freeze(history),preserved:Object.freeze(preserved),
        replacement:Object.freeze({context,application:scope,scope:terminal,schema:sourceSchema,proof:Object.freeze({kind:'flat-native-declaration',plan,chain:Object.freeze(chain)})}),
        inlinedReferences:Object.freeze(references.map(({reference,target},index)=>Object.freeze({context,reference,target,complete:same(descriptions[0],descriptions[index+1])})))});
}

export type MigrationNativeMediaOutput=Readonly<{
    occurrence:MigrationOutputOccurrence;
    history:MigrationMediaExamplesOutput['history'];preserved:readonly GraphScope[];
    inlined:MigrationMediaExamplesOutput['inlined'];literalProofs:MigrationMediaExamplesOutput['literalProofs'];
    replacement:Readonly<{context:ReferenceGraph;application:GraphScope;scope:GraphScope;
        proof:Readonly<{kind:'request-body-parameter'|'native-response';chain:readonly GraphScope[];
            selectedMedia?:MigrationMediaExamplesOutput['media'][number];media:MigrationMediaExamplesOutput['media'];
            required?:Readonly<{source:SourceLocation;value:boolean}>}>}>;
    inlinedReferences:readonly Readonly<{context:ReferenceGraph;reference:GraphReference;target:GraphScope;complete:boolean}>[];
}>;

/** A native Body/Response is emitted from its original terminal declaration.
 * The media proof has already selected exact examples and intended Schemas;
 * this step only qualifies their single Swagger schema and native membership.
 * FormData has its separate, shared field-language proof and emitter. */
export function compileMigrationNativeMediaOutput(context:ReferenceGraph,scope:GraphScope,prepared:MigrationMediaExamplesOutput,
    issue:MigrationIssue,callbacks:Readonly<{native:(context:ReferenceGraph,scope:GraphScope)=>MigrationOutputOccurrence}>):MigrationNativeMediaOutput|undefined {
    if(scope.kind!=='request-body'&&scope.kind!=='response')return;
    const request=scope.kind==='request-body',chain:GraphScope[]=[],references:{reference:GraphReference;target:GraphScope}[]=[],seen=new Set<string>();
    const history:MigrationMediaExamplesOutput['history'][number][]=[...prepared.history];
    let terminal=scope;
    while(true){
        const id=terminal.resource+'#'+terminal.pointer;
        if(seen.has(id)||seen.size>=128){issue(scope,request?'migration.body.reference':'migration.response.reference',
            'The captured '+(request?'RequestBody':'Response')+' chain has no bounded concrete target','source-incomplete');return;}
        seen.add(id);chain.push(terminal);
        const node=context.docs.get(terminal.resource)!.dataNode(terminal.pointer)!;
        if(typeof node.value?.$ref!=='string')break;
        if(node.children.size>1)history.push({source:terminal,label:'native_reference'});
        const reference=context.referenceAs(terminal.resource,terminal.pointer,'$ref',scope.kind);
        const target=reference?.resolution==='resolved'?context.scopeAs(reference.targetResource!,reference.targetPointer!,scope.kind):undefined;
        if(!target){issue(scope,request?'migration.body.reference':'migration.response.reference',
            'The captured '+(request?'RequestBody':'Response')+' chain has no bounded concrete target','source-incomplete');return;}
        references.push({reference:reference!,target});terminal=target;
    }
    const document=context.docs.get(terminal.resource)!,declaration=document.dataNode(terminal.pointer)!;
    if(request&&!isNativeFamily(terminal.family)){issue(scope,'migration.body.family','This request body has no supported owning specification family','source-incomplete');return;}
    if(request&&!prepared.media.length){issue(scope,'migration.body.content','Swagger cannot bind an active body Parameter to an empty set of request media','target-representation');return;}
    if(request&&prepared.media.some(media=>formBinding(terminal.family as '3.0'|'3.1'|'3.2',media.mediaType)!==undefined))return;
    const selected=commonMediaSchemaOccurrence(context,terminal,prepared.media);
    if(prepared.media.length&&selected===undefined){issue(scope,request?'migration.body.media-schema':'migration.response.media-schema',
        'Swagger has one '+(request?'body':'response')+' schema; no common captured schema certificate establishes these representations','unavailable-proof');return;}
    const chosen=selected===undefined?undefined:prepared.media[selected],fields=new Map<string,MigrationOutputOccurrence>(),omitted=new Set(['content']),examples=new Map<string,MigrationOutputOccurrence>();
    if(chosen)fields.set('schema',chosen.schema??migrationValueOccurrence({}));
    if(request){fields.set('name',migrationValueOccurrence('body'));fields.set('in',migrationValueOccurrence('body'));}
    else{
        for(const media of prepared.media)if(media.example)examples.set(media.mediaType,Object.freeze({...media.example}));
        if(examples.size)fields.set('examples',Object.freeze({kind:'mapping',fields:examples}));
        if(declaration.children.has('links')){
            if(Object.keys(declaration.value.links).length)issue({resource:terminal.resource,pointer:terminal.pointer+'/links'},
                'migration.links','Swagger has no standard Link Object representation','target-representation');
            omitted.add('links');
        }
        const headers=context.scopeAs(terminal.resource,terminal.pointer+'/headers','header-map');
        if(headers)fields.set('headers',callbacks.native(context,headers));
    }
    const description=(from:number):SourceLocation|undefined=>{
        for(let index=from;index<chain.length-1;index++){
            const owner=chain[index];
            if(modernFamily(owner.family)&&context.docs.get(owner.resource)!.dataNode(owner.pointer+'/description'))
                return {resource:owner.resource,pointer:owner.pointer+'/description'};
        }
        return declaration.children.has('description')?{resource:terminal.resource,pointer:terminal.pointer+'/description'}:undefined;
    };
    const selectedDescription=description(0),same=(a:SourceLocation|undefined,b:SourceLocation|undefined)=>a?.resource===b?.resource&&a?.pointer===b?.pointer;
    const descriptionOverride=selectedDescription&&!same(selectedDescription,description(chain.length-1));
    if(descriptionOverride)fields.set('description',capturedMigrationOccurrence(context.docs.get(selectedDescription.resource)!,selectedDescription.pointer,{context,scope:chain.find(owner=>owner.resource===selectedDescription.resource&&owner.pointer+'/description'===selectedDescription.pointer)!}));
    const occurrence:MigrationOutputOccurrence={
        ...capturedMigrationOccurrence(document,terminal.pointer,{context,scope:terminal}) as Extract<MigrationOutputOccurrence,{kind:'captured'}>,
        fields,omitted,nativeKind:request?'parameter':'response',
        ...(descriptionOverride?{application:{identity:JSON.stringify(['native-media-reference-description',context.root,scope.resource,scope.pointer]),omitted:['description']}}:{}),
        origins:chain.slice(0,-1).map((owner,index)=>({document:context.docs.get(owner.resource)!,pointer:owner.pointer,context,scope:owner,
            complete:same(selectedDescription,description(index))})),
    };
    const preserved=new Set(prepared.preserved);
    for(const [index,media]of prepared.media.entries())if(index!==selected&&media.occurrence.schema)preserved.add(media.occurrence.schema);
    const required=request&&declaration.children.has('required')?Object.freeze({source:{resource:terminal.resource,pointer:terminal.pointer+'/required'},value:declaration.value.required as boolean}):undefined;
    return Object.freeze({occurrence,history:Object.freeze(history),preserved:Object.freeze([...preserved]),
        inlined:request?prepared.inlined:Object.freeze(prepared.inlined.map(record=>Object.freeze({...record,occurrence:examples.get(record.media)!}))),
        literalProofs:request?prepared.literalProofs:Object.freeze(prepared.literalProofs.map(proof=>Object.freeze({...proof,occurrence:examples.get(proof.media)!}))),
        replacement:Object.freeze({context,application:scope,scope:terminal,proof:Object.freeze({kind:request?'request-body-parameter':'native-response',chain:Object.freeze(chain),selectedMedia:chosen,media:prepared.media,required})}),
        inlinedReferences:Object.freeze(references.map(({reference,target},index)=>Object.freeze({context,reference,target,complete:same(selectedDescription,description(index+1))}))),
    });
}


export type MigrationRestrictedNativeInput=Readonly<
    {kind:'flat';scope:GraphScope;schemaRoots:readonly GraphScope[]}|
    {kind:'media';scope:GraphScope;owner:MigrationMediaExampleOwner}
>;
export type MigrationRestrictedNativeOutput=Readonly<
    {kind:'flat';scope:GraphScope;output:MigrationFlatNativeOutput}|
    {kind:'media';scope:GraphScope;output:MigrationNativeMediaOutput}|
    {kind:'form';scope:GraphScope;output:MigrationFormDataOutput}
>;

/** One native consumer batch over already acquired original owners. The
 * compiler supplies its actual intended Schema/native uses and owns caching
 * and placement. The two barriers are genuine dependencies: flat/media
 * consumers must see completed programs, including example-only projections.
 * Forms keep their own media-example refusal, not body-example coalescing. */
export async function compileMigrationRestrictedNativeOutput(context:ReferenceGraph,inputs:readonly MigrationRestrictedNativeInput[],
    issue:MigrationIssue,callbacks:Readonly<{
        schema:(context:ReferenceGraph,scope:GraphScope,projection?:MigrationSchemaProjection,use?:MigrationMediaOccurrence|GraphScope)=>MigrationOutputOccurrence;
        native:(context:ReferenceGraph,scope:GraphScope)=>MigrationOutputOccurrence;
        example:(context:ReferenceGraph,scope:GraphScope)=>MigrationOutputOccurrence;
        rawSchema:(context:ReferenceGraph,scope:GraphScope,use:MigrationMediaOccurrence)=>MigrationOutputOccurrence;
        drain:()=>Promise<void>;
        external?:MigrationInlineExamples;
    }>):Promise<readonly MigrationRestrictedNativeOutput[]> {
    const mediaOwners:MigrationMediaExampleOwner[]=[],ownerIndices=new Map<MigrationMediaExampleOwner,number>();
    const form=(input:Extract<MigrationRestrictedNativeInput,{kind:'media'}>)=>input.scope.kind==='request-body'&&
        input.owner.media.some(media=>isNativeFamily(input.owner.scope.family)&&formBinding(input.owner.scope.family,media.occurrence.mediaType)!==undefined);
    for(const input of inputs){
        if(input.kind==='flat')for(const root of input.schemaRoots)callbacks.schema(context,root,undefined,input.scope);
        else{
            for(const media of input.owner.media)if(media.occurrence.schema)
                callbacks.schema(context,media.occurrence.schema,undefined,media.occurrence);
            if(!form(input)&&!ownerIndices.has(input.owner)){ownerIndices.set(input.owner,mediaOwners.length);mediaOwners.push(input.owner);}
        }
    }
    await callbacks.drain();
    let prepared:readonly MigrationMediaExamplesOutput[]=[];
    if(mediaOwners.length){
        prepared=compileMigrationMediaExamples(context,mediaOwners,issue,{
            schema:(context,scope,projection,use)=>callbacks.schema(context,scope,projection,use),
            example:callbacks.example,external:callbacks.external,
        });
        await callbacks.drain();
    }
    const outputs:MigrationRestrictedNativeOutput[]=[];
    for(const input of inputs){
        if(input.kind==='flat'){
            const output=compileFlatNativeOutput(context,input.scope,issue,scope=>callbacks.schema(context,scope,undefined,input.scope));
            if(output)outputs.push(Object.freeze({kind:'flat',scope:input.scope,output}));
        }else if(form(input)){
            const output=compileMigrationFormData(context,input.scope,issue,{
                schema:(scope,projection)=>callbacks.schema(context,scope,projection,input.scope),
                rawSchema:(scope,use)=>callbacks.rawSchema(context,scope,use),
                media:input.owner.media.map(media=>({...media,
                    schema:media.occurrence.schema?callbacks.schema(context,media.occurrence.schema,undefined,media.occurrence):undefined})),
            });
            if(output)outputs.push(Object.freeze({kind:'form',scope:input.scope,output}));
        }else{
            const output=compileMigrationNativeMediaOutput(context,input.scope,prepared[ownerIndices.get(input.owner)!],issue,{native:callbacks.native});
            if(output)outputs.push(Object.freeze({kind:'media',scope:input.scope,output}));
        }
    }
    return Object.freeze(outputs);
}
