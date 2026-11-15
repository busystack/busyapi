import type {GraphScope,ReferenceGraph} from './reference_graph';
import {escape} from './document';
import type {SourcePlan} from './source_plan';
import type {MigrationFieldPlan} from './migration_emission';
import type {MigrationIssue} from './migration_schema';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import {planFlatSchema,type MigrationFlatPlan} from './migration_flat_items';
import {planFormObject,mediaSchemaIdentity,planRetainFormHeaderOwners} from './migration_media_schema';
import {BinaryUses,rawBinaryUse} from './migration_binary';
import {modernFamily} from './specification';
import {planFormFile,planSingletonFormFile} from './migration_form_files';
import {MigrationSchemaProofs} from './migration_schema_proofs';
import {FormSemantics} from './form_semantics';
import {schemaExampleCandidates} from './schema_examples';

const flatFields:ReadonlySet<string>=new Set(['type','format','description','default','enum','maximum','exclusiveMaximum','minimum','exclusiveMinimum','maxLength','minLength','pattern','multipleOf']);
const arrayFields:ReadonlySet<string>=new Set([...flatFields,'items','minItems','maxItems','uniqueItems']);
const itemFields:ReadonlySet<string>=new Set([...flatFields].filter(name=>name!=='description'));
const primitiveTypes:ReadonlySet<string>=new Set(['string','number','integer','boolean']);

export type MigrationFormParameter=Readonly<{
    name:string;schema:MigrationFlatPlan;required:boolean;allowEmptyValue?:boolean;collectionFormat?:string;
}>;
export type MigrationFormBodyPlan=Readonly<{
    parameters:readonly MigrationFormParameter[];fields:readonly MigrationFieldPlan[];
}>;

/** OAS 3.0 §4.7.15 and Swagger 2.0 §6.4.9. Qualify the final flat fields
 * against one captured body, without creating intermediate schemas or moving
 * the body through a temporary Parameter slot. */
export function planDowngradeFormBody(graph:ReferenceGraph,source:SourcePlan,scope:GraphScope,pointer:string,media:string,issue:MigrationIssue,
    owners:MigrationSchemaOwners,sources:ReadonlyMap<string,SourcePlan>):MigrationFormBodyPlan|undefined {
    const body=source.doc.dataNode(pointer)!;
    const at=pointer+'/content/'+escape(media);
    const origin=scope.pointer+'/content/'+escape(media)+'/schema';
    let valid=true;
    const block=(pointer:string,code:string,message:string,reason:'implementation'|'unavailable-proof'|'target-representation'='target-representation')=>{
        valid=false;issue({resource:scope.resource,pointer},code,message,reason);
    };
    // The coordinator retains the original body once, including its exact
    // metadata and rendered descriptions; its fields need no duplicate history.
    const annotations=[...body.children.keys()].filter(name=>name==='description'||name.startsWith('x-'));
    const fields:MigrationFieldPlan[]=[];
    for(const name of body.children.keys())if(!['content','required',...annotations].includes(name))
        block(scope.pointer+'/'+escape(name),'migration.form.body-metadata','Swagger form parameters have no standard owner for this active Request Body field');
    const content=source.doc.dataNode(pointer+'/content');
    const alternatives=[...content?.children.keys()??[]];
    // An explicitly empty media map suppresses whole-body schema samples.
    // Keep the existing selection proof without cloning and stripping schemas.
    const mediaNodes=alternatives.map(name=>source.doc.dataNode(pointer+'/content/'+escape(name))!);
    const emptyExamples=!mediaNodes.some(value=>value.children.has('example')||value.children.get('examples')?.children.size)&&
        mediaNodes.some(value=>value.children.has('examples'));
    if(emptyExamples){
        const fallback=alternatives.map(name=>{
            const schema=graph.scopeAs(scope.resource,scope.pointer+'/content/'+escape(name)+'/schema','schema');
            return schema&&schemaExampleCandidates(graph,schema);
        });
        if(fallback.some(value=>value&&!value.complete)){
            block(scope.pointer,'migration.body.example-proof','The captured schema example selection did not complete','unavailable-proof');return;
        }
        if(mediaNodes.some((value,index)=>!value.children.has('examples')&&fallback[index]?.values.length)){
            block(scope.pointer,'migration.body.media-metadata','Swagger formData cannot preserve these different whole-body example selections');return;
        }
    }
    const identities=alternatives.map(name=>mediaSchemaIdentity(source,pointer+'/content/'+escape(name)+'/schema',sources,owners,false,emptyExamples));
    if(!identities.length||identities.some(value=>value===undefined||value!==identities[0])){
        block(scope.pointer,'migration.form.media-schema','Swagger formData has one field set; no common captured schema certificate establishes these media alternatives','unavailable-proof');return;
    }
    const object=planFormObject(graph,sources,owners,source,at+'/schema',scope,issue,graph.scopeAs(scope.resource,origin,'schema'),emptyExamples);
    if(!object)return;
    fields.push(...planRetainFormHeaderOwners(graph,owners,source,scope,pointer));
    const properties=object.fields;
    for(const alternative of alternatives)for(const name of [...source.doc.node(pointer+'/content/'+escape(alternative)).children.keys()])if(!['schema','encoding'].includes(name)){
        const original=scope.pointer+'/content/'+escape(alternative)+'/'+escape(name),at=pointer+'/content/'+escape(alternative)+'/'+escape(name);
        if(!name.startsWith('x-')&&!(name==='examples'&&source.doc.dataNode(at)?.children.size===0))
            block(original,'migration.form.media','Swagger formData parameters have no standard media-example owner; a wire example cannot become a field/schema annotation');
    }
    if(!properties.size){block(origin,'migration.form.fields','No fixed field set or body-presence certificate establishes equivalent Swagger formData bindings','unavailable-proof');return;}
    const required=object.required;
    if((body.value.required===true)!==(required.size>0))
        block(body.children.has('required')?scope.pointer+'/required':scope.pointer,'migration.form.presence','Independent Swagger parameters cannot preserve this conditional form-body presence','target-representation');
    if([...required].some(name=>!properties.has(name)))
        block(origin+'/required','migration.form.required','Every required form field needs a captured parameter definition');
    const collections=new Map<string,string>();
    const files=new Set<string>(),binaryUses=new BinaryUses(graph),semantics=new FormSemantics(graph),proofs=new MigrationSchemaProofs(graph);
    const flatPlans=new Map<string,MigrationFlatPlan>();
    for(const name of properties.keys()){
        const original=origin+'/properties/'+escape(name),field=properties.get(name)!,captured=field.scope;
        const raw=binaryUses.inspect(captured).some(use=>rawBinaryUse(use)&&use.kind==='part'&&use.source.resource===scope.resource&&use.source.pointer===scope.pointer+'/content/'+escape(media));
        const value=field.inputs.length===1?sources.get(field.inputs[0].resource)!.doc.dataNode(field.inputs[0].pointer)!.value:{};
        const shape=semantics.shape(captured.resource,captured.pointer);
        const tupleRule=source.doc.dataNode(pointer+'/content/'+escape(media)+'/encoding/'+escape(name))?.value;
        const tupleRaw=modernFamily(scope.family)&&shape.types?.includes('array')&&shape.prefixItems?.length===1&&
            rawBinaryUse({kind:'part',mediaType:tupleRule?.contentType??shape.prefixItems[0].defaultContentType,source:scope,schema:captured,path:[]});
        const fileArray=proofs.conjuncts(captured).some(part=>{
            const item=graph.scopeAs(part.resource,part.pointer+'/items','schema');
            return item&&binaryUses.inspect(item).some(use=>rawBinaryUse(use)&&use.kind==='part'&&use.source.resource===scope.resource&&use.source.pointer===scope.pointer+'/content/'+escape(media));
        });
        if(fileArray||tupleRaw){
            const unstyled=alternatives.every(alternative=>scope.family==='3.0'||!['style','explode','allowReserved'].some(field=>
                source.doc.dataNode(pointer+'/content/'+escape(alternative)+'/encoding/'+escape(name)+'/'+field)));
            const plan=unstyled?planSingletonFormFile(sources,owners,field.inputs,!tupleRaw):undefined;
            if(plan){files.add(name);flatPlans.set(name,plan);}
            else block(original,'migration.form.file-array','Swagger Items Objects forbid files and duplicate name/in Parameters are forbidden; no single-file cardinality/assertion/serialization certificate was established','unavailable-proof');
        }else if(raw&&(!value.type||value.type==='string'&&value.format==='binary')){
            const plan=planFormFile(sources,owners,field.inputs);
            if(!plan)block(original,'migration.form.file-constraint','Swagger file parameters have no internal string/octet assertion model for this constrained raw field');
            else {files.add(name);flatPlans.set(name,plan);}
        }else{
            const plan=planFlatSchema(graph,sources,owners,field.inputs,issue,[captured]);
            if(plan)flatPlans.set(name,plan);
            else{
                valid=false;
                if(shape.types?.length===1&&shape.types[0]==='object')
                    block(original,'migration.form.field-type','This form field needs an additional flat Swagger representation');
            }
        }
    }
    // These reads select representation rules only. Emission retains each
    // original field subtree/raw number; parsed values never replace its bytes.
    const value=(plan:MigrationFlatPlan,name:string):unknown=>{
        const field=plan.fields.get(name);return field&&('raw' in field?JSON.parse(field.raw):sources.get(field.source.resource)!.doc.dataNode(field.source.pointer)!.value);
    };
    const flat=(property:MigrationFlatPlan,location:string,allowed:ReadonlySet<string>)=>{
        if(value(property,'format')==='binary')block(location+'/format','migration.form.binary','An octet string in a text-only form field has no proved Swagger string serialization','unavailable-proof');
        for(const field of property.fields.keys())if(!allowed.has(field)&&!field.startsWith('x-'))
            block(location+'/'+escape(field),'migration.form.field-keyword','This Schema Object field is not a flat Swagger parameter field');
    };
    for(const [name,property]of flatPlans){
        const location=origin+'/properties/'+escape(name),array=property.type==='array';
        const itemEnum=property.items?value(property.items,'enum'):undefined;
        if(!primitiveTypes.has(property.type)&&!array&&!files.has(name)){
            block(location,'migration.form.field-type','This form field needs an additional flat Swagger representation');continue;
        }
        flat(property,location,array?arrayFields:flatFields);
        if(array){
            const items=property.items;
            if(!items||!primitiveTypes.has(items.type))
                block(location+'/items','migration.form.items','This form array needs concrete primitive Items Object rules');
            else flat(items,location+'/items',itemFields);
        }
        let selectedCollection:string|undefined;
        for(const alternative of alternatives){
            const multipart=alternative.split(';')[0].trim().toLowerCase()==='multipart/form-data';
            const alternativeAt=pointer+'/content/'+escape(alternative);
            const encoding=source.doc.dataNode(alternativeAt+'/encoding/'+escape(name)),rule=encoding?.value??{};
            if(files.has(name)&&!multipart)block(location,'migration.form.file-media','Swagger file formData parameters require multipart/form-data');
            if(multipart&&value(property,'format')==='byte')block(location+'/format','migration.form.encoded-part','Swagger formData has no Encoding Object binding for a base64 multipart part');
            const styled=(!multipart||modernFamily(scope.family))&&['style','explode','allowReserved'].some(field=>Object.hasOwn(rule,field));
            const encodingLocation=scope.pointer+'/content/'+escape(alternative)+'/encoding/'+escape(name);
            if(encoding)for(const field of encoding.children.keys())if(!['style','explode','allowReserved','contentType','headers'].includes(field)&&!field.startsWith('x-'))
                block(encodingLocation+'/'+escape(field),'migration.form.encoding-metadata','Swagger has no Encoding Object metadata owner');
            if(encoding?.children.has('headers'))for(const header of Object.keys(rule.headers??{}))if(multipart&&header.toLowerCase()!=='content-type')
                block(encodingLocation+'/headers/'+escape(header),'migration.form.part-header','Swagger formData cannot retain applicable part header or transfer-encoding constraints');
            if(rule.contentType!==undefined&&!styled){
                const expected=files.has(name)?'application/octet-stream':'text/plain';
                if(rule.contentType!==expected&&!(value(property,'format')==='byte'&&!multipart&&rule.contentType==='application/octet-stream'))
                    block(encodingLocation+'/contentType','migration.form.part-media','Swagger formData cannot retain this field-specific media serialization');
            }
            if(!multipart&&rule.allowReserved===true)
                block(encodingLocation+'/allowReserved','migration.form.reserved','Swagger form parameters cannot request reserved expansion','target-representation');
            if(!array&&styled&&(rule.style??'form')!=='form')
                block(encodingLocation,'migration.form.scalar-style','This scalar style has no defined Swagger form serialization','target-representation');
            if(array){
                const style=rule.style??'form',explode=rule.explode??(style==='form');
                // Encoding by name applies the default content type to each item,
                // including OAS 3.2 §4.15.1.1. Primitive items remain repeated fields.
                const collection=styled?(style==='form'?explode?'multi':'csv':!explode&&style==='spaceDelimited'?'ssv':!explode&&style==='pipeDelimited'?'pipes':undefined):'multi';
                if(collection){
                    if(selectedCollection!==undefined&&selectedCollection!==collection)block(encodingLocation,'migration.form.media-collection','Swagger has one collectionFormat per field; these media alternatives use different delimiters');
                    selectedCollection=collection;
                    collections.set(name,collection);
                    const items=property.items,separator=collection==='csv'?',':collection==='ssv'?' ':'|';
                    // Swagger flat collections split a decoded value. RFC6570 CSV
                    // can escape a separator inside an item before joining it.
                    // Require a finite proof when string items can contain it.
                    if(collection!=='multi'&&items?.type==='string'&&
                        (!Array.isArray(itemEnum)||itemEnum.some(item=>typeof item!=='string'||item.includes(separator))))
                        block(location+'/items','migration.form.collection-boundary','No exhaustive separator-free item-language certificate establishes the RFC6570 and Swagger split boundaries','unavailable-proof');
                }else block(encoding?encodingLocation:location,'migration.form.array-encoding','This array encoding needs an additional serialization-preserving mapping');
            }
        }
    }
    for(const [name]of source.doc.dataNode(at+'/encoding')?.children??[])if(!properties.has(name))
        block(scope.pointer+'/content/'+escape(media)+'/encoding/'+escape(name),'migration.form.encoding-owner','This encoding needs a retained form property owner');
    if(!valid)return;
    const parameters=[...flatPlans].map(([name,schema]):MigrationFormParameter=>({
        name,schema,required:required.has(name),...(['string','array'].includes(schema.type)?{allowEmptyValue:true}:{}),
        ...(collections.has(name)?{collectionFormat:collections.get(name)!}:{}),
    }));
    for(const alternative of alternatives){
        const at=pointer+'/content/'+escape(alternative)+'/schema',captured=alternative===media?object.scope:
            owners.capturedSchema({resource:source.doc.id,pointer:at})??graph.scopeAs(scope.resource,scope.pointer+'/content/'+escape(alternative)+'/schema','schema');
        if(captured)fields.push({kind:'preserve',source:{resource:source.doc.id,pointer:at},scope:captured,
            context:owners.contextOf(captured)??graph,layout:'array-item',label:alternative===media?'form_object':'form_alternative'});
    }
    return {parameters:Object.freeze(parameters),fields:Object.freeze(fields)};
}
