import type {GraphScope,ReferenceGraph} from './reference_graph';
import {escape,SourceError,RawJsonValue} from './document';
import type {SourceLocation,SourcePlan} from './source_plan';
import type {MigrationFieldPlan} from './migration_emission';
import type {MigrationIssue} from './migration_schema';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import {planFlatSchema,planFlatOccurrence,migrationFlatValueJson,type MigrationFlatPlan,type MigrationFlatValue} from './migration_flat_items';
import {planFormObject,planFormObjectOccurrence,mediaSchemaIdentity,mediaSchemaOccurrenceIdentity,planRetainFormHeaderOwners,type MigrationFormObjectOutput} from './migration_media_schema';
import {BinaryUses,rawBinaryUse} from './migration_binary';
import {modernFamily} from './specification';
import {planFormFile,planSingletonFormFile,planFormFileOccurrence,planSingletonFormFileOccurrence} from './migration_form_files';
import {MigrationSchemaProofs} from './migration_schema_proofs';
import {FormSemantics} from './form_semantics';
import {schemaExampleCandidates} from './schema_examples';
import {migrationMediaOccurrences,type MigrationMediaOccurrence} from './migration_media_objects';
import {capturedMigrationOccurrence,migrationValueOccurrence,type MigrationOutputOccurrence,type MigrationSchemaProjection} from './migration_occurrences';

const flatFields:ReadonlySet<string>=new Set(['type','format','description','default','enum','maximum','exclusiveMaximum','minimum','exclusiveMinimum','maxLength','minLength','pattern','multipleOf']);
const arrayFields:ReadonlySet<string>=new Set([...flatFields,'items','minItems','maxItems','uniqueItems']);
const itemFields:ReadonlySet<string>=new Set([...flatFields].filter(name=>name!=='description'));
const primitiveTypes:ReadonlySet<string>=new Set(['string','number','integer','boolean']);
type Value=MigrationOutputOccurrence;
type FormMedia=Readonly<{mediaType:string;occurrence?:MigrationMediaOccurrence;planned:Value;schema?:Value}>;
type FormField=MigrationFormObjectOutput['fields'] extends ReadonlyMap<string,infer T>?T:never;
type FormParameter<Value>=Readonly<{name:string;scope:GraphScope;schema:MigrationFlatPlan<Value>;required:boolean;allowEmptyValue?:boolean;collectionFormat?:string}>;
export type MigrationFormParameter=Omit<FormParameter<MigrationFlatValue>,'scope'>;
export type MigrationFormBodyPlan=Readonly<{parameters:readonly MigrationFormParameter[];fields:readonly MigrationFieldPlan[]}>;

/** Read only immediate intended native members, retaining captured operands. */
function formMembers(at:Value|undefined):ReadonlyMap<string,Value> {
    if(!at)return new Map();
    if(at.kind==='mapping')return at.fields;
    if(at.kind!=='captured'||at.document.dataNode(at.pointer)?.kind!=='object')return new Map();
    const result=new Map<string,Value>();
    for(const name of new Set([...at.document.dataNode(at.pointer)!.children.keys(),...at.fields?.keys()??[]]))if(!at.omitted?.has(name)){
        const renamed=at.names?.get(name)??name;
        if(typeof renamed!=='string')throw new SourceError('migration.form.literal','A form field cannot be a native address expression');
        const child=at.fields?.get(name),node=at.document.dataNode(at.pointer+'/'+escape(name));
        if(child||node)result.set(renamed,child??capturedMigrationOccurrence(at.document,node!.pointer,{context:at.context,scope:at.scope}));
    }
    return result;
}
const formValue=(at:Value|undefined):unknown=>at===undefined?undefined:at.kind==='captured'?at.document.dataNode(at.pointer)?.value:
    at.kind==='value'?at.value instanceof RawJsonValue?JSON.parse(at.value.text):at.value:JSON.parse(migrationFlatValueJson(at));

/** One form-language/serialization proof for the original occurrence emitter
 * and the last staged admission adapter. No member is rendered or reparsed. */
function formBody(graph:ReferenceGraph,scope:GraphScope,body:Value,media:readonly FormMedia[],issue:MigrationIssue,
    proof:Readonly<{
        identity:(media:FormMedia,omitExamples:boolean)=>string|undefined;
        object:(media:FormMedia,omitExamples:boolean)=>MigrationFormObjectOutput|undefined;
        flat:(field:FormField)=>MigrationFlatPlan<Value>|undefined;
        file:(field:FormField,media:FormMedia,singleton:boolean,tuple:boolean)=>MigrationFlatPlan<Value>|undefined;
    }>):readonly FormParameter<Value>[]|undefined {
    const bodyFields=formMembers(body),alternatives=media.map(at=>at.mediaType),origin=scope.pointer+'/content/'+escape(alternatives[0]??'')+'/schema';
    let valid=true;
    const block=(pointer:string,code:string,message:string,reason:'implementation'|'unavailable-proof'|'target-representation'='target-representation')=>{
        valid=false;issue({resource:scope.resource,pointer},code,message,reason);
    };
    for(const name of bodyFields.keys())if(!['content','required','description'].includes(name)&&!name.startsWith('x-'))
        block(scope.pointer+'/'+escape(name),'migration.form.body-metadata','Swagger form parameters have no standard owner for this active Request Body field');
    const mediaFields=media.map(at=>formMembers(at.planned));
    const emptyExamples=!mediaFields.some(value=>value.has('example')||formMembers(value.get('examples')).size)&&mediaFields.some(value=>value.has('examples'));
    if(emptyExamples){
        const fallback=media.map(at=>at.occurrence?.schema&&schemaExampleCandidates(graph,at.occurrence.schema));
        if(fallback.some(value=>value&&!value.complete)){
            block(scope.pointer,'migration.body.example-proof','The captured schema example selection did not complete','unavailable-proof');return;
        }
        if(mediaFields.some((value,index)=>!value.has('examples')&&fallback[index]?.values.length)){
            block(scope.pointer,'migration.body.media-metadata','Swagger formData cannot preserve these different whole-body example selections');return;
        }
    }
    const identities=media.map(at=>proof.identity(at,emptyExamples));
    if(!identities.length||identities.some(value=>value===undefined||value!==identities[0])){
        block(scope.pointer,'migration.form.media-schema','Swagger formData has one field set; no common captured schema certificate establishes these media alternatives','unavailable-proof');return;
    }
    const object=proof.object(media[0],emptyExamples);if(!object)return;
    const properties=object.fields,required=object.required;
    for(const [index,alternative]of media.entries())for(const name of mediaFields[index].keys())if(!['schema','encoding'].includes(name)){
        if(!name.startsWith('x-')&&!(name==='examples'&&formMembers(mediaFields[index].get(name)).size===0))
            block(scope.pointer+'/content/'+escape(alternative.mediaType)+'/'+escape(name),'migration.form.media','Swagger formData parameters have no standard media-example owner; a wire example cannot become a field/schema annotation');
    }
    if(!properties.size){block(origin,'migration.form.fields','No fixed field set or body-presence certificate establishes equivalent Swagger formData bindings','unavailable-proof');return;}
    if((formValue(bodyFields.get('required'))===true)!==(required.size>0))
        block(bodyFields.has('required')?scope.pointer+'/required':scope.pointer,'migration.form.presence','Independent Swagger parameters cannot preserve this conditional form-body presence');
    if([...required].some(name=>!properties.has(name)))block(origin+'/required','migration.form.required','Every required form field needs a captured parameter definition');
    const collections=new Map<string,string>(),files=new Set<string>(),binaryUses=new BinaryUses(graph),semantics=new FormSemantics(graph),proofs=new MigrationSchemaProofs(graph);
    const flatPlans=new Map<string,MigrationFlatPlan<Value>>();
    const encoding=(alternative:number,name:string)=>formMembers(formMembers(mediaFields[alternative].get('encoding')).get(name));
    const raw=(captured:GraphScope,at:FormMedia,kind:'part'|'body')=>binaryUses.inspect(captured).some(use=>rawBinaryUse(use)&&use.kind===kind&&
        use.source.resource===(at.occurrence?.use.resource??scope.resource)&&use.source.pointer===(at.occurrence?.use.pointer??scope.pointer+'/content/'+escape(at.mediaType)));
    for(const [name,field]of properties){
        const original=origin+'/properties/'+escape(name),captured=field.scope,shape=semantics.shape(captured.resource,captured.pointer),tupleRule=encoding(0,name);
        const tupleRaw=modernFamily(scope.family)&&shape.types?.includes('array')&&shape.prefixItems?.length===1&&
            rawBinaryUse({kind:'part',mediaType:formValue(tupleRule.get('contentType')) as string??shape.prefixItems[0].defaultContentType,source:scope,schema:captured,path:[]});
        const fileArray=proofs.conjuncts(captured).some(part=>{
            const item=graph.scopeAs(part.resource,part.pointer+'/items','schema');return item&&raw(item,media[0],'part');
        });
        if(fileArray||tupleRaw){
            const unstyled=media.every((_,index)=>scope.family==='3.0'||!['style','explode','allowReserved'].some(field=>encoding(index,name).has(field)));
            const plan=unstyled?proof.file(field,media[0],true,tupleRaw):undefined;
            if(plan){files.add(name);flatPlans.set(name,plan);}
            else block(original,'migration.form.file-array','Swagger Items Objects forbid files and duplicate name/in Parameters are forbidden; no single-file cardinality/assertion/serialization certificate was established','unavailable-proof');
        }else if(raw(captured,media[0],'part')){
            const plan=proof.file(field,media[0],false,false);
            if(plan){files.add(name);flatPlans.set(name,plan);}
            else block(original,'migration.form.file-constraint','Swagger file parameters have no internal string/octet assertion model for this constrained raw field');
        }else{
            const plan=proof.flat(field);if(plan)flatPlans.set(name,plan);
            else {valid=false;if(shape.types?.length===1&&shape.types[0]==='object')block(original,'migration.form.field-type','This form field needs an additional flat Swagger representation');}
        }
    }
    const value=(plan:MigrationFlatPlan<Value>,name:string)=>formValue(plan.fields.get(name));
    const flat=(property:MigrationFlatPlan<Value>,location:string,allowed:ReadonlySet<string>)=>{
        if(value(property,'format')==='binary')block(location+'/format','migration.form.binary','An octet string in a text-only form field has no proved Swagger string serialization','unavailable-proof');
        for(const field of property.fields.keys())if(!allowed.has(field)&&!field.startsWith('x-'))block(location+'/'+escape(field),'migration.form.field-keyword','This Schema Object field is not a flat Swagger parameter field');
    };
    for(const [name,property]of flatPlans){
        const location=origin+'/properties/'+escape(name),array=property.type==='array',itemEnum=property.items?value(property.items,'enum'):undefined;
        if(!primitiveTypes.has(property.type)&&!array&&!files.has(name)){block(location,'migration.form.field-type','This form field needs an additional flat Swagger representation');continue;}
        flat(property,location,array?arrayFields:flatFields);
        if(array){const items=property.items;if(!items||!primitiveTypes.has(items.type))block(location+'/items','migration.form.items','This form array needs concrete primitive Items Object rules');else flat(items,location+'/items',itemFields);}
        let selectedCollection:string|undefined;
        for(const [index,alternative]of media.entries()){
            const multipart=alternative.mediaType.split(';')[0].trim().toLowerCase()==='multipart/form-data',rule=encoding(index,name);
            const ruleValue=(name:string)=>formValue(rule.get(name)),encodingLocation=scope.pointer+'/content/'+escape(alternative.mediaType)+'/encoding/'+escape(name);
            if(files.has(name)&&!multipart)block(location,'migration.form.file-media','Swagger file formData parameters require multipart/form-data');
            if(multipart&&value(property,'format')==='byte')block(location+'/format','migration.form.encoded-part','Swagger formData has no Encoding Object binding for a base64 multipart part');
            const styled=(!multipart||modernFamily(scope.family))&&['style','explode','allowReserved'].some(field=>rule.has(field));
            for(const field of rule.keys())if(!['style','explode','allowReserved','contentType','headers'].includes(field)&&!field.startsWith('x-'))block(encodingLocation+'/'+escape(field),'migration.form.encoding-metadata','Swagger has no Encoding Object metadata owner');
            for(const header of formMembers(rule.get('headers')).keys())if(multipart&&header.toLowerCase()!=='content-type')block(encodingLocation+'/headers/'+escape(header),'migration.form.part-header','Swagger formData cannot retain applicable part header or transfer-encoding constraints');
            if(rule.has('contentType')&&!styled){
                const expected=files.has(name)?'application/octet-stream':'text/plain';
                if(ruleValue('contentType')!==expected&&!(value(property,'format')==='byte'&&!multipart&&ruleValue('contentType')==='application/octet-stream'))block(encodingLocation+'/contentType','migration.form.part-media','Swagger formData cannot retain this field-specific media serialization');
            }
            if(!multipart&&ruleValue('allowReserved')===true)block(encodingLocation+'/allowReserved','migration.form.reserved','Swagger form parameters cannot request reserved expansion');
            if(!array&&styled&&(ruleValue('style')??'form')!=='form')block(encodingLocation,'migration.form.scalar-style','This scalar style has no defined Swagger form serialization');
            if(array){
                const style=ruleValue('style')??'form',explode=ruleValue('explode')??(style==='form');
                const collection=styled?(style==='form'?explode?'multi':'csv':!explode&&style==='spaceDelimited'?'ssv':!explode&&style==='pipeDelimited'?'pipes':undefined):'multi';
                if(collection){
                    if(selectedCollection!==undefined&&selectedCollection!==collection)block(encodingLocation,'migration.form.media-collection','Swagger has one collectionFormat per field; these media alternatives use different delimiters');
                    selectedCollection=collection;collections.set(name,collection);
                    const separator=collection==='csv'?',':collection==='ssv'?' ':'|';
                    if(collection!=='multi'&&property.items?.type==='string'&&(!Array.isArray(itemEnum)||itemEnum.some(item=>typeof item!=='string'||item.includes(separator))))block(location+'/items','migration.form.collection-boundary','No exhaustive separator-free item-language certificate establishes the RFC6570 and Swagger split boundaries','unavailable-proof');
                }else block(rule.size?encodingLocation:location,'migration.form.array-encoding','This array encoding needs an additional serialization-preserving mapping');
            }
        }
    }
    for(const name of formMembers(mediaFields[0].get('encoding')).keys())if(!properties.has(name))block(scope.pointer+'/content/'+escape(media[0].mediaType)+'/encoding/'+escape(name),'migration.form.encoding-owner','This encoding needs a retained form property owner');
    if(!valid)return;
    return Object.freeze([...flatPlans].map(([name,schema])=>Object.freeze({name,scope:properties.get(name)!.scope,schema,required:required.has(name),
        ...(['string','array'].includes(schema.type)?{allowEmptyValue:true}:{}),...(collections.has(name)?{collectionFormat:collections.get(name)!}:{})})));
}

export type MigrationFormDataOutput=Readonly<{
    parameters:readonly MigrationOutputOccurrence[];
    history:readonly Readonly<{source:SourceLocation;label:string}>[];preserved:readonly GraphScope[];
    replacement:Readonly<{context:ReferenceGraph;application:GraphScope;scope:GraphScope;proof:Readonly<{
        kind:'request-body-form-data';chain:readonly GraphScope[];media:readonly MigrationMediaOccurrence[];
        required:boolean;parameters:readonly FormParameter<Value>[];
    }>}>;
}>;

/** Emit actual final formData Parameters from original captured declarations.
 * Raw file inputs keep their original part domain; a lowered string Schema is
 * never used as evidence that a modern octet part is a Swagger file. */
export function compileMigrationFormData(context:ReferenceGraph,bodyScope:GraphScope,issue:MigrationIssue,callbacks:Readonly<{
    schema:(scope:GraphScope,projection?:MigrationSchemaProjection)=>Value;
    rawSchema:(scope:GraphScope,media:MigrationMediaOccurrence)=>Value;
    media?:readonly Readonly<{occurrence:MigrationMediaOccurrence;planned:Value;schema?:Value}>[];
}>):MigrationFormDataOutput|undefined {
    if(bodyScope.kind!=='request-body')return;
    let scope=bodyScope;const chain:GraphScope[]=[],seen=new Set<string>();
    while(true){
        const id=scope.resource+'#'+scope.pointer;
        if(seen.has(id)||seen.size>=128){issue(bodyScope,'migration.body.reference','The body reference chain has no bounded concrete owner','source-incomplete');return;}
        seen.add(id);chain.push(scope);
        if(typeof context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value?.$ref!=='string')break;
        const edge=context.referenceAs(scope.resource,scope.pointer,'$ref','request-body'),target=edge?.resolution==='resolved'?context.scopeAs(edge.targetResource!,edge.targetPointer!,'request-body'):undefined;
        if(!target){issue(bodyScope,'migration.body.reference','The body reference chain has no bounded concrete owner','source-incomplete');return;}scope=target;
    }
    const capture=(at:GraphScope)=>capturedMigrationOccurrence(context.docs.get(at.resource)!,at.pointer,{context,scope:at});
    const supplied=callbacks.media??[...migrationMediaOccurrences(context)].filter(at=>at.context.kind==='request-body'&&at.context.resource===scope.resource&&at.context.pointer===scope.pointer).map(occurrence=>{
        const schema=occurrence.schema?callbacks.schema(occurrence.schema):undefined;
        return {occurrence,planned:{...capture(occurrence.definition) as Extract<Value,{kind:'captured'}>,fields:new Map(schema?[['schema',schema]]:[])},schema};
    });
    const media:FormMedia[]=supplied.map(at=>({occurrence:at.occurrence,mediaType:at.occurrence.mediaType,planned:at.planned,schema:at.schema??formMembers(at.planned).get('schema')}));
    if(media.some(at=>!['application/x-www-form-urlencoded','multipart/form-data'].includes(at.mediaType.split(';')[0].trim().toLowerCase()))){
        issue(scope,'migration.body.form-media','Swagger cannot combine a body parameter and formData parameters or describe generic multipart field framing','target-representation');return;
    }
    const sourceScope=(input:Value):GraphScope|undefined=>{
        let at=input;const seen=new Set<Value>();
        while(!seen.has(at)){
            seen.add(at);
            const candidates=[...(at.kind==='captured'?[{context:at.context,scope:at.scope,document:at.document,pointer:at.pointer}]:[]),...(at.origin?[at.origin]:[]),...at.origins??[]];
            for(const source of candidates){
                if(source.context===context&&source.scope?.kind==='schema'&&source.scope.pointer===source.pointer)return source.scope;
                const actual=context.scopeAs(source.document.id,source.pointer,'schema');if(actual)return actual;
            }
            if(at.kind!=='reference')return;at=at.target;
        }
    };
    const parameters=formBody(context,scope,capture(scope),media,issue,{
        identity:(at,omit)=>at.schema?mediaSchemaOccurrenceIdentity(at.schema,false,omit):undefined,
        object:(at,omit)=>{
            const original=at.occurrence?.schema??(at.schema&&sourceScope(at.schema));
            if(!at.schema||!original){issue(scope,'migration.form.schema-owner','The form object has no captured Schema Object binding','source-incomplete');return;}
            return planFormObjectOccurrence(context,original,at.schema,issue,omit);
        },
        flat:field=>planFlatOccurrence(context,[field.scope],field.inputs.length===1?field.inputs[0]:
            {kind:'mapping',fields:new Map([['allOf',{kind:'array',members:field.inputs}]])},issue),
        file:(field,at,singleton)=>{
            const scopes=[...new Set(field.inputs.map(input=>sourceScope(input)??field.scope))];
            const inputs=scopes.map(scope=>callbacks.rawSchema(scope,at.occurrence!));
            const representation=scope.family==='3.0'?'oas3.0-octet-string':'modern-raw-part';
            return singleton?planSingletonFormFileOccurrence(inputs,representation):planFormFileOccurrence(inputs,representation);
        },
    });
    if(!parameters)return;
    const render=(plan:MigrationFlatPlan<Value>):ReadonlyMap<string,Value>=>new Map([...plan.fields,...(plan.items?[['items',{kind:'mapping',fields:render(plan.items)} as Value] as const]:[])]);
    const output=parameters.map(parameter=>({kind:'mapping',fields:new Map<string,Value>([
        ...render(parameter.schema),['name',migrationValueOccurrence(parameter.name)],['in',migrationValueOccurrence('formData')],['required',migrationValueOccurrence(parameter.required)],
        ...(parameter.allowEmptyValue===undefined?[]:[['allowEmptyValue',migrationValueOccurrence(parameter.allowEmptyValue)] as const]),
        ...(parameter.collectionFormat===undefined?[]:[['collectionFormat',migrationValueOccurrence(parameter.collectionFormat)] as const]),
    ]),nativeKind:'parameter',origin:{document:context.docs.get(parameter.scope.resource)!,pointer:parameter.scope.pointer,context,scope:parameter.scope,complete:false}} as Value));
    const preserved=new Set<GraphScope>();
    for(const at of media){
        if(at.occurrence?.schema)preserved.add(at.occurrence.schema);
        if(at.occurrence?.itemSchema)preserved.add(at.occurrence.itemSchema);
        if(at.occurrence)for(const header of context.containedScopes(at.occurrence.definition))if(header.kind==='header'){
            if(context.entryReferences().some(reference=>reference.kind==='header'&&reference.resolution==='resolved'&&reference.targetResource===header.resource&&reference.targetPointer===header.pointer))preserved.add(header);
            else{
                const schemas=context.containedScopes(header).filter(child=>child.kind==='schema');
                for(const schema of schemas)if(!schemas.some(parent=>parent!==schema&&parent.resource===schema.resource&&schema.pointer.startsWith(parent.pointer+'/')))preserved.add(schema);
            }
        }
    }
    return Object.freeze({parameters:Object.freeze(output),history:Object.freeze(chain.map(source=>Object.freeze({source,label:'form_body'}))),preserved:Object.freeze([...preserved]),
        replacement:Object.freeze({context,application:bodyScope,scope,proof:Object.freeze({kind:'request-body-form-data',chain:Object.freeze(chain),media:Object.freeze(media.map(at=>at.occurrence!)),
            required:context.docs.get(scope.resource)!.dataNode(scope.pointer)!.value.required===true,parameters})}),
    });
}

/** Temporary material admission only. The original form language, presence,
 * file/cardinality and serialization checks above are shared with final output. */
export function planDowngradeFormBody(graph:ReferenceGraph,source:SourcePlan,scope:GraphScope,pointer:string,media:string,issue:MigrationIssue,
    owners:MigrationSchemaOwners,sources:ReadonlyMap<string,SourcePlan>):MigrationFormBodyPlan|undefined {
    const capture=(at:SourceLocation)=>capturedMigrationOccurrence(sources.get(at.resource)!.doc,at.pointer);
    const captured=[...migrationMediaOccurrences(graph)];
    const alternatives=[...source.doc.dataNode(pointer+'/content')?.children.keys()??[]],ordered=[media,...alternatives.filter(name=>name!==media)];
    const input:FormMedia[]=ordered.map(name=>({mediaType:name,
        occurrence:captured.find(at=>at.use.resource===scope.resource&&at.use.pointer===scope.pointer+'/content/'+escape(name)),
        planned:capture({resource:source.doc.id,pointer:pointer+'/content/'+escape(name)}),schema:capture({resource:source.doc.id,pointer:pointer+'/content/'+escape(name)+'/schema'})}));
    const into=(plan:MigrationFlatPlan|undefined):MigrationFlatPlan<Value>|undefined=>plan?{type:plan.type,fields:new Map([...plan.fields].map(([name,field])=>[name,'source'in field?capture(field.source):migrationValueOccurrence(new RawJsonValue(field.raw))])),...(plan.items?{items:into(plan.items)}:{})}:undefined;
    const locations=(field:FormField)=>field.inputs.map(at=>{if(at.kind!=='captured')throw new SourceError('migration.form.capture','A material form field lost its captured input');return {resource:at.document.id,pointer:at.pointer};});
    const result=formBody(graph,scope,capture({resource:source.doc.id,pointer}),input,issue,{
        identity:(at,omit)=>mediaSchemaIdentity(source,pointer+'/content/'+escape(at.mediaType)+'/schema',sources,owners,false,omit),
        object:(at,omit)=>{
            const original=graph.scopeAs(scope.resource,scope.pointer+'/content/'+escape(at.mediaType)+'/schema','schema');
            const selected=planFormObject(graph,sources,owners,source,pointer+'/content/'+escape(at.mediaType)+'/schema',scope,issue,original,omit);
            return selected?{scope:selected.scope,required:selected.required,fields:new Map([...selected.fields].map(([name,field])=>[name,{scope:field.scope,inputs:field.inputs.map(capture)}]))}:undefined;
        },
        flat:field=>into(planFlatSchema(graph,sources,owners,locations(field),issue,[field.scope])),
        file:(field,_at,singleton,tuple)=>into(singleton?planSingletonFormFile(sources,owners,locations(field),!tuple):planFormFile(sources,owners,locations(field))),
    });
    if(!result)return;
    const out=(plan:MigrationFlatPlan<Value>):MigrationFlatPlan=>({type:plan.type,fields:new Map<string,MigrationFlatValue>([...plan.fields].map(([name,field])=>[name,
        field.kind==='captured'?{source:{resource:field.document.id,pointer:field.pointer}}:{raw:migrationFlatValueJson(field)}])),...(plan.items?{items:out(plan.items)}:{})});
    const fields:MigrationFieldPlan[]=[...planRetainFormHeaderOwners(graph,owners,source,scope,pointer)];
    for(const alternative of alternatives){
        const at=pointer+'/content/'+escape(alternative)+'/schema',captured=owners.capturedSchema({resource:source.doc.id,pointer:at})??graph.scopeAs(scope.resource,scope.pointer+'/content/'+escape(alternative)+'/schema','schema');
        if(captured)fields.push({kind:'preserve',source:{resource:source.doc.id,pointer:at},scope:captured,context:owners.contextOf(captured)??graph,layout:'array-item',label:alternative===media?'form_object':'form_alternative'});
    }
    return {parameters:Object.freeze(result.map(({scope,...parameter})=>({...parameter,schema:out(parameter.schema)}))),fields:Object.freeze(fields)};
}
