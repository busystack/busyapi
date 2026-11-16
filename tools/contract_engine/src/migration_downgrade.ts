import type {GraphScope,GraphReference,ReferenceGraph} from './reference_graph';
import {SourcePlan,type SourceLocation} from './source_plan';
import type {MigrationIssue} from './migration_schema';
import {escape,SourceError,RawJsonValue} from './document';
import {planDowngradeFormBody,type MigrationFormBodyPlan} from './migration_form_downgrade';
import type {MigrationFlatPlan} from './migration_flat_items';
import {capturedMigrationSyntax,migrationMappingSyntax,migrationArraySyntax,emitMigrationFields,type MigrationFieldPlan} from './migration_emission';
import {formBinding} from './form_semantics';
import {isNativeFamily,modernFamily} from './specification';
import {MigrationSchemaOwners} from './migration_schema_owners';
import {planFlatSchema,planFlatOccurrence,migrationFlatValueJson} from './migration_flat_items';
import {capturedMigrationOccurrence,migrationValueOccurrence,type MigrationOutputOccurrence} from './migration_occurrences';
import {commonMediaSchema,commonMediaSchemaOccurrence,planRetainFormHeaderOwners,inactiveMigrationHeader} from './migration_media_schema';
import {SwaggerObjectMetadata,planFlatParameterMetadata,planFlatParameterContent,planIgnoredFlatHeader,type MigrationInlineExamples,type MigrationMediaExamplesOutput} from './migration_object_metadata';
import {migrationScopes,migrationReferences} from './migration_documents';
import {migrationOperationUses} from './migration_operation_contexts';
import {downgradeServers} from './migration_servers';
import {relocateMigrationServerRoutes} from './migration_server_routes';
import {ParameterSemantics} from './parameter_semantics';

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
        proof:Readonly<{kind:'flat-native-declaration';plan:MigrationFlatPlan<MigrationOutputOccurrence>}>}>;
}>;

/** Ordinary Header/Parameter presentation consumes the same original metadata
 * policy and concrete-field compiler. It never acquires a material owner or
 * reparses a lowered document. Native Parameter aliases remain real references;
 * Swagger Headers instead receive an explicit final inline occurrence. */
export function compileFlatNativeOutput(context:ReferenceGraph,scope:GraphScope,issue:MigrationIssue,
    schemaOutput:(scope:GraphScope)=>MigrationOutputOccurrence):MigrationFlatNativeOutput|undefined {
    if(scope.kind!=='header'&&scope.kind!=='parameter')return;
    const original=context.docs.get(scope.resource)!.dataNode(scope.pointer)!.value;
    if(scope.kind==='parameter'&&typeof original?.$ref==='string')return;
    const history:{source:SourceLocation;label:string}[]=[],preserved:GraphScope[]=[];
    if(scope.kind==='header'&&inactiveMigrationHeader(context,scope)&&!context.entryReferences().some(reference=>
        reference.kind==='header'&&reference.resolution==='resolved'&&reference.targetResource===scope.resource&&reference.targetPointer===scope.pointer)){
        const ignored=planIgnoredFlatHeader(context,scope);preserved.push(...ignored.preserved);history.push(ignored.history);
        return Object.freeze({ignored:true,history:Object.freeze(history),preserved:Object.freeze(preserved)});
    }
    let terminal=scope;let description:Readonly<{source:SourceLocation;scope:GraphScope}>|undefined;
    if(scope.kind==='header'){
        const seen=new Set<string>();
        while(typeof context.docs.get(terminal.resource)!.dataNode(terminal.pointer)?.value?.$ref==='string'){
            const id=terminal.resource+'#'+terminal.pointer;
            if(seen.has(id)||seen.size>=128){issue(scope,'migration.header.reference','The captured Header chain has no bounded concrete target','source-incomplete');return;}
            seen.add(id);
            if(!description&&modernFamily(terminal.family)&&context.docs.get(terminal.resource)!.dataNode(terminal.pointer+'/description'))
                description={source:{resource:terminal.resource,pointer:terminal.pointer+'/description'},scope:terminal};
            if(Object.keys(context.docs.get(terminal.resource)!.dataNode(terminal.pointer)!.value).some(name=>name!=='$ref'))
                history.push({source:terminal,label:'native_reference'});
            const reference=context.referenceAs(terminal.resource,terminal.pointer,'$ref','header');
            const target=reference?.resolution==='resolved'?context.scopeAs(reference.targetResource!,reference.targetPointer!,'header'):undefined;
            if(!target){issue(scope,'migration.header.reference','The captured Header chain has no bounded concrete target','source-incomplete');return;}terminal=target;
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
    const omitted=new Set(['schema','content','style','explode','deprecated','allowReserved','example','examples',
        ...(scope.kind==='header'?['required']:[]),...(scope.kind==='header'||declaration.in!=='query'?['allowEmptyValue']:[])]);
    const fields=new Map<string,MigrationOutputOccurrence>();
    if(description)fields.set('description',capturedMigrationOccurrence(context.docs.get(description.source.resource)!,description.source.pointer,{context,scope:description.scope}));
    const literal=migrationFlatValueJson;
    const render=(plan:MigrationFlatPlan<MigrationOutputOccurrence>,root=true):MigrationOutputOccurrence=>{
        const values=new Map<string,MigrationOutputOccurrence>();
        for(const [name,value]of plan.fields){
            if(root&&name==='collectionFormat'&&plan.type==='array')continue;
            const originalField=root?(name==='description'&&description?description:{source:{resource:terminal.resource,pointer:terminal.pointer+'/'+escape(name)},scope:terminal}):undefined;
            const originalDocument=originalField&&context.docs.get(originalField.source.resource)!,existing=originalField&&originalDocument!.dataNode(originalField.source.pointer);
            if(existing&&originalDocument!.dataJson(existing.pointer)!==literal(value)){
                issue(scope,'migration.parameter.annotation-collision','The Schema Object and flat declaration have different '+name+' values with no single faithful target field','target-representation');continue;
            }
            values.set(name,existing?{...value,origins:[...value.origins??[],{document:originalDocument!,pointer:originalField!.source.pointer,context,scope:originalField!.scope}]}:value);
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
    const occurrence:MigrationOutputOccurrence={
        ...capturedMigrationOccurrence(document,terminal.pointer,{context,scope:terminal}) as Extract<MigrationOutputOccurrence,{kind:'captured'}>,
        fields,omitted,nativeKind:scope.kind,
        ...(description?{application:{identity:JSON.stringify(['header-reference-description',context.root,scope.resource,scope.pointer]),omitted:['description']}}:{}),
        ...(scope!==terminal?{origins:[{document:context.docs.get(scope.resource)!,pointer:scope.pointer,context,scope,complete:true}]}:{}),
    };
    return Object.freeze({occurrence,ignored:false,history:Object.freeze(history),preserved:Object.freeze(preserved),
        replacement:Object.freeze({context,application:scope,scope:terminal,schema:sourceSchema,proof:Object.freeze({kind:'flat-native-declaration',plan})})});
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
    const chosen=selected===undefined?undefined:prepared.media[selected],fields=new Map<string,MigrationOutputOccurrence>(),omitted=new Set(['content']);
    if(chosen)fields.set('schema',chosen.schema??migrationValueOccurrence({}));
    if(request){fields.set('name',migrationValueOccurrence('body'));fields.set('in',migrationValueOccurrence('body'));}
    else{
        const examples=new Map(prepared.media.filter(media=>media.example).map(media=>[media.mediaType,media.example!]));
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
    return Object.freeze({occurrence,history:Object.freeze(history),preserved:Object.freeze([...preserved]),inlined:prepared.inlined,literalProofs:prepared.literalProofs,
        replacement:Object.freeze({context,application:scope,scope:terminal,proof:Object.freeze({kind:request?'request-body-parameter':'native-response',chain:Object.freeze(chain),selectedMedia:chosen,media:prepared.media,required})}),
        inlinedReferences:Object.freeze(references.map(({reference,target},index)=>Object.freeze({context,reference,target,complete:same(selectedDescription,description(index+1))}))),
    });
}

function retainMediaAlternatives(source:SourcePlan,pointer:string,media:readonly string[],graph:ReferenceGraph,owners:MigrationSchemaOwners,selected:string):void {
    for(const name of media.filter(name=>name!==selected)){
        const at=pointer+'/content/'+escape(name)+'/schema';
        const captured=owners.capturedSchema({resource:source.doc.id,pointer:at});
        if(captured)owners.move(captured,source,at,'media_alternative',{context:owners.contextOf(captured)??graph,layout:'array-item'});
    }
}

/** Evaluate actual target representation. A simple 3.x API can be faithfully
 * represented in Swagger; newer-only constructs receive located blockers. */
export function downgradeSwagger(graph:ReferenceGraph,sources:Map<string,SourcePlan>,families:readonly string[],issue:MigrationIssue,
    owners:MigrationSchemaOwners,contexts:readonly ReferenceGraph[],external?:MigrationInlineExamples):Map<string,SourceLocation> {
    const scopes=[...migrationScopes(contexts)];
    const converting=new Set(families),serverRoutes=families.flatMap(from=>downgradeServers(graph,sources,from,issue,owners,contexts));
    const headerTargets=new Set([...migrationReferences(contexts)].filter(edge=>edge.kind==='header'&&edge.resolution==='resolved')
        .map(edge=>JSON.stringify([edge.targetResource,edge.targetPointer])));
    const primary=graph;
    const exampleSources=new Map([...sources].map(([id,source])=>[id,source.fork()]));
    const metadata=new Map<ReferenceGraph,SwaggerObjectMetadata>();
    const forContext=(context:ReferenceGraph)=>{
        let value=metadata.get(context);if(!value){value=new SwaggerObjectMetadata(context,sources,owners,issue,external,exampleSources);metadata.set(context,value);}return value;
    };
    // Form consumers are qualified against captured bodies. Their actual
    // final Parameters members and retained definitions are emitted together;
    // a RequestBody never occupies a temporary Parameter slot.
    const formFields:MigrationFieldPlan[]=[],retainedForms=new Set<string>(),preparedOperations=new Set<string>(),formPlans=new Map<string,MigrationFormBodyPlan|undefined>();
    const retainForm=(context:ReferenceGraph,scope:GraphScope)=>{
        const source=sources.get(scope.resource)!,pointer=source.current(scope.pointer);if(pointer===undefined)return;
        const id=scope.resource+'#'+scope.pointer;if(retainedForms.has(id))return;retainedForms.add(id);
        formFields.push({kind:'retain',source:{resource:source.doc.id,pointer},origin:scope,label:'form_body',context,captured:context.docs.get(scope.resource)!});
    };
    for(const context of contexts)for(const operation of migrationOperationUses(context)){
        const scope=operation.source;if(!converting.has(scope.family))continue;
        const id=scope.resource+'#'+scope.pointer;if(preparedOperations.has(id))continue;preparedOperations.add(id);
        const source=sources.get(scope.resource)!,pointer=source.current(scope.pointer),body=source.current(scope.pointer+'/requestBody');
        if(pointer===undefined||body===undefined)continue;
        let request=context.scopeAs(scope.resource,scope.pointer+'/requestBody','request-body');const seen=new Set<string>(),chain:GraphScope[]=[];
        while(request){
            const id=request.resource+'#'+request.pointer;
            if(seen.has(id)||seen.size>=128){issue(request,'migration.body.reference','The body reference chain has no bounded concrete owner','source-incomplete');request=undefined;break;}
            seen.add(id);chain.push(request);const value=context.docs.get(request.resource)!.dataNode(request.pointer)?.value;
            if(typeof value?.$ref!=='string')break;
            const ref=context.referenceAs(request.resource,request.pointer,'$ref','request-body');
            request=ref?.resolution==='resolved'?context.scopeAs(ref.targetResource!,ref.targetPointer!,'request-body'):undefined;
        }
        if(!request)continue;
        const value=context.docs.get(request.resource)!.dataNode(request.pointer)!.value,media=Object.keys(value?.content??{});
        if(media.some(name=>formBinding(scope.family as '3.0'|'3.1'|'3.2',name)!==undefined)){
            if(media.some(name=>!['application/x-www-form-urlencoded','multipart/form-data'].includes(name.split(';')[0].trim().toLowerCase()))){issue(request,'migration.body.form-media','Swagger cannot combine a body parameter and formData parameters or describe generic multipart field framing','target-representation');continue;}
            const terminal=sources.get(request.resource)!,at=terminal.current(request.pointer);if(at===undefined)continue;
            const identity=JSON.stringify([context.root,request.resource,request.pointer,request.family,request.dialect,request.base]);
            if(!formPlans.has(identity)){
                const plan=planDowngradeFormBody(context,terminal,request,at,media[0],issue,owners,sources);
                formPlans.set(identity,plan);if(plan)formFields.push(...plan.fields);
            }
            const plan=formPlans.get(identity);if(!plan)continue;
            for(const owner of chain)retainForm(context,owner);
            const members=[...source.doc.dataNode(pointer+'/parameters')?.children.values()??[]].map(member=>capturedMigrationSyntax(source.doc,member.pointer));
            const flat=(schema:MigrationFlatPlan,output:SourceLocation):ReadonlyMap<string,unknown>=>{
                const fields=new Map<string,unknown>();
                for(const [name,value]of schema.fields){
                    if('raw'in value)fields.set(name,new RawJsonValue(value.raw));
                    else {
                        const captured=sources.get(value.source.resource)!.doc;
                        fields.set(name,capturedMigrationSyntax(captured,value.source.pointer));
                        formFields.push({kind:'copy',source:value.source,output:{...output,pointer:output.pointer+'/'+escape(name)},emit:false});
                    }
                }
                if(schema.items)fields.set('items',migrationMappingSyntax(flat(schema.items,{...output,pointer:output.pointer+'/items'}),source.doc.format,source.doc.newline));
                return fields;
            };
            for(const parameter of plan.parameters){
                const output={resource:source.doc.id,pointer:pointer+'/parameters/'+members.length};
                const fields=new Map<string,unknown>([
                    ['name',parameter.name],['in','formData'],['required',parameter.required],
                ]);
                // The flat compiler owns exact numeric tokens and copied
                // assertion metadata; no JS-number reconstruction occurs.
                for(const [name,value]of flat(parameter.schema,output))fields.set(name,value);
                if(parameter.allowEmptyValue!==undefined)fields.set('allowEmptyValue',parameter.allowEmptyValue);
                if(parameter.collectionFormat!==undefined)fields.set('collectionFormat',parameter.collectionFormat);
                members.push(migrationMappingSyntax(fields,source.doc.format,source.doc.newline));
            }
            formFields.push({kind:'value',source:{resource:source.doc.id,pointer:pointer+'/parameters'},value:migrationArraySyntax(members,source.doc.format,source.doc.newline)},
                {kind:'value',source:{resource:source.doc.id,pointer:pointer+'/consumes'},value:media});
            continue;
        }
        // Other body representations still use their existing native route.
        if(!source.doc.dataNode(pointer+'/parameters'))source.set(pointer+'/parameters',[]);
        const destination=pointer+'/parameters/'+source.doc.node(pointer+'/parameters').children.size;
        source.move(body,destination);if(value?.content)source.set(pointer+'/consumes',media);
    }
    // Uninvoked reusable form bodies still retain their exact definition,
    // independent schemas and ignored Header uses. They create no operation
    // and require no invented flat field group.
    for(const scope of scopes)if(scope.kind==='request-body'&&converting.has(scope.family)&&!retainedForms.has(scope.resource+'#'+scope.pointer)){
        const context=owners.contextOf(scope)??primary,chain:GraphScope[]=[],seen=new Set<string>();let terminal:GraphScope|undefined=scope;
        while(terminal){
            const id=terminal.resource+'#'+terminal.pointer;if(seen.has(id)||seen.size>=128){terminal=undefined;break;}seen.add(id);chain.push(terminal);
            const value=context.docs.get(terminal.resource)!.dataNode(terminal.pointer)?.value;if(typeof value?.$ref!=='string')break;
            const edge=context.referenceAs(terminal.resource,terminal.pointer,'$ref','request-body');
            terminal=edge?.resolution==='resolved'?context.scopeAs(edge.targetResource!,edge.targetPointer!,'request-body'):undefined;
        }
        if(!terminal)continue;
        const value=context.docs.get(terminal.resource)!.dataNode(terminal.pointer)?.value,media=Object.keys(value?.content??{});
        if(!media.some(name=>formBinding(terminal!.family as '3.0'|'3.1'|'3.2',name)!==undefined))continue;
        if(media.some(name=>!['application/x-www-form-urlencoded','multipart/form-data'].includes(name.split(';')[0].trim().toLowerCase()))){issue(terminal,'migration.body.form-media','Swagger cannot combine a body parameter and formData parameters or describe generic multipart field framing','target-representation');continue;}
        if(!retainedForms.has(terminal.resource+'#'+terminal.pointer)){
            const source=sources.get(terminal.resource)!,pointer=source.current(terminal.pointer);if(pointer===undefined)continue;
            formFields.push(...planRetainFormHeaderOwners(context,owners,source,terminal,pointer));
            for(const name of media){const at=pointer+'/content/'+escape(name)+'/schema',schema=owners.capturedSchema({resource:terminal.resource,pointer:at});
                if(schema)formFields.push({kind:'preserve',source:{resource:source.doc.id,pointer:at},scope:schema,context:owners.contextOf(schema)??context,layout:'array-item',label:'reusable_form_schema'});
            }
        }
        for(const owner of chain)retainForm(context,owner);
    }
    emitMigrationFields(formFields,sources,owners);
    const flatFields:MigrationFieldPlan[]=[];
    for(const scope of scopes){
        if(scope.kind==='request-body'&&retainedForms.has(scope.resource+'#'+scope.pointer))continue;
        if(!converting.has(scope.family))continue;
        // Schema conversion owns schema occurrences and their containers.
        // Resolving their duplicated projection coordinates here would reject
        // sound branch expansions even though no object rewrite uses them.
        if(!['parameter','header','request-body','operation','response','path-item'].includes(scope.kind))continue;
        const context=owners.contextOf(scope)??primary;
        const graph=context;
        const materials=owners.materialLocations(scope).filter(material=>material.source.doc.dataNode(material.location.pointer)&&!owners.retainedValue(material.location));
        const material=materials.find(material=>material.location.resource===scope.resource&&material.location.pointer===scope.pointer)??(materials.length===1?materials[0]:undefined);
        if(!material){
            if(materials.length)issue(scope,'migration.object.material-owner','This native object has multiple surviving material owners without a selected occurrence','unavailable-proof');
            continue;
        }
        const {source,location:{pointer}}=material;
        const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)!.value;
        if(scope.kind==='parameter'||scope.kind==='header'){
            if(scope.kind==='header'&&inactiveMigrationHeader(graph,scope)&&!headerTargets.has(JSON.stringify([scope.resource,scope.pointer]))){
                const ignored=planIgnoredFlatHeader(context,scope);
                flatFields.push(...ignored.preserved.map(schema=>({kind:'preserve' as const,source:schema,scope:schema,context,layout:'array-item' as const,label:'ignored_header_schema'})),
                    {kind:'retain',source:scope,origin:scope,label:ignored.history.label,context,captured:context.docs.get(scope.resource)!});continue;
            }
            let declaration=value,schemaOwner=scope;
            if(typeof value?.$ref==='string'){
                if(scope.kind==='parameter')continue;
                const seen=new Set<string>();let target:GraphScope|undefined=scope;
                while(target&&typeof graph.docs.get(target.resource)!.dataNode(target.pointer)?.value?.$ref==='string'){
                    const id=target.resource+'#'+target.pointer;
                    if(seen.has(id)||seen.size>=128){target=undefined;break;}seen.add(id);
                    const ref=graph.referenceAs(target.resource,target.pointer,'$ref','header');
                    target=ref?.resolution==='resolved'?graph.scopeAs(ref.targetResource!,ref.targetPointer!,'header'):undefined;
                }
                if(!target){issue(scope,'migration.header.reference','The captured Header chain has no bounded concrete target','source-incomplete');continue;}
                declaration=graph.docs.get(target.resource)!.dataNode(target.pointer)!.value;schemaOwner=target;
                // Ignored Reference siblings retain their exact captured value;
                // the actual native Header is emitted at its final use directly.
                if(Object.keys(value).some(name=>name!=='$ref'))flatFields.push({kind:'retain',source:scope,origin:scope,label:'native_reference',context:graph,captured:graph.docs.get(scope.resource)!,omit:false});
                flatFields.push({kind:'omit',source:{resource:source.doc.id,pointer:pointer+'/$ref'}});
            }
            if(scope.kind==='parameter'&&!['query','path','header'].includes(declaration.in)){
                issue(scope,'migration.parameter.location','Swagger has no '+declaration.in+' parameter location','target-representation');continue;
            }
            const metadata=planFlatParameterMetadata(context,scope,declaration,issue,schemaOwner);
            flatFields.push(...metadata.history.map(({source,label})=>({kind:'retain' as const,source,origin:source,label,context,captured:context.docs.get(schemaOwner.resource)!})));
            const input=schemaOwner===scope?material:owners.uniqueLocation(schemaOwner);
            const contentSchema=declaration.content?planFlatParameterContent(context,scope,issue,schemaOwner):undefined;
            if(declaration.content&&!contentSchema)continue;
            if(contentSchema)flatFields.push(...planRetainFormHeaderOwners(context,owners,input.source,schemaOwner,input.location.pointer),
                {kind:'retain',source:contentSchema.history,origin:contentSchema.history,label:'parameter_content',context,captured:context.docs.get(schemaOwner.resource)!});
            const style=declaration.content?declaration.in==='query'?'form':'simple':declaration.style??(['query','cookie'].includes(declaration.in)?'form':'simple'),explode=declaration.explode??style==='form';
            const shape=flatSchema(context,schemaOwner) as {type?:unknown}|undefined;
            if(shape?.type==='object'||Array.isArray(shape?.type)){
                issue(scope,'migration.parameter.type','Swagger flat parameters cannot represent this schema type','target-representation');continue;
            }
            const schema=contentSchema?.schema??context.scopeAs(schemaOwner.resource,schemaOwner.pointer+'/schema','schema');
            const schemaPointer=contentSchema?input.location.pointer+contentSchema.schema.pointer.slice(schemaOwner.pointer.length):input.location.pointer+'/schema';
            const plan=input.source.doc.dataNode(schemaPointer)?planFlatSchema(context,sources,owners,
                [{resource:input.source.doc.id,pointer:schemaPointer}],issue,schema?[schema]:[],metadata.omitSchemaExamples):undefined;
            if(!plan){if(!declaration.content)issue(scope,'migration.parameter.schema','Swagger requires a concrete flat primitive declaration','implementation');continue;}
            if(contentSchema&&!contentSchema.types.includes(plan.type)){
                issue(scope,'migration.parameter.content-domain','This content value requires quoting, framing or a decoder absent from a flat Swagger scalar declaration','target-representation');continue;
            }
            if(!schema){issue(scope,'migration.flat-items.owner','The flat declaration has no captured Schema Object owner','source-incomplete');continue;}
            flatFields.push({kind:'preserve',source:{resource:input.source.doc.id,pointer:schemaPointer},scope:schema,context,layout:'array-item',label:'flat_schema',captured:input.source.doc});
            const output={resource:source.doc.id,pointer};
            const retired=new Set(['schema','content','style','explode','deprecated','allowReserved','example','examples',
                ...(scope.kind==='header'?['required']:[]),...(scope.kind==='header'||declaration.in!=='query'?['allowEmptyValue']:[])]);
            for(const name of retired)flatFields.push({kind:'omit',source:{...output,pointer:pointer+'/'+escape(name)}});
            if(schemaOwner!==scope){
                const captured=graph.docs.get(schemaOwner.resource)!;
                const finalNames=new Set([...Object.keys(declaration).filter(name=>!retired.has(name)&&name!=='$ref'),...plan.fields.keys(),...(plan.items?['items']:[])]);
                for(const name of Object.keys(value))if(name!=='$ref'&&!finalNames.has(name))
                    flatFields.push({kind:'omit',source:{...output,pointer:pointer+'/'+escape(name)}});
                for(const name of Object.keys(declaration))if(!retired.has(name)&&name!=='$ref')flatFields.push({kind:'copy',
                    source:{resource:schemaOwner.resource,pointer:schemaOwner.pointer+'/'+escape(name)},output:{...output,pointer:pointer+'/'+escape(name)},captured});
                flatFields.push({kind:'copy',source:scope,output,scope,context,shallow:true,emit:false,captured:graph.docs.get(scope.resource)!});
            }
            const render=(plan:MigrationFlatPlan,at:string,root=true)=>{
                for(const [name,value]of plan.fields){
                    if(root&&name==='collectionFormat'&&plan.type==='array')continue;
                    const destination={...output,pointer:at+'/'+escape(name)};
                    const doc='source'in value?sources.get(value.source.resource)!.doc:undefined;
                    const capturedValue='source'in value?doc!.dataJson(value.source.pointer):value.raw;
                    const existing=root?graph.docs.get(schemaOwner.resource)!.dataNode(schemaOwner.pointer+'/'+escape(name)):undefined;
                    if(existing){
                        if(graph.docs.get(schemaOwner.resource)!.dataJson(existing.pointer)!==capturedValue){
                            issue(scope,'migration.parameter.annotation-collision','The Schema Object and flat declaration have different '+name+' values with no single faithful target field','target-representation');continue;
                        }
                    }
                    flatFields.push('raw'in value?{kind:'value',source:destination,value:new RawJsonValue(value.raw)}:
                        {kind:'copy',source:value.source,output:destination,captured:doc});
                }
                if(plan.items)render(plan.items,at+'/items',false);
            };
            render(plan,pointer);
            if(plan.type==='array'){
                const format=style==='simple'?'csv':style==='form'?explode?'multi':'csv':style==='spaceDelimited'?'ssv':style==='pipeDelimited'?'pipes':undefined;
                if(['spaceDelimited','pipeDelimited'].includes(style)&&explode)issue(scope,'migration.parameter.style-proof','An exploded delimited array has no defined equivalent Swagger serialization certificate','unavailable-proof');
                if(!format||format==='multi'&&!['query','formData'].includes(declaration.in))issue(scope,'migration.parameter.style','This style/explode combination cannot be faithfully represented by Swagger collectionFormat','target-representation');
                else {
                    const field=plan.fields.get('collectionFormat'),at={...output,pointer:pointer+'/collectionFormat'};
                    const captured=field&&'source'in field?sources.get(field.source.resource)!.doc:undefined;
                    const raw=field&&('raw'in field?field.raw:captured!.dataJson(field.source.pointer));
                    if(raw!==undefined&&raw!==JSON.stringify(format))
                        issue(scope,'migration.parameter.annotation-collision','The Schema Object and flat declaration have different collectionFormat values with no single faithful target field','target-representation');
                    else {
                        flatFields.push({kind:'value',source:at,value:format});
                        if(field&&'source'in field)flatFields.push({kind:'copy',source:field.source,output:at,captured,emit:false});
                    }
                }
            }else if(!['simple','form'].includes(style))issue(scope,'migration.parameter.style','This primitive parameter serialization is unavailable in Swagger','target-representation');
        }
        if(scope.kind==='request-body'&&typeof value?.$ref!=='string'){
            const family=scope.family;
            if(!isNativeFamily(family)){issue(scope,'migration.body.family','This request body has no supported owning specification family','source-incomplete');continue;}
            const content=source.doc.dataNode(pointer+'/content'),media=[...content?.children.keys()??[]];
            if(!media.length){issue(scope,'migration.body.content','Swagger cannot bind an active body Parameter to an empty set of request media','target-representation');continue;}
            const annotations=forContext(context);
            annotations.media(scope,source,pointer,true);
            const selected=commonMediaSchema(graph,sources,owners,source,pointer,scope,media);
            if(selected===undefined){issue(scope,'migration.body.media-schema','Swagger has one body schema; no common captured schema certificate establishes these representations','unavailable-proof');continue;}
            annotations.coalesceBodyExamples(scope,source,pointer,media,selected);
            retainMediaAlternatives(source,pointer,media,graph,owners,selected);
            source.move(pointer+'/content/'+escape(selected)+'/schema',pointer+'/schema');
            annotations.retainMediaEnvelope(scope,source,pointer);
            source.set(pointer+'/name','body');source.set(pointer+'/in','body');
        }
        if(scope.kind==='operation'){
            const represented:string[][]=[];
            for(const name of Object.keys(value.responses??{}).filter(name=>!name.startsWith('x-'))){
                let response=value.responses[name],at={resource:scope.resource,pointer:scope.pointer+'/responses/'+escape(name)};
                const seen=new Set<string>();
                while(typeof response?.$ref==='string'){
                    const id=at.resource+'#'+at.pointer;
                    if(seen.has(id)||seen.size>=128){issue(at,'migration.response.reference','The response media has no bounded concrete owner','source-incomplete');break;}
                    seen.add(id);const reference=graph.referenceAs(at.resource,at.pointer,'$ref','response');
                    if(reference?.resolution!=='resolved'){issue(at,'migration.response.reference','The response media binding was not captured','source-incomplete');break;}
                    at={resource:reference.targetResource!,pointer:reference.targetPointer!};response=graph.docs.get(at.resource)!.dataNode(at.pointer)!.value;
                }
                const media=Object.keys(response?.content??{}).sort();
                // A bodyless status has no schema in Swagger and therefore
                // does not acquire a body from operation-wide produces.
                if(media.length)represented.push(media);
            }
            if(represented.some(media=>JSON.stringify(media)!==JSON.stringify(represented[0])))issue(scope,'migration.response.media-context','Different response media sets need a status-specific Swagger representation that its global produces field cannot supply','target-representation');
            else if(represented[0]?.length)source.set(pointer+'/produces',represented[0]);
            if(value.callbacks){
                if(Object.keys(value.callbacks).length)issue({...scope,pointer:scope.pointer+'/callbacks'},'migration.callbacks','Swagger has no standard Callback Object representation','target-representation');
                else source.remove(pointer+'/callbacks');
            }
        }
        if(scope.kind==='response'&&typeof value?.$ref!=='string'){
            const annotations=forContext(context);
            annotations.media(scope,source,pointer,false);
            const media=Object.keys(value.content??{}),selected=commonMediaSchema(graph,sources,owners,source,pointer,scope,media);
            if(media.length&&selected===undefined){issue(scope,'migration.response.media-schema','Swagger has one response schema; no common captured schema certificate establishes these representations','unavailable-proof');continue;}
            if(selected!==undefined){
                retainMediaAlternatives(source,pointer,media,graph,owners,selected);
                source.move(pointer+'/content/'+escape(selected)+'/schema',pointer+'/schema');
            }
            annotations.retainMediaEnvelope(scope,source,pointer);
            if(value.links){
                if(Object.keys(value.links).length)issue({...scope,pointer:scope.pointer+'/links'},'migration.links','Swagger has no standard Link Object representation','target-representation');
                else source.remove(pointer+'/links');
            }
        }
        if(scope.kind==='path-item'&&['summary','description'].some(name=>source.doc.dataNode(pointer+'/'+name))){
            const documentation=owners.reserveSchema(scope,'path_item_documentation');
            owners.admit(documentation.source,4);documentation.source.set(documentation.location.pointer,{});
            for(const [name,field]of [['summary','title'],['description','description']])if(source.doc.dataNode(pointer+'/'+name)){
                documentation.source.copy(source,pointer+'/'+name,documentation.location.pointer+'/'+field,true);
                source.remove(pointer+'/'+name);
            }
        }
    }
    emitMigrationFields(flatFields,sources,owners);
    // Swagger reusable responses contain Response Objects, not Reference
    // Objects. Materialize their captured aliases after the concrete bodies
    // have converted, sharing the independently owned schema assertions.
    for(const scope of scopes)if(converting.has(scope.family)&&scope.kind==='response'&&/^\/components\/responses\/[^/]+$/.test(scope.pointer)){
        const context=owners.contextOf(scope)??primary,source=sources.get(scope.resource)!,pointer=source.current(scope.pointer);
        if(pointer===undefined||typeof source.doc.dataNode(pointer)?.value?.$ref!=='string')continue;
        let target:GraphScope|undefined=scope;const seen=new Set<string>();
        while(target&&typeof context.docs.get(target.resource)!.dataNode(target.pointer)?.value?.$ref==='string'){
            const id=target.resource+'#'+target.pointer;
            if(seen.has(id)||seen.size>=128){target=undefined;break;}seen.add(id);
            const edge=context.referenceAs(target.resource,target.pointer,'$ref','response');
            target=edge?.resolution==='resolved'?context.scopeAs(edge.targetResource!,edge.targetPointer!,'response'):undefined;
        }
        if(!target){issue(scope,'migration.response.reference','The captured Response chain has no bounded concrete target','source-incomplete');continue;}
        const material=owners.uniqueLocation(target),schemaAt=material.location.pointer+'/schema';
        const schema=owners.capturedSchema({...material.location,pointer:schemaAt});
        if(schema&&material.source.doc.dataNode(schemaAt)){
            const retained=owners.move(schema,material.source,schemaAt,'response_alias_schema',{context:owners.contextOf(schema)??context,layout:'array-item'});
            material.source.set(schemaAt,{$ref:owners.reference(retained,'2.0')});
        }
        owners.materializeNativeUse(scope,source,pointer,material.source,material.location.pointer);
        for(const entry of contexts){
            const alias=entry.scopeAs(scope.resource,scope.pointer,'response'),definition=entry.scopeAs(target.resource,target.pointer,'response');
            if(alias&&definition&&entry.isEntryUse(alias))owners.rememberAdditionalUse(entry.root,definition,{resource:source.doc.id,pointer});
        }
    }
    // Swagger has no Header component map or Header Reference Object. Retain
    // independent native owners in unused, standard Response.headers slots.
    for(const scope of scopes)if(converting.has(scope.family)&&scope.kind==='header'&&scope.pointer.startsWith('/components/headers/')&&
        scope.pointer.slice('/components/headers/'.length).indexOf('/')<0){
        const source=sources.get(scope.resource)!,pointer=source.current(scope.pointer);if(pointer===undefined||!source.doc.dataNode(pointer))continue;
        owners.move(scope,source,pointer,'header_owner',{context:owners.contextOf(scope)??graph,layout:'response-header'});
    }
    // Admit each actual copied Header after its final native owner moves.
    // The canonical captured edges already express alias chains; reusing them
    // retains rendered field copies without repeating reference resolution.
    for(const context of contexts)for(const edge of context.entryReferences())if(edge.kind==='header'&&edge.resolution==='resolved'){
        const scope=context.scopeAs(edge.resource,edge.pointer,'header'),target=context.scopeAs(edge.targetResource!,edge.targetPointer!,'header');
        if(!scope||!target||inactiveMigrationHeader(context,scope)&&!headerTargets.has(JSON.stringify([scope.resource,scope.pointer])))continue;
        for(const material of owners.materialLocations(scope))if(material.source.doc.dataNode(material.location.pointer)&&!owners.retainedValue(material.location))
            owners.rememberAdditionalUse(context.root,target,material.location);
    }
    // Materialized media occurrences now own their context-specific older
    // representations. Keep the definition's children as separate native
    // owners before retiring its envelope, never as children of literal history.
    // No Response content key or operation-wide media declaration is invented.
    const mediaHeaders=new Map<string,GraphScope[]>();
    for(const header of scopes)if(header.kind==='header'){
        const parent=/^(\/components\/mediaTypes\/[^/]+)\//.exec(header.pointer)?.[1];if(!parent)continue;
        const id=JSON.stringify([header.resource,parent]),values=mediaHeaders.get(id)??[];values.push(header);mediaHeaders.set(id,values);
    }
    for(const scope of scopes)if(converting.has(scope.family)&&scope.kind==='media'&&/^\/components\/mediaTypes\/[^/]+$/.test(scope.pointer)){
        const source=sources.get(scope.resource)!,pointer=source.current(scope.pointer);if(pointer===undefined||!source.doc.dataNode(pointer))continue;
        const context=owners.contextOf(scope)??contexts.find(context=>context.scopeAs(scope.resource,scope.pointer,'media')?.family===scope.family)??graph;
        const schema=pointer+'/schema';
        if(source.doc.dataNode(schema))owners.move({...scope,pointer:scope.pointer+'/schema'},source,schema,'media_schema',{context,layout:'array-item'});
        for(const header of mediaHeaders.get(JSON.stringify([scope.resource,scope.pointer]))??[]){
            const at=source.current(header.pointer);
            if(at!==undefined&&at.startsWith(pointer+'/')&&source.doc.dataNode(at)&&!owners.retainedValue({resource:source.doc.id,pointer:at}))
                owners.move(header,source,at,'media_header',{context:owners.contextOf(header)??context,layout:'response-header'});
        }
        if(source.doc.dataNode(pointer+'/examples'))forContext(context).reusableExamples(
            {...scope,pointer:scope.pointer+'/examples'},source,pointer+'/examples');
        owners.retainNativeHistory(scope,source,pointer,'media_type_envelope',context);
    }
    // Swagger Path Item references may address a native captured fragment.
    // The common allocator can retain a used reusable Path Item there without
    // adding a public route or a proprietary component category.
    for(const scope of scopes)if(converting.has(scope.family)&&scope.kind==='path-item'&&/^\/components\/pathItems\/[^/]+$/.test(scope.pointer)){
        const source=sources.get(scope.resource)!,pointer=source.current(scope.pointer);if(pointer===undefined||!source.doc.dataNode(pointer))continue;
        const incoming=[...migrationReferences(contexts)].some(edge=>edge.kind==='path-item'&&edge.resolution==='resolved'&&edge.targetResource===scope.resource&&edge.targetPointer===scope.pointer);
        if(incoming)owners.move(scope,source,pointer,'path_item');
        else issue(scope,'migration.path-item.unused-owner','Swagger has no standard inactive reusable Path Item container or captured typed entering reference for this definition','target-representation');
    }
    for(const [resource,specification]of graph.specifications){
        if(!converting.has(specification.family))continue;
        const source=sources.get(resource)!;
        const headerMap=source.doc.dataNode('/components/headers');
        if(headerMap){
            for(const name of [...headerMap.children.keys()])if(name.startsWith('x-')){
                const pointer='/components/headers/'+escape(name);
                owners.retainLiteralValue({resource,pointer},source,pointer,'header_map_extension',true);
            }
            if(!source.doc.dataNode('/components/headers')?.children.size){owners.admit(source);source.remove('/components/headers',true,true,true);}
        }
        if(source.doc.dataNode('/components/examples'))forContext(contexts.find(context=>context.root===resource)??graph)
            .reusableExamples({resource,pointer:'/components/examples'},source,'/components/examples');
        for(const [from,to]of [['schemas','definitions'],['parameters','parameters'],['responses','responses']])if(source.doc.nodes.has('/components/'+from))source.move('/components/'+from,'/'+to);
        if(source.doc.dataNode('/components/requestBodies')){
            source.ensure('/parameters');
            for(const name of [...source.doc.node('/components/requestBodies').children.keys()]){
                const original='/components/requestBodies/'+escape(name);
                const destination=source.doc.dataNode('/parameters/'+escape(name))?
                    owners.allocate(source,'/parameters','request_body',JSON.stringify([resource,original])).pointer:'/parameters/'+escape(name);
                source.move(original,destination);
            }
            source.remove('/components/requestBodies');
        }
        const components=source.doc.dataNode('/components');
        if(components?.children.size)for(const name of components.children.keys()){
            // Security maps publish through the final captured field plan.
            if(name==='securitySchemes')continue;
            if(name.startsWith('x-'))owners.retainNativeHistory({resource,pointer:'/components/'+escape(name)},source,'/components/'+escape(name),'components_metadata');
            else if(!source.doc.dataNode('/components/'+escape(name))?.children.size)
                source.remove('/components/'+escape(name));
            else issue({resource,pointer:'/components/'+escape(name)},'migration.components.'+name,
                ['links','callbacks'].includes(name)?'Swagger has no standard reusable '+name+' category or equivalent invocation/connection semantics':
                'This reusable '+name+' category still needs a faithful independently typed Swagger owner',
                ['links','callbacks'].includes(name)?'target-representation':'implementation');
        }
        if(!source.doc.dataNode('/components')?.children.size)source.remove('/components');
        if(source.doc.nodes.has('/webhooks'))issue({resource,pointer:'/webhooks'},'migration.webhooks','Swagger has no independent Webhook invocation category','target-representation');
        source.remove('/openapi');source.set('/swagger','2.0');
    }
    // Swagger's Parameter Definitions map requires concrete Parameter Objects.
    // Resolve captured pure aliases once, then copy the already converted
    // terminal owner; ordinary use-site references retain their named target.
    for(const scope of scopes)if(converting.has(scope.family)&&scope.kind==='parameter'&&/^\/components\/parameters\/[^/]+$/.test(scope.pointer)){
        const context=owners.contextOf(scope)??graph,value=context.docs.get(scope.resource)!.dataNode(scope.pointer)!.value;
        if(typeof value?.$ref!=='string'||Object.keys(value).length!==1)continue;
        const definition=new ParameterSemantics(context).occurrence(scope).definition;
        if(!definition){issue(scope,'migration.parameter.alias','This reusable Parameter alias has no captured concrete target','source-incomplete');continue;}
        const material=owners.uniqueLocation(definition),alias=owners.uniqueLocation(scope);
        owners.materializeNativeUse(scope,alias.source,alias.location.pointer,material.source,material.location.pointer);
    }
    return relocateMigrationServerRoutes(serverRoutes,sources,owners,issue,contexts);
}
