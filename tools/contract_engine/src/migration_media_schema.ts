import {escape,SourceError,SourceDocument,RawJsonValue} from './document';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import type {SourceLocation,SourcePlan} from './source_plan';
import type {MigrationIssue} from './migration_schema';
import type {MigrationFieldPlan} from './migration_emission';
import type {MigrationMediaOccurrence} from './migration_media_objects';
import type {GraphScope,ReferenceGraph} from './reference_graph';
import {BinaryUses,rawBinaryUse} from './migration_binary';
import {runtimeMediaKind} from './runtime_media';
import {runtimeBinaryMedia} from './runtime_binary';
import {pointerFragment,schemaResourceContextIdentity} from './reference_graph';
import {mediaTypes} from './media_types';
import {decimal} from './exact_numbers';
import {MigrationArrayBounds} from './migration_schema_arrays';
import {capturedMigrationOccurrence,migrationValueOccurrence,type MigrationOutputOccurrence} from './migration_occurrences';

/** OAS 3.0/3.1 apply Encoding only to request bodies. OAS 3.2 extends
 * applicable multipart encoding to other media occurrences. Content-Type in
 * Encoding.headers is ignored in every family. */
export function inactiveEncodingHeader(graph:ReferenceGraph,header:GraphScope):boolean {
    const positional=/^(.*)\/(prefixEncoding\/(\d+)|itemEncoding)\/headers\/([^/]+)$/.exec(header.pointer);
    if(positional){
        if(positional[4].replaceAll('~1','/').replaceAll('~0','~').toLowerCase()==='content-type')return true;
        const media=graph.scopeAs(header.resource,positional[1],'media');
        const schema=media&&graph.scopeAs(media.resource,media.pointer+'/schema','schema');
        const maximum=schema?new MigrationArrayBounds(graph).maximum(schema):undefined;
        const prefix=media?graph.docs.get(media.resource)!.dataNode(media.pointer+'/prefixEncoding')?.children.size??0:0;
        if(maximum!==undefined&&maximum<=(positional[3]===undefined?prefix:Number(positional[3])))return true;
    }
    const marker=header.pointer.lastIndexOf('/content/');if(marker<0)return false;
    const suffix=header.pointer.slice(marker+'/content/'.length),match=/^([^/]+)\/encoding\/[^/]+\/headers\/([^/]+)$/.exec(suffix);
    if(!match)return false;
    const media=match[1].replaceAll('~1','/').replaceAll('~0','~').split(';')[0].trim().toLowerCase();
    const name=match[2].replaceAll('~1','/').replaceAll('~0','~').toLowerCase();
    const request=graph.scopeAs(header.resource,header.pointer.slice(0,marker),'request-body');
    return name==='content-type'||!media.startsWith('multipart/')||!request&&header.family!=='3.2';
}

export function inactiveMigrationHeader(graph:ReferenceGraph,header:GraphScope):boolean {
    const marker=header.pointer.lastIndexOf('/headers/');
    if(marker>=0&&header.pointer.slice(marker+9).replaceAll('~1','/').replaceAll('~0','~').toLowerCase()==='content-type'&&
        graph.scopeAs(header.resource,header.pointer.slice(0,marker),'response'))return true;
    return inactiveEncodingHeader(graph,header);
}

type FormHeaderCapture=Readonly<{header:GraphScope;pointer:string;native:boolean;schemas:readonly GraphScope[]}>;

/** Select the captured typed owners independently of their final placement. */
function* formHeaderCaptures(graph:ReferenceGraph,owners:MigrationSchemaOwners,source:SourcePlan,scope:GraphScope,pointer:string):IterableIterator<FormHeaderCapture> {
    const selected:GraphScope[]=[];let work=0;
    const inspect=()=>{if(++work>50000)throw new SourceError('limit.migration.form-headers','Ignored Header ownership exceeds 50000 captured states');};
    for(const header of graph.scopes.values()){
        inspect();if(header.kind!=='header'||header.resource!==scope.resource||!header.pointer.startsWith(scope.pointer+'/content/'))continue;
        const suffix=header.pointer.slice(scope.pointer.length),marker=suffix.indexOf('/encoding/');
        if(marker<0||!/^\/encoding\/[^/]+\/headers\/[^/]+$/.test(suffix.slice(marker)))continue;
        if(!inactiveEncodingHeader(graph,header))continue;
        selected.push(header);
    }
    for(const header of selected){
        const at=pointer+header.pointer.slice(scope.pointer.length);
        if(!source.doc.dataNode(at)||!owners.materialLocations(header).some(value=>value.source===source&&value.location.pointer===at))continue;
        const native=graph.references.some(reference=>{inspect();return reference.kind==='header'&&reference.resolution==='resolved'&&reference.targetResource===header.resource&&reference.targetPointer===header.pointer;});
        const schemas=native?[]:[...graph.scopesFor('schema')].filter(schema=>{inspect();return schema.resource===header.resource&&schema.pointer.startsWith(header.pointer+'/');});
        yield {header,pointer:at,native,schemas:schemas.filter(schema=>!schemas.some(parent=>{inspect();return parent!==schema&&schema.pointer.startsWith(parent.pointer+'/');}))};
    }
}

/** Actual consumers keep a final standard Header/Schema occurrence; the
 * inactive Encoding itself is retained as opaque, unchanged source history. */
export function planRetainFormHeaderOwners(graph:ReferenceGraph,owners:MigrationSchemaOwners,source:SourcePlan,scope:GraphScope,pointer:string):readonly MigrationFieldPlan[] {
    const plans:MigrationFieldPlan[]=[];
    for(const {header,pointer:at,native,schemas}of formHeaderCaptures(graph,owners,source,scope,pointer)){
        if(native)plans.push({kind:'preserve',source:{resource:source.doc.id,pointer:at},scope:header,
            context:owners.contextOf(header)??graph,layout:'response-header',label:'form_ignored_header'});
        else for(const schema of schemas){
            const child=at+schema.pointer.slice(header.pointer.length);
            if(source.doc.dataNode(child))plans.push({kind:'preserve',source:{resource:source.doc.id,pointer:child},scope:schema,
                context:owners.contextOf(schema)??graph,layout:'array-item',label:'form_ignored_header_schema'});
        }
    }
    return Object.freeze(plans);
}

/** Remaining flat Swagger consumers still use the shared captured selection. */
export function retainFormHeaderOwners(graph:ReferenceGraph,owners:MigrationSchemaOwners,source:SourcePlan,scope:GraphScope,pointer:string):void {
    for(const {header,pointer:at,native,schemas}of formHeaderCaptures(graph,owners,source,scope,pointer)){
        if(native){
            const location=owners.move(header,source,at,'form_ignored_header',{context:owners.contextOf(header)??graph,layout:'response-header'});
            source.set(at,{$ref:location.resource+pointerFragment(location.pointer)});
        }else{
            for(const schema of schemas){
                const child=at+schema.pointer.slice(header.pointer.length);
                if(!source.doc.dataNode(child))continue;
                const retained=owners.move(schema,source,child,'form_ignored_header_schema',{context:owners.contextOf(schema)??graph,layout:'array-item'});
                source.set(child,{$ref:owners.reference(retained,'2.0')});
            }
            for(const suffix of ['', '/$ref']){
                const key=header.pointer+suffix,locations=header.resource===source.original.id?source.origins.get(key):source.foreignOrigins.get(header.resource+'#'+key);
                locations?.delete(at+suffix);
            }
        }
    }
}

/** Compare intended Swagger Schema programs. References name actual output
 * occurrences; only the last staged adapter supplies physical fixed targets.
 * Literal operands keep their captured exact numbers and value membership. */
function mediaSchemaProgram(input:MigrationOutputOccurrence,
    fixed:(at:MigrationOutputOccurrence)=>MigrationOutputOccurrence|undefined,
    identity:(at:MigrationOutputOccurrence)=>unknown,rawInstance=false,omitBodyExamples=false):string|undefined {
    type Value=MigrationOutputOccurrence;
    let work=0;
    const inspect=()=>{if(++work>50000)throw new SourceError('limit.migration.media-schema','Media schema comparison exceeds 50000 captured states');};
    const fields=(at:Value):ReadonlyMap<string,Value>|undefined=>{
        if(at.kind==='mapping')return at.fields;
        if(at.kind==='value'&&at.value&&typeof at.value==='object'&&!Array.isArray(at.value)&&!(at.value instanceof RawJsonValue))
            return new Map(Object.entries(at.value).map(([name,value])=>[name,migrationValueOccurrence(value)]));
        if(at.kind!=='captured'||at.document.dataNode(at.pointer)?.kind!=='object')return;
        const result=new Map<string,Value>();
        for(const name of new Set([...at.document.dataNode(at.pointer)!.children.keys(),...at.fields?.keys()??[]]))if(!at.omitted?.has(name)){
            const renamed=at.names?.get(name)??name;
            if(typeof renamed!=='string')throw new SourceError('migration.media-schema.literal','A Schema field cannot be a native address expression');
            const member=at.fields?.get(name),node=at.document.dataNode(at.pointer+'/'+escape(name));
            if(member||node)result.set(renamed,member??capturedMigrationOccurrence(at.document,node!.pointer,{context:at.context,scope:at.scope}));
        }
        return result;
    };
    const members=(at:Value):readonly Value[]|undefined=>at.kind==='array'?at.members:at.kind==='captured'?at.members??(at.document.dataNode(at.pointer)?.kind==='array'?
        [...at.document.dataNode(at.pointer)!.children.values()].map(node=>capturedMigrationOccurrence(at.document,node.pointer,{context:at.context,scope:at.scope})):undefined):
        at.kind==='value'&&Array.isArray(at.value)?at.value.map(migrationValueOccurrence):undefined;
    const scalar=(at:Value)=>at.kind==='captured'?at.document.dataNode(at.pointer)?.value:at.kind==='value'?at.value:undefined;
    const literal=(at:Value):string=>{
        inspect();
        const object=fields(at);if(object)return '{'+[...object].sort(([a],[b])=>a.localeCompare(b)).map(([name,value])=>JSON.stringify(name)+':'+literal(value)).join(',')+'}';
        const array=members(at);if(array)return '['+array.map(literal).join(',')+']';
        const value=scalar(at);
        if(value instanceof RawJsonValue){
            // This is a literal operand, never a generated Schema program.
            const doc=new SourceDocument(value.text,'busyapi:media-literal',false,'json');
            return literal(capturedMigrationOccurrence(doc,''));
        }
        if(typeof value==='number'){
            const number=decimal(at.kind==='captured'?at.document.dataJson(at.pointer):JSON.stringify(value));
            return String(number.coefficient)+'e'+String(number.exponent);
        }
        if(value===undefined)throw new SourceError('migration.media-schema.literal','A Schema operand is not concrete literal data');
        return JSON.stringify(value);
    };
    const normalize=(parts:readonly string[])=>'schema('+[...new Set(parts)].sort().join(',')+')';
    const cycle=(at:Value):string|undefined=>{
        const source=at.kind==='captured'?at:at.origin;
        if(!source)return;
        return JSON.stringify([source.document.id,source.pointer,source.context?.root,
            source.scope&&schemaResourceContextIdentity(source.scope),at.application?.identity,
            at.kind==='captured'?at.view:undefined]);
    };
    const visit=(at:Value,active:ReadonlySet<unknown>,raw=false,omitExamples=false):string[]|undefined=>{
        inspect();
        const id=identity(at),next=new Set(active).add(id);
        const follow=(target:Value):string[]|undefined=>{
            if(active.has(identity(target))){const key=cycle(target);return key===undefined?undefined:['recursive:'+key];}
            return visit(target,next,raw,omitExamples);
        };
        if(at.kind==='reference')return at.keyword==='$dynamicRef'?undefined:follow(at.target);
        const values=fields(at);if(!values)return at.kind==='address'?undefined:[literal(at)];
        const reference=values.get('$ref');
        if(reference){
            const target=reference.kind==='address'||reference.kind==='reference'?reference.target:fixed(at);
            return target?follow(target):undefined;
        }
        const type=values.get('type');
        if(raw&&type&&!(members(type)?.map(scalar)??[scalar(type)]).includes('string'))return ['raw:false'];
        const result:string[]=[];
        omitExamples ||= at.application?.omitBodyExamples===true;
        for(const [name,child]of values){
            if(omitExamples&&(name==='example'||name==='examples'))continue;
            if(raw&&(name==='type'||name==='format'&&scalar(child)==='binary'))continue;
            if(name==='allOf'){
                const children=members(child);if(!children)return;
                for(const member of children){const parts=visit(member,next,raw,omitExamples);if(!parts)return;result.push(...parts);}continue;
            }
            let part:string;
            if(['properties','definitions','$defs','patternProperties'].includes(name)){
                const children=fields(child);if(!children)return;
                const parts:string[]=[];
                for(const [key,member]of [...children].sort(([a],[b])=>a.localeCompare(b))){
                    const rules=visit(member,next);if(!rules)return;parts.push(JSON.stringify(key)+':'+normalize(rules));
                }
                part='{'+parts.join(',')+'}';
            }else if(['anyOf','oneOf'].includes(name)||name==='items'&&members(child)){
                const children=members(child);if(!children)return;
                const parts:string[]=[];
                for(const member of children){const rules=visit(member,next,name==='items'?false:raw,name==='items'?false:omitExamples);if(!rules)return;parts.push(normalize(rules));}
                part='['+parts.join(',')+']';
            }else if(['items','additionalProperties','not'].includes(name)&&fields(child)){
                const rules=visit(child,next,raw&&name==='not');if(!rules)return;part=normalize(rules);
            }else if(['required','enum'].includes(name)&&members(child))part='['+members(child)!.map(literal).sort().join(',')+']';
            else part=literal(child);
            result.push(JSON.stringify(name)+':'+part);
        }
        return result.includes('raw:false')?['raw:false']:result;
    };
    const result=visit(input,new Set(),rawInstance,omitBodyExamples);return result&&normalize(result);
}

export function mediaSchemaOccurrenceIdentity(at:MigrationOutputOccurrence,rawInstance=false,omitBodyExamples=false):string|undefined {
    return mediaSchemaProgram(at,()=>undefined,at=>at,rawInstance,omitBodyExamples);
}

/** Temporary staged admission only; both callers use the intended-membership
 * proof, and the final compiler never resolves a physical output URI. */
export function mediaSchemaIdentity(source:SourcePlan,pointer:string,sources:ReadonlyMap<string,SourcePlan>,owners:MigrationSchemaOwners,rawInstance=false,omitBodyExamples=false):string|undefined {
    const captures=new Map<string,MigrationOutputOccurrence>();
    const key=(at:SourceLocation)=>JSON.stringify([at.resource,at.pointer]);
    const capture=(at:SourceLocation)=>{const id=key(at),known=captures.get(id);if(known)return known;
        const source=sources.get(at.resource);if(!source)return;
        const value=capturedMigrationOccurrence(source.doc,at.pointer);captures.set(id,value);return value;};
    const fixed=(at:MigrationOutputOccurrence)=>{
        if(at.kind!=='captured')return;const source=sources.get(at.document.id),target=source&&owners.materialReference(source,at.pointer,'2.0');return target?capture(target):undefined;
    };
    return mediaSchemaProgram(capture({resource:source.doc.id,pointer})!,fixed,
        at=>at.kind==='captured'?key({resource:at.document.id,pointer:at.pointer}):at,rawInstance,omitBodyExamples);
}

/** Swagger has a single schema per body/response. Each candidate must match
 * every captured media's applicable raw or ordinary instance domain. */
function commonSchema(media:readonly string[],raw:readonly boolean[],identity:(index:number,raw:boolean)=>string|undefined):number|undefined {
    if(media.length>2048)throw new SourceError('limit.migration.media-schema','A common schema proof exceeds 2048 media alternatives');
    const identities=new Map<string,string|undefined>();let comparisons=0;
    const read=(index:number,raw:boolean)=>{const id=JSON.stringify([index,raw]);
        if(!identities.has(id))identities.set(id,identity(index,raw));return identities.get(id);};
    for(let candidate=0;candidate<media.length;candidate++)if(media.every((_,index)=>{
        if(++comparisons>50000)throw new SourceError('limit.migration.media-schema','A common schema proof exceeds 50000 media comparisons');
        const expected=read(index,raw[index]);return expected!==undefined&&expected===read(candidate,raw[index]);
    }))return candidate;
}
const mediaRawDomains=(graph:ReferenceGraph,scope:GraphScope,media:readonly Readonly<{mediaType:string;occurrence?:MigrationMediaOccurrence}>[])=>{
    if(media.length>2048)throw new SourceError('limit.migration.media-schema','A common schema proof exceeds 2048 media alternatives');
    const uses=new BinaryUses(graph);
    return media.map(at=>{
        const captured=at.occurrence,schema=captured?captured.schema:graph.scopeAs(scope.resource,scope.pointer+'/content/'+escape(at.mediaType)+'/schema','schema');
        return schema===undefined?mediaTypes(at.mediaType).every(type=>type.type!=='*'&&type.subtype!=='*'&&runtimeMediaKind(type.text)==='opaque'&&runtimeBinaryMedia(type.text)):
            uses.inspect(schema).some(use=>rawBinaryUse(use)&&use.kind==='body'&&use.source.resource===(captured?.use.resource??scope.resource)&&
                use.source.pointer===(captured?.use.pointer??scope.pointer+'/content/'+escape(at.mediaType)));
    });
};
export function commonMediaSchemaOccurrence(graph:ReferenceGraph,scope:GraphScope,media:readonly Readonly<{mediaType:string;schema?:MigrationOutputOccurrence;occurrence?:MigrationMediaOccurrence}>[]):number|undefined {
    return commonSchema(media.map(at=>at.mediaType),mediaRawDomains(graph,scope,media),
        (index,raw)=>mediaSchemaOccurrenceIdentity(media[index].schema??migrationValueOccurrence({}),raw));
}
export function commonMediaSchema(graph:ReferenceGraph,sources:ReadonlyMap<string,SourcePlan>,owners:MigrationSchemaOwners,
    source:SourcePlan,pointer:string,scope:GraphScope,media:readonly string[]):string|undefined {
    const raw=mediaRawDomains(graph,scope,media.map(mediaType=>({mediaType}))),at=(name:string)=>pointer+'/content/'+escape(name)+'/schema';
    for(const name of media)if(!source.doc.dataNode(at(name)))source.set(at(name),{});
    const selected=commonSchema(media,raw,(index,raw)=>mediaSchemaIdentity(source,at(media[index]),sources,owners,raw));
    return selected===undefined?undefined:media[selected];
}

export type MigrationFormObject=Readonly<{
    scope:GraphScope;
    required:ReadonlySet<string>;
    fields:ReadonlyMap<string,Readonly<{scope:GraphScope;inputs:readonly SourceLocation[]}>>;
}>;

/** Qualify a finite object conjunction without constructing another schema.
 * Every field keeps its captured conjunction inputs and typed owner. */
export type MigrationFormObjectOutput=Readonly<{
    scope:GraphScope;required:ReadonlySet<string>;
    fields:ReadonlyMap<string,Readonly<{scope:GraphScope;inputs:readonly MigrationOutputOccurrence[]}>>;
}>;

function formObject(graph:ReferenceGraph,original:GraphScope,input:MigrationOutputOccurrence,issue:MigrationIssue,
    scopeOf:(at:MigrationOutputOccurrence)=>GraphScope|undefined,fixed:(at:MigrationOutputOccurrence)=>MigrationOutputOccurrence|undefined,
    identity:(at:MigrationOutputOccurrence)=>unknown,omitBodyExamples:boolean):MigrationFormObjectOutput|undefined {
    type Value=MigrationOutputOccurrence;
    const properties=new Map<string,Value[]>(),required=new Set<string>(),active=new Set<unknown>();let work=0,valid=true;
    const location=(at:Value)=>at.kind==='captured'?{resource:at.document.id,pointer:at.pointer}:at.origin?{resource:at.origin.document.id,pointer:at.origin.pointer}:original;
    const fields=(at:Value):ReadonlyMap<string,Value>|undefined=>{
        if(at.kind==='mapping')return at.fields;
        if(at.kind!=='captured'||at.document.dataNode(at.pointer)?.kind!=='object')return;
        const result=new Map<string,Value>();
        for(const name of new Set([...at.document.dataNode(at.pointer)!.children.keys(),...at.fields?.keys()??[]]))if(!at.omitted?.has(name)){
            const renamed=at.names?.get(name)??name;
            if(typeof renamed!=='string')throw new SourceError('migration.form.object-field','A form Schema field cannot be a native address expression');
            const member=at.fields?.get(name),node=at.document.dataNode(at.pointer+'/'+escape(name));
            if(member||node)result.set(renamed,member??capturedMigrationOccurrence(at.document,node!.pointer,{context:at.context,scope:at.scope}));
        }
        return result;
    };
    const members=(at:Value):readonly Value[]|undefined=>at.kind==='array'?at.members:at.kind==='captured'?at.members??(at.document.dataNode(at.pointer)?.kind==='array'?
        [...at.document.dataNode(at.pointer)!.children.values()].map(node=>capturedMigrationOccurrence(at.document,node.pointer,{context:at.context,scope:at.scope})):undefined):undefined;
    const scalar=(at:Value)=>at.kind==='captured'?at.document.dataNode(at.pointer)?.value:at.kind==='value'?at.value:undefined;
    const fail=(at:Value,message:string,parent=at)=>{
        const owner=scopeOf(parent),source=location(at),tail=source.pointer.slice(source.pointer.lastIndexOf('/'));
        valid=false;issue(owner?{resource:owner.resource,pointer:owner.pointer+(at===parent?'':tail)}:source,
            'migration.form.object-constraint',message,'target-representation');
    };
    const collect=(at:Value)=>{
        if(++work>50000)throw new SourceError('limit.migration.form','Form object materialization exceeds 50000 states');
        const id=identity(at);if(active.has(id)){valid=false;issue(original,'migration.form.recursive-object','A recursive same-instance form structure has no finite captured flattening certificate','unavailable-proof');return;}
        active.add(id);
        if(at.kind==='reference')collect(at.target);
        else{
            const values=fields(at);if(!values){fail(at,'Swagger form fields require a concrete object structure');active.delete(id);return;}
            for(const [name,child]of values){
                if(name==='$ref'){
                    const target=child.kind==='address'||child.kind==='reference'?child.target:fixed(at);
                    if(!target){valid=false;issue(original,'migration.form.reference','The form schema has no captured fixed target','source-incomplete');}else collect(target);
                }else if(name==='allOf'){const children=members(child);if(children)for(const member of children)collect(member);else fail(child,'Swagger form fields require concrete conjunction members',at);}
                else if(omitBodyExamples&&(name==='example'||name==='examples'))continue;
                else if(name==='properties'){
                    const children=fields(child);if(!children){fail(child,'Swagger form fields require a concrete property map',at);continue;}
                    for(const [name,member]of children){const values=properties.get(name)??[];values.push(member);properties.set(name,values);}
                }else if(name==='required'){
                    const children=members(child);if(!children){fail(child,'Swagger form fields require concrete required names',at);continue;}
                    for(const member of children)required.add(scalar(member) as string);
                }else if(name==='type'&&scalar(child)==='object'||name==='additionalProperties'&&scalar(child)===true)continue;
                else fail(child,'Swagger formData parameters cannot retain the applicable object-wide '+name+' rule or annotation',at);
            }
        }
        active.delete(id);
    };
    collect(input);if(!valid)return;
    const result=new Map<string,Readonly<{scope:GraphScope;inputs:readonly Value[]}>>();
    for(const [name,values]of properties){
        const first=values[0];let scope=scopeOf(first);
        if(!scope){const target=first.kind==='reference'?first.target:fixed(first);if(target)scope=scopeOf(target);}
        if(!scope){issue(original,'migration.form.field-owner','The form field has no captured Schema Object owner','source-incomplete');return;}
        result.set(name,{scope,inputs:values});
    }
    return {scope:original,required,fields:result};
}

/** Fixed fields come from the actual intended Schema membership. Each field
 * retains its original typed scope; no physical working-owner lookup occurs. */
export function planFormObjectOccurrence(graph:ReferenceGraph,scope:GraphScope,input:MigrationOutputOccurrence,issue:MigrationIssue,omitBodyExamples=false):MigrationFormObjectOutput|undefined {
    const scopeOf=(at:MigrationOutputOccurrence):GraphScope|undefined=>{
        const sources=[...(at.kind==='captured'?[{context:at.context,scope:at.scope,document:at.document,pointer:at.pointer}]:[]),...(at.origin?[at.origin]:[]),...at.origins??[]];
        for(const source of sources){
            if(source.scope?.kind==='schema'&&source.scope.pointer===source.pointer&&source.context===graph)return source.scope;
            const actual=graph.scopeAs(source.document.id,source.pointer,'schema');if(actual)return actual;
        }
    };
    return formObject(graph,scope,input,issue,scopeOf,()=>undefined,at=>at,omitBodyExamples);
}

/** Temporary converted-source admission. The field/object proof is shared
 * with the final occurrence route and disappears with this last caller. */
export function planFormObject(graph:ReferenceGraph,sources:ReadonlyMap<string,SourcePlan>,owners:MigrationSchemaOwners,
    source:SourcePlan,pointer:string,scope:GraphScope,issue:MigrationIssue,schemaScope?:GraphScope,omitBodyExamples=false):MigrationFormObject|undefined {
    const original=owners.capturedSchema({resource:source.doc.id,pointer})??schemaScope;
    if(!original){issue(scope,'migration.form.schema-owner','The form object has no captured Schema Object binding','source-incomplete');return;}
    const cache=new Map<string,MigrationOutputOccurrence>(),key=(at:SourceLocation)=>JSON.stringify([at.resource,at.pointer]);
    const capture=(at:SourceLocation):MigrationOutputOccurrence=>{const id=key(at),known=cache.get(id);if(known)return known;
        const value=capturedMigrationOccurrence(sources.get(at.resource)!.doc,at.pointer);cache.set(id,value);return value;};
    const fixed=(at:MigrationOutputOccurrence)=>{
        if(at.kind!=='captured')return;const source=sources.get(at.document.id),target=source&&owners.materialReference(source,at.pointer,'2.0');return target?capture(target):undefined;
    };
    const scopeOf=(at:MigrationOutputOccurrence)=>at.kind==='captured'?(owners.capturedSchema({resource:at.document.id,pointer:at.pointer})??
        (at.document===source.doc&&at.pointer===pointer?original:graph.scopeAs(at.document.id,at.pointer,'schema'))):undefined;
    const result=formObject(graph,original,capture({resource:source.doc.id,pointer}),issue,scopeOf,fixed,at=>at.kind==='captured'?key({resource:at.document.id,pointer:at.pointer}):at,omitBodyExamples);
    if(!result)return;
    return {scope:result.scope,required:result.required,fields:new Map([...result.fields].map(([name,field])=>[name,{scope:field.scope,inputs:field.inputs.map(at=>{
        if(at.kind!=='captured')throw new SourceError('migration.form.capture','A material form field lost its captured input');return {resource:at.document.id,pointer:at.pointer};
    })}]))};
}
