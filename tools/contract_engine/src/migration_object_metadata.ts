import {escape,SourceError,SourceDocument,RawJsonValue} from './document';
import type {GraphScope,ReferenceGraph} from './reference_graph';
import {SourcePlan,sourceValueIdentity,type SourceLocation} from './source_plan';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import type {MigrationIssue} from './migration_schema';
import {MigrationSchemaProofs} from './migration_schema_proofs';
import {schemaExampleCandidates} from './schema_examples';
import {runtimeMediaKind,decodeRuntimeMedia} from './runtime_media';
import {exampleRepresentation} from './example_representation';
import {retainFormHeaderOwners,planRetainFormHeaderOwners} from './migration_media_schema';
import {migrationValueJson,type MigrationFieldPlan} from './migration_emission';
import {capturedMigrationOccurrence,migrationReferenceOccurrence,migrationValueOccurrence,type MigrationOutputOccurrence} from './migration_occurrences';
import type {MigrationMediaOccurrence} from './migration_media_objects';
import {migrationExampleBytes} from './migration_examples';

type Value=Readonly<{source:SourcePlan;pointer:string;raw?:string;external?:SourceLocation;bytes?:string;literal?:boolean;equivalents?:readonly Value[]}>;
const literalWireIdentity=(value:Value,media:string):string=>migrationExampleBytes(
    exampleRepresentation('value',value.source.doc.dataNode(value.pointer)!.value,media)==='serialized'
        ?value.source.doc.dataNode(value.pointer)!.value:value.raw??value.source.doc.dataJson(value.pointer),media).toString('base64');
const wireIdentity=(value:Value,media:string):string=>value.bytes??literalWireIdentity(value,media);

/** A finite or Boolean domain can make reserved expansion inapplicable. The
 * certificate follows the existing fixed-conjunction owner; examples never
 * establish a parameter's value language. */
export function inactiveReservedExpansion(graph:ReferenceGraph,owner:GraphScope):boolean {
    const schema=graph.scopeAs(owner.resource,owner.pointer+'/schema','schema');if(!schema)return false;
    const proofs=new MigrationSchemaProofs(graph),active=new Set<string>();
    const safe=(schema:GraphScope):boolean=>{
        const key=JSON.stringify([schema.resource,schema.pointer]);if(active.has(key)||active.size>=128)return false;
        active.add(key);
        try{
            const domains=proofs.domains(schema);if([...domains].every(type=>type==='boolean'))return true;
            for(const part of proofs.conjuncts(schema)){
                const doc=graph.docs.get(part.resource)!,values=doc.dataNode(part.pointer+'/enum');
                if(values?.kind==='array'&&[...values.children.values()].every(node=>typeof node.value==='boolean'||
                    typeof node.value==='string'&&!/[:/?#\[\]@!$&'()*+,;=%]/u.test(node.value)))return true;
                if(domains.size===1&&domains.has('array')){
                    const items=graph.scopeAs(part.resource,part.pointer+'/items','schema');
                    if(items&&safe(items))return true;
                }
            }
            return false;
        }finally{active.delete(key);}
    };
    return safe(schema);
}
export type MigrationInlineExamples=Readonly<{
    read:(location:SourceLocation,namespace:string)=>Readonly<{base64:string}>|undefined;
    materialized:(location:SourceLocation,namespace:string,media:string)=>void;
    represented:(location:SourceLocation,namespace:string)=>boolean;
    literal:(location:SourceLocation)=>string|undefined;
}>;

export type MigrationFlatParameterMetadata=Readonly<{
    history:readonly Readonly<{source:SourceLocation;label:string}>[];omitSchemaExamples:boolean;
}>;

/** Original metadata policy shared by direct flat output and the temporary
 * material adapter. It has no publication, CST mutation or owner allocation. */
export function planFlatParameterMetadata(graph:ReferenceGraph,scope:GraphScope,declaration:Record<string,unknown>,
    issue:MigrationIssue,schemaOwner=scope):MigrationFlatParameterMetadata {
    const captured=graph.docs.get(schemaOwner.resource)!,history:{source:SourceLocation;label:string}[]=[];
    const field=(name:string)=>({...schemaOwner,pointer:schemaOwner.pointer+'/'+name});
    const retain=(name:string,label:string)=>{const source=field(name);if(captured.dataNode(source.pointer))history.push({source,label});};
    let omitSchemaExamples=false;
    for(const name of ['deprecated','allowReserved','required','allowEmptyValue']){
        if(!Object.hasOwn(declaration,name)||name==='required'&&scope.kind!=='header'||
            name==='allowEmptyValue'&&scope.kind==='parameter'&&declaration.in==='query')continue;
        const active=name==='allowReserved'?scope.kind==='parameter'&&declaration.in==='query'&&declaration.content===undefined:
            name==='allowEmptyValue'?false:true;
        if(declaration[name]===true&&active&&!(name==='allowReserved'&&inactiveReservedExpansion(graph,schemaOwner))){
            const schema=name==='allowReserved'&&graph.scopeAs(schemaOwner.resource,schemaOwner.pointer+'/schema','schema');
            const unknown=schema&&new MigrationSchemaProofs(graph).constantInDomains(schema,new Set(['string']))!==true;
            issue(field(name),'migration.parameter.'+name,
                name==='deprecated'?'Swagger Parameter and Header Objects have no standard deprecation annotation':
                name==='required'?'Swagger response Headers cannot declare required header presence':
                unknown?'No certificate establishes that reserved expansion is inactive for this constrained query language':
                'Swagger has no reserved-expansion instruction for query values',unknown?'unavailable-proof':'target-representation');
        }else retain(name,'inactive_parameter_'+name);
    }
    for(const name of ['example','examples'])if(Object.hasOwn(declaration,name)){
        const empty=name==='examples'&&Object.keys((declaration.examples as Record<string,unknown>|undefined)??{}).length===0;
        const schema=graph.scopeAs(schemaOwner.resource,schemaOwner.pointer+'/schema','schema');
        const fallback=schema&&schemaExampleCandidates(graph,schema);
        if(empty&&(!fallback||fallback.complete)){
            omitSchemaExamples ||= !!fallback?.values.length;
            retain(name,'empty_parameter_examples');
        }else issue(field(name),'migration.parameter.examples',
            empty?'Removing this empty examples override would reactivate Schema Object examples':
            'Swagger flat Parameter and Header Objects have no standard example field; a schema annotation cannot replace a parameter serialization example','target-representation');
    }
    return Object.freeze({history:Object.freeze(history),omitSchemaExamples});
}

export function planIgnoredFlatHeader(graph:ReferenceGraph,scope:GraphScope):Readonly<{
    history:Readonly<{source:SourceLocation;label:string}>;preserved:readonly GraphScope[];
}> {
    const schemas=graph.containedScopes(scope).filter(child=>child.kind==='schema');
    return Object.freeze({history:Object.freeze({source:scope,label:'ignored_header'}),
        preserved:Object.freeze(schemas.filter(child=>!schemas.some(parent=>parent!==child&&child.pointer.startsWith(parent.pointer+'/'))))});
}

export function planFlatParameterContent(graph:ReferenceGraph,scope:GraphScope,issue:MigrationIssue,schemaOwner=scope):Readonly<{
    schema:GraphScope;types:readonly string[];history:SourceLocation;preserved:readonly GraphScope[];
}>|undefined {
    const captured=graph.docs.get(schemaOwner.resource)!,content=captured.dataNode(schemaOwner.pointer+'/content');if(!content)return;
    const names=[...content.children.keys()],name=names[0];
    const text=/^text\/plain(?:\s*;\s*charset\s*=\s*"?utf-8"?)?$/i.test(name);
    const json=/^application\/(?:json|[^;\s]+\+json)(?:\s*;\s*charset\s*=\s*"?utf-8"?)?$/i.test(name);
    if(names.length!==1||!text&&!json){
        issue(scope,'migration.parameter.content-media','Swagger flat parameters cannot bind this media decoder; no equivalent scalar serialization certificate is available','unavailable-proof');return;
    }
    const media=schemaOwner.pointer+'/content/'+escape(name),schema=graph.scopeAs(schemaOwner.resource,media+'/schema','schema');
    if(!schema){issue(scope,'migration.parameter.content-schema','A schema-less content parameter has no established flat scalar domain','unavailable-proof');return;}
    for(const field of captured.dataNode(media)?.children.keys()??[])if(field!=='schema'){
        const at={resource:schemaOwner.resource,pointer:media+'/'+escape(field)};
        // The one retained content envelope already owns inactive encoding
        // and extension bytes; only their independent native uses are copied.
        if(field!=='encoding'&&!field.startsWith('x-'))issue(at,'migration.parameter.content-examples','Swagger flat parameters cannot retain media-specific examples','target-representation');
    }
    const history={resource:schemaOwner.resource,pointer:schemaOwner.pointer+'/content'};
    const preserved=graph.containedScopes(schemaOwner).filter(child=>
        (child.kind==='header'||child.kind==='schema')&&child.pointer.startsWith(history.pointer+'/'));
    return Object.freeze({schema,types:Object.freeze(text?['string']:['number','integer','boolean']),history,preserved:Object.freeze(preserved)});
}

export type SchemaExampleOverride=Readonly<{identity:string;omitBodyExamples:true}>;
type CapturedMediaOutput=Extract<MigrationOutputOccurrence,{kind:'captured'|'mapping'}>;
export type MigrationMediaExampleOwner=Readonly<{scope:GraphScope;
    media:readonly Readonly<{occurrence:MigrationMediaOccurrence;planned:CapturedMediaOutput}>[];
    preserved?:readonly GraphScope[];
}>;
type MediaLiteral=Readonly<{occurrence:MigrationOutputOccurrence;raw:string;text?:string;document?:SourceDocument;pointer?:string;
    origin?:SourceLocation;external?:SourceLocation;bytes?:string;literal?:boolean;equivalents?:readonly MediaLiteral[]}>;
type MediaInput=Readonly<{scope:GraphScope;mediaType:string;planned:CapturedMediaOutput;schema?:GraphScope;occurrence?:MigrationMediaOccurrence}>;
type MediaSelection={input:MediaInput;value?:MediaLiteral;authored:boolean;valid:boolean;wrap?:boolean;override?:boolean;rendered?:MediaLiteral};
type MediaExamplePlan=Readonly<{scope:GraphScope;media:readonly MediaSelection[];history:readonly Readonly<{source:SourceLocation;label:string}>[];valid:boolean}>;
type MediaProofCallbacks=Readonly<{
    example:(context:ReferenceGraph,scope:GraphScope)=>MigrationOutputOccurrence|undefined;
    capture:(source:SourceLocation,scope:GraphScope)=>MigrationOutputOccurrence|undefined;
    external?:Pick<MigrationInlineExamples,'read'|'literal'>;
}>;

/** Immediate planned members retain their original CST. This observes the
 * existing native occurrence, not a rendered/reparsed working document. */
function mediaOutputMembers(output:CapturedMediaOutput):ReadonlyMap<string,MigrationOutputOccurrence> {
    if(output.kind==='mapping')return output.fields;
    const fields=new Map<string,MigrationOutputOccurrence>();
    const literalName=(name:string)=>{
        const selected=output.names?.get(name)??name;
        if(typeof selected!=='string')throw new SourceError('migration.example.representation','A native address key is not a concrete literal Example field');
        return selected;
    };
    for(const name of output.document.dataNode(output.pointer)?.children.keys()??[]){
        if(output.omitted?.has(name))continue;
        fields.set(literalName(name),output.fields?.get(name)??capturedMigrationOccurrence(output.document,
            output.pointer+'/'+escape(name),{context:output.context,scope:output.scope,opaque:true}));
    }
    for(const [name,value]of output.fields??[])if(!output.omitted?.has(name))fields.set(literalName(name),value);
    return fields;
}

/** Shared original literal/codec proof. The direct batch owns one cumulative
 * budget; the temporary adapter supplies its existing cumulative counter. */
function planMediaExamples(context:ReferenceGraph,owners:readonly Readonly<{scope:GraphScope;media:readonly MediaInput[]}>[],
    issue:MigrationIssue,callbacks:MediaProofCallbacks,charge:(bytes?:number)=>void):readonly MediaExamplePlan[] {
    const plans:MediaExamplePlan[]=[];
    const literal=(occurrence:MigrationOutputOccurrence,origin?:SourceLocation):MediaLiteral=>{
        const captured=occurrence.kind==='captured'?occurrence:undefined;
        let raw=captured?captured.document.dataJson(captured.pointer):migrationValueJson((occurrence as Extract<MigrationOutputOccurrence,{kind:'value'}>).value);
        const authored=origin&&callbacks.external?.literal(origin);
        if(authored!==undefined){
            charge(authored.length);
            if(authored===raw)raw=authored;
            else if(captured){
                const value=new SourceDocument(authored,'file:///migration-authored-value.json',true,'json');
                if(!value.issues.length&&sourceValueIdentity(value,'')===sourceValueIdentity(captured.document,captured.pointer))raw=authored;
            }
        }
        const text=captured?captured.document.dataNode(captured.pointer)?.value:raw.trimStart().startsWith('"')?JSON.parse(raw):undefined;
        return Object.freeze({occurrence,raw,...(origin?{origin}:{}),...(typeof text==='string'?{text}:{}),...(captured?{document:captured.document,pointer:captured.pointer}:{})});
    };
    const wire=(value:MediaLiteral,media:string,asLiteral=false):string=>{
        const raw=exampleRepresentation('value',value.text,media)==='serialized'?value.text!:value.raw;
        const result=!asLiteral&&value.bytes!==undefined?value.bytes:migrationExampleBytes(raw,media).toString('base64');charge(result.length);return result;
    };
    const externalValue=(scope:GraphScope,media:string):MediaLiteral|undefined=>{
        const location={resource:scope.resource,pointer:scope.pointer+'/externalValue'},captured=callbacks.external?.read(location,context.root);
        if(!captured){issue(location,'migration.example.capture','No approved captured byte binding is established for this example occurrence','unavailable-proof');return;}
        charge(captured.base64.length);const bytes=Buffer.from(captured.base64,'base64');let text:string;
        try{text=runtimeMediaKind(media)==='text'?decodeRuntimeMedia(captured.base64,'file:///migration-text-example',media,true).document.root.value:
            new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{
            issue(location,'migration.example.wire-representation','These example bytes have no established lossless Swagger literal representation','unavailable-proof');return;
        }
        let document:SourceDocument;
        try{document=new SourceDocument(runtimeMediaKind(media)==='json'?text:JSON.stringify(text),'file:///migration-inline-example.json');
            if(document.issues.length)throw new Error('invalid JSON');
        }catch{issue(location,'migration.example.wire-representation','The captured bytes have no valid exact Swagger example literal','unavailable-proof');return;}
        return Object.freeze({...literal(migrationValueOccurrence(new RawJsonValue(document.dataJson('')))),document,pointer:'',external:location,bytes:captured.base64,literal:true});
    };
    const terminal=(at:SourceLocation):GraphScope|undefined=>{
        const seen=new Set<string>();
        for(let depth=0;depth<128;depth++){
            const id=JSON.stringify([at.resource,at.pointer]);if(seen.has(id))break;seen.add(id);
            const scope=context.scopeAs(at.resource,at.pointer,'example');if(!scope)break;
            const edge=context.referenceAs(at.resource,at.pointer,'$ref','example');if(!edge)return scope;
            if(edge.resolution!=='resolved')break;at={resource:edge.targetResource!,pointer:edge.targetPointer!};
        }
        issue(at,'migration.example.reference','The Example reference chain has no bounded captured concrete owner','source-incomplete');
    };
    const unique=(input:MediaInput):Pick<MediaSelection,'value'|'authored'|'valid'>=>{
        const fields=mediaOutputMembers(input.planned),direct=fields.get('example');
        if(direct)return {value:literal(direct,{resource:input.scope.resource,pointer:input.scope.pointer+'/example'}),authored:true,valid:true};
        const named=fields.get('examples');if(!named)return {authored:false,valid:true};
        const names=mediaOutputMembers(named as CapturedMediaOutput),values:MediaLiteral[]=[];let valid=true;
        if(names.size>2048)throw new SourceError('limit.migration.examples','Named example comparison exceeds 2048 captured members');
        for(const name of names.keys()){
            const target=terminal({...input.scope,pointer:input.scope.pointer+'/examples/'+escape(name)});if(!target){valid=false;continue;}
            const planned=callbacks.example(context,target);if(!planned){valid=false;continue;}
            const fields=mediaOutputMembers(planned as CapturedMediaOutput);
            const field=fields.has('value')?'value':target.family==='3.2'&&fields.has('dataValue')?'dataValue':
                target.family==='3.2'&&fields.has('serializedValue')?'serializedValue':fields.has('externalValue')?'externalValue':undefined;
            if(!field){issue(target,'migration.example.value','This named Example has no established payload; removing it could activate a fallback example','unavailable-proof');valid=false;continue;}
            if(field==='serializedValue'||field==='dataValue'&&runtimeMediaKind(input.mediaType)!=='json'){
                issue(target,'migration.example.representation','This explicit example representation needs a separately proved older-version mapping','unavailable-proof');valid=false;continue;
            }
            const selected=field==='externalValue'?externalValue(target,input.mediaType):literal(fields.get(field)!,{resource:target.resource,pointer:target.pointer+'/'+field});
            if(selected)values.push(selected);else valid=false;
        }
        if(values.some(value=>wire(value,input.mediaType)!==wire(values[0],input.mediaType))){
            issue({...input.scope,pointer:input.scope.pointer+'/examples'},'migration.response.named-examples',
                'Swagger permits one example per media type; these distinct authored values cannot be collapsed losslessly','target-representation');valid=false;
        }
        return {value:valid&&values.length?{...values[0],equivalents:values.slice(1)}:undefined,authored:true,valid};
    };
    const schemaValues=(schema:GraphScope):Readonly<{complete:boolean;values:readonly MediaLiteral[]}>=>{
        const selected=schemaExampleCandidates(context,schema),values:MediaLiteral[]=[];
        for(const value of selected.values){const captured=callbacks.capture(value,schema);if(!captured)return {complete:false,values:[]};values.push(literal(captured,value));}
        return {complete:selected.complete,values};
    };
    const plainTextSchema=(schema:GraphScope|undefined):boolean=>{
        if(!schema)return false;const proofs=new MigrationSchemaProofs(context),domains=proofs.domains(schema);
        return domains.size===1&&domains.has('string')&&proofs.conjuncts(schema).every(part=>{
            const rule=context.docs.get(part.resource)!.dataNode(part.pointer)!.value;
            return rule.contentEncoding===undefined&&!['byte','binary'].includes(rule.format);
        });
    };
    for(const owner of owners){
        const selections:MediaSelection[]=owner.media.map(input=>({input,...unique(input)})),history:{source:SourceLocation;label:string}[]=[];
        const retain=(input:MediaInput,name:string,label:string)=>{
            const source={resource:input.scope.resource,pointer:input.scope.pointer+'/'+escape(name)};
            if(context.docs.get(source.resource)!.dataNode(source.pointer))history.push({source,label});
        };
        const result=(valid=true)=>plans.push(Object.freeze({scope:owner.scope,media:Object.freeze(selections),history:Object.freeze(history),valid}));
        for(const selection of selections)for(const name of mediaOutputMembers(selection.input.planned).keys())if(!['schema','example','examples'].includes(name)){
            if(name==='encoding'||name.startsWith('x-'))retain(selection.input,name,'inactive_media_metadata');
            else issue({...selection.input.scope,pointer:selection.input.scope.pointer+'/'+escape(name)},'migration.media.field','This media field needs its assigned version-specific conversion','implementation');
        }
        if(selections.some(value=>!value.valid)){result(false);continue;}
        const request=owner.scope.kind==='request-body';
        if(request){
            const fallback=selections.map(value=>value.input.schema&&schemaValues(value.input.schema));
            if(fallback.some(value=>value&&!value.complete)){issue(owner.scope,'migration.body.example-proof','The captured schema example selection did not complete','unavailable-proof');result(false);continue;}
            if(selections.every(value=>!value.authored)&&selections.some(value=>!['json','text'].includes(runtimeMediaKind(value.input.mediaType))||
                runtimeMediaKind(value.input.mediaType)==='text'&&!plainTextSchema(value.input.schema))){result();continue;}
            for(const [index,selection]of selections.entries())if(!selection.authored&&fallback[index]?.values.length&&
                fallback[index]!.values.every(value=>wire(value,selection.input.mediaType)===wire(fallback[index]!.values[0],selection.input.mediaType)))
                selection.value={...fallback[index]!.values[0],equivalents:fallback[index]!.values.slice(1)};
            const authored=selections.filter(value=>value.authored||value.value),values=authored.filter(value=>value.value);
            if(!authored.length){result();continue;}
            if(!values.length&&fallback.every(value=>!value||value.complete&&!value.values.length)){
                for(const value of authored)retain(value.input,'examples','empty_body_examples');result();continue;
            }
            if(!values.length&&selections.every((value,index)=>value.authored||!fallback[index]?.values.length)&&fallback.every(value=>!value||value.complete)){
                for(const selection of selections){selection.wrap=true;selection.override=true;retain(selection.input,'examples','empty_body_examples');}result();continue;
            }
            const equivalent=(value:MediaSelection)=>runtimeMediaKind(value.input.mediaType)==='json'||runtimeMediaKind(value.input.mediaType)==='text'&&
                value.value!.text!==undefined&&plainTextSchema(value.input.schema);
            const exemplar=values.find(candidate=>values.every(value=>{
                try{return wire(candidate.value!,value.input.mediaType,true)===wire(value.value!,value.input.mediaType);}
                catch(error){if(!(error instanceof SourceError)||error.code.startsWith('limit.'))throw error;return false;}
            }));
            if(values.length!==selections.length||values.some(value=>!equivalent(value))||!exemplar||fallback.some(value=>value&&!value.complete)){
                const missing=fallback.some(value=>value&&!value.complete)||values.some(value=>!equivalent(value));
                issue(owner.scope,'migration.body.media-metadata','Swagger has one schema example for every consumed media type; these media-selected or serialized examples have no proved equivalent schema annotation',missing?'unavailable-proof':'target-representation');result(false);continue;
            }
            for(const [index,selection]of selections.entries()){
                selection.wrap=true;selection.override=!!fallback[index]?.values.length;
                selection.rendered={...exemplar.value!,external:undefined,bytes:undefined,equivalents:undefined,literal:!!exemplar.value!.external};
            }
        }else{
            let valid=true;
            for(const selection of selections){
                const fallback=selection.input.schema&&schemaValues(selection.input.schema);
                if(fallback&&!fallback.complete){issue(owner.scope,'migration.response.example-proof','The captured schema example selection did not complete','unavailable-proof');valid=false;break;}
                let value=selection.value;
                if(!selection.authored&&fallback?.complete&&fallback.values.length&&
                    (runtimeMediaKind(selection.input.mediaType)==='json'||runtimeMediaKind(selection.input.mediaType)==='text'&&plainTextSchema(selection.input.schema)&&fallback.values.every(value=>value.text!==undefined))&&
                    fallback.values.every(value=>wire(value,selection.input.mediaType)===wire(fallback.values[0],selection.input.mediaType)))value={...fallback.values[0],equivalents:fallback.values.slice(1)};
                if((selection.authored||value)&&fallback?.values.length){selection.wrap=true;selection.override=true;}
                selection.value=value;selection.rendered=value;
            }
            if(!valid){result(false);continue;}
        }
        for(const selection of selections)for(const name of ['example','examples'])retain(selection.input,name,'media_'+name);
        result();
    }
    return Object.freeze(plans);
}

export type MigrationMediaExamplesOutput=Readonly<{
    scope:GraphScope;media:readonly Readonly<{occurrence:MigrationMediaOccurrence;mediaType:string;schema?:MigrationOutputOccurrence;
        example?:MigrationOutputOccurrence;override?:SchemaExampleOverride;fields:ReadonlyMap<string,MigrationOutputOccurrence>;omitted:ReadonlySet<string>}>[];
    history:readonly Readonly<{source:SourceLocation;label:string}>[];preserved:readonly GraphScope[];
    inlined:readonly Readonly<{source:SourceLocation;namespace:string;occurrence:MigrationOutputOccurrence;media:string}>[];
    literalProofs:readonly Readonly<{occurrence:MigrationOutputOccurrence;media:string;base64:string}>[];
}>;

export function compileMigrationMediaExamples(context:ReferenceGraph,owners:readonly MigrationMediaExampleOwner[],issue:MigrationIssue,
    callbacks:Omit<MediaProofCallbacks,'capture'|'example'>&Readonly<{example:(context:ReferenceGraph,scope:GraphScope)=>MigrationOutputOccurrence;schema:(context:ReferenceGraph,scope:GraphScope,projection?:SchemaExampleOverride,use?:MigrationMediaOccurrence)=>MigrationOutputOccurrence}>):readonly MigrationMediaExamplesOutput[] {
    let work=0,bytes=0;
    const charge=(size=0)=>{if(++work>50000||(bytes+=size)>128*1024*1024)throw new SourceError('limit.migration.examples','Example equivalence exceeds 50000 states or 128 MiB of literal proof work');};
    const input=owners.map(owner=>({scope:owner.scope,media:owner.media.map(({occurrence,planned})=>({scope:occurrence.definition,mediaType:occurrence.mediaType,planned,schema:occurrence.schema,occurrence}))}));
    const plans=planMediaExamples(context,input,issue,{...callbacks,capture:(source,scope)=>capturedMigrationOccurrence(context.docs.get(source.resource)!,source.pointer,{context,scope,opaque:true})},charge),outputs:MigrationMediaExamplesOutput[]=[];
    for(const [index,plan]of plans.entries()){
        const media:MigrationMediaExamplesOutput['media'][number][]=[],inlined:MigrationMediaExamplesOutput['inlined'][number][]=[],literalProofs:MigrationMediaExamplesOutput['literalProofs'][number][]=[];
        let common:MigrationOutputOccurrence|undefined;
        for(const selection of plan.media){
            const original=selection.input.schema,override=selection.override&&original?Object.freeze({identity:JSON.stringify(['body-example-override',context.root,original.resource,original.pointer]),omitBodyExamples:true as const}):undefined;
            let schema=original?callbacks.schema(context,original,override,selection.input.occurrence):undefined,example:MigrationOutputOccurrence|undefined;
            if(plan.valid&&selection.rendered){
                const value=selection.rendered;
                example=plan.scope.kind==='request-body'&&common?common:Object.freeze({...value.occurrence});
                if(plan.scope.kind==='request-body')common=example;
                const selected=selection.value!,raw=exampleRepresentation('value',value.text,selection.input.mediaType)==='serialized'?value.text!:value.raw;
                const expected=selected.bytes??migrationExampleBytes(exampleRepresentation('value',selected.text,selection.input.mediaType)==='serialized'?selected.text!:selected.raw,selection.input.mediaType).toString('base64');
                charge(expected.length);
                if(migrationExampleBytes(raw,selection.input.mediaType).toString('base64')!==expected)issue(selected.external??selected.origin??plan.scope,
                    'migration.example.wire-bytes','This Swagger literal would change the authored example entity bytes','target-representation');
                literalProofs.push(Object.freeze({occurrence:example,media:selection.input.mediaType,base64:expected}));
                for(const selected of [selection.value!,...selection.value?.equivalents??[]])if(selected.external)
                    inlined.push(Object.freeze({source:selected.external,namespace:context.root,occurrence:example,media:selection.input.mediaType}));

            }
            if(selection.wrap){
                const fields=new Map<string,MigrationOutputOccurrence>();
                if(schema)fields.set('allOf',Object.freeze({kind:'array',members:Object.freeze([migrationReferenceOccurrence(schema)])}));
                if(example&&plan.scope.kind==='request-body')fields.set('example',example);
                schema=Object.freeze({kind:'mapping',fields});
            }
            media.push(Object.freeze({occurrence:selection.input.occurrence!,mediaType:selection.input.mediaType,schema,example,override,
                fields:new Map(),omitted:new Set(plan.history.filter(item=>item.source.resource===selection.input.scope.resource&&item.source.pointer.startsWith(selection.input.scope.pointer+'/')).map(item=>item.source.pointer.slice(selection.input.scope.pointer.length+1)))}));
        }
        const envelope={resource:plan.scope.resource,pointer:plan.scope.pointer+'/content'};
        const history=context.docs.get(envelope.resource)!.dataNode(envelope.pointer)?Object.freeze([{source:envelope,label:'media_envelope'},
            ...plan.history.filter(item=>item.source.resource!==envelope.resource||!item.source.pointer.startsWith(envelope.pointer+'/'))]):plan.history;
        outputs.push(Object.freeze({scope:plan.scope,media:Object.freeze(media),history,preserved:owners[index].preserved??Object.freeze([]),
            inlined:Object.freeze(inlined),literalProofs:Object.freeze(literalProofs)}));
    }
    return Object.freeze(outputs);
}

/** R2 metadata uses captured graph roles and the common CST allocator. It does
 * not acquire examples, evaluate schemas, or interpret payload-looking refs.
 * A unique example means one exact value/byte representation, not the first
 * convenient member of a named map. */
export class SwaggerObjectMetadata {
    private readonly captured:ReadonlyMap<string,SourcePlan>;
    private proofWork=0;
    private proofBytes=0;
    constructor(private readonly graph:ReferenceGraph,private readonly sources:ReadonlyMap<string,SourcePlan>,
        private readonly owners:MigrationSchemaOwners,private readonly issue:MigrationIssue,
        private readonly external?:MigrationInlineExamples,captured?:ReadonlyMap<string,SourcePlan>){
        this.captured=captured??new Map([...sources].map(([id,source])=>[id,source.fork()]));
    }

    private charge(bytes=0):void {
        if(++this.proofWork>50000||(this.proofBytes+=bytes)>128*1024*1024)
            throw new SourceError('limit.migration.examples','Example equivalence exceeds 50000 states or 128 MiB of literal proof work');
    }

    private wire(value:Value,media:string,literal=false):string {
        const result=literal?literalWireIdentity(value,media):wireIdentity(value,media);this.charge(result.length);return result;
    }

    private history(scope:SourceLocation,source:SourcePlan,pointer:string,label:string):void {
        if(source.doc.dataNode(pointer))this.owners.retainNativeHistory(scope,source,pointer,label,this.graph);
    }

    private install(value:Value,source:SourcePlan,pointer:string,media:string):boolean {
        this.owners.admit(source,4);
        // Synthetic literal inputs have no authored CST provenance. Ordinary
        // values retain their original payload and exact numeric lexemes.
        if(!source.doc.dataNode(pointer)){
            if(value.external||value.literal)source.exact(pointer,value.raw??value.source.doc.dataJson(value.pointer));
            else {
                source.copy(value.source,value.pointer,pointer,true);
                // JSON entity whitespace belongs to an authored JSON example.
                // Preserve it after CST placement rather than re-indenting it.
                if(runtimeMediaKind(media)==='json')source.exact(pointer,value.raw??value.source.doc.dataJson(value.pointer));
            }
        }
        const node=source.doc.dataNode(pointer)!,raw=exampleRepresentation('value',node.value,media)==='serialized'?node.value:source.doc.dataJson(pointer);
        if(typeof raw!=='string'||migrationExampleBytes(raw,media).toString('base64')!==this.wire(value,media)){
            this.issue(value.external??{resource:value.source.doc.id,pointer:value.pointer},'migration.example.wire-bytes','This Swagger literal would change the authored example entity bytes','target-representation');return false;
        }
        if(value.bytes!==undefined){
            this.external!.materialized(value.external!,this.graph.root,media);
            // Preserve the captured locator's provenance on its new exact
            // payload, for the existing final/cold example ownership proof.
            const input=this.sources.get(value.external!.resource)!,at=input.current(value.external!.pointer);
            if(at!==undefined){
                source.associate(input,at,pointer);
                const parent=value.external!.pointer.slice(0,value.external!.pointer.lastIndexOf('/'));
                const owner=this.graph.scopeAs(value.external!.resource,parent,'example');
                if(owner)this.owners.rememberFieldUse(this.graph.root,owner,value.external!,{resource:source.doc.id,pointer});
            }
        }
        return value.equivalents?.every(value=>this.install(value,source,pointer,media))??true;
    }

    /** A media example overrides schema candidates. Keep their neutral owners
     * intact, and specialize only the body's same-instance assertion graph.
     * Value schemas (properties/items) retain their own examples and identities.
     * Memoized allocator variants preserve recursive fixed-reference graphs. */
    private withoutBodyExamples(root:SourceLocation):SourceLocation {
        const variants=new Map<string,SourceLocation>();let work=0;
        const inspect=()=>{if(++work>50000)throw new SourceError('limit.migration.media-schema','Body example specialization exceeds 50000 captured states');};
        const clone=(at:SourceLocation):SourceLocation=>{
            inspect();const key=JSON.stringify([at.resource,at.pointer]),previous=variants.get(key);if(previous)return previous;
            if(variants.size>=2048)throw new SourceError('limit.migration.media-schema','Body examples exceed 2048 schema variants');
            const scope=this.owners.capturedSchema(at)??this.graph.scopeAs(at.resource,at.pointer,'schema');
            if(!scope)throw new SourceError('migration.body.example-owner','A body example override has no captured assertion owner');
            const context=this.owners.contextOf(scope)??this.graph,input=this.sources.get(at.resource)!;
            const variant=this.owners.assertionVariant(context,scope,input,at.pointer,'body_example_assertions','2.0',['/example','/examples']);
            variants.set(key,variant);
            const source=this.sources.get(variant.resource)!;
            const visit=(pointer:string,depth=0)=>{
                inspect();if(depth>=128)throw new SourceError('limit.migration.media-schema','Body example specialization exceeds 128 applicator levels');
                for(const name of ['example','examples'])if(source.doc.dataNode(pointer+'/'+name)){
                    this.owners.admit(source,2);source.remove(pointer+'/'+name,true,true,true);
                }
                if(source.doc.dataNode(pointer+'/$ref')){
                    const target=this.owners.materialReference(source,pointer,'2.0');
                    if(!target)throw new SourceError('migration.body.example-reference','A body example override has no captured fixed assertion target');
                    const selected=clone(target);this.owners.referenceUse(source,pointer,selected);
                    source.set(pointer+'/$ref',this.owners.reference(selected,'2.0'));return;
                }
                for(const name of ['allOf','anyOf','oneOf'])for(const child of source.doc.dataNode(pointer+'/'+name)?.children.keys()??[])
                    visit(pointer+'/'+name+'/'+child,depth+1);
            };
            visit(variant.pointer);return variant;
        };
        return clone(root);
    }

    private exampleSchema(scope:GraphScope,source:SourcePlan,pointer:string,omit:boolean,schema?:GraphScope):boolean {
        if(!source.doc.dataNode(pointer)){source.set(pointer,{});return true;}
        const owner=this.owners.capturedSchema({resource:source.doc.id,pointer})??schema;
        if(!owner){
            if(source.doc.dataNode(pointer)?.kind==='object'&&!source.doc.dataNode(pointer)!.children.size)return true;
            this.issue(scope,'migration.example.schema-owner','The example mapping has no captured independent schema owner','unavailable-proof');return false;
        }
        try{
            const retained=this.owners.move(owner,source,pointer,'example_schema',{context:this.owners.contextOf(owner)??this.graph,layout:'array-item'});
            const assertions=omit?this.withoutBodyExamples(retained):retained;
            source.set(pointer,{allOf:[{$ref:this.owners.reference(assertions,'2.0')}]});return true;
        }catch(error){
            if(!(error instanceof SourceError))throw error;
            if(!error.code.startsWith('limit.')&&!error.code.startsWith('migration.owners.variant-')&&!error.code.startsWith('migration.body.example-'))throw error;
            this.issue(scope,error.code,error.message,'unavailable-proof');return false;
        }
    }

    private legacyValue(value:MediaLiteral):Value {
        const document=value.document??new SourceDocument(value.raw,'file:///migration-planned-literal.json',true,'json');
        const source=this.captured.get(document.id)??new SourcePlan(document);
        return {source,pointer:value.pointer??'',raw:value.raw,external:value.external,bytes:value.bytes,literal:value.literal,
            ...(value.equivalents?{equivalents:value.equivalents.map(value=>this.legacyValue(value))}:{})};
    }

    media(scope:GraphScope,source:SourcePlan,pointer:string,request:boolean):void {
        retainFormHeaderOwners(this.graph,this.owners,source,scope,pointer);
        const content=source.doc.dataNode(pointer+'/content');if(!content)return;
        const inputs:MediaInput[]=[...content.children.keys()].map(mediaType=>{
            const owner={...scope,pointer:scope.pointer+'/content/'+escape(mediaType),kind:'media'};
            return {scope:owner,mediaType,planned:capturedMigrationOccurrence(source.doc,pointer+'/content/'+escape(mediaType),{context:this.graph,scope:owner}) as CapturedMediaOutput,
                schema:this.graph.scopeAs(scope.resource,owner.pointer+'/schema','schema')};
        });
        const captured=(at:SourceLocation,scope:GraphScope):MigrationOutputOccurrence|undefined=>{
            const source=this.captured.get(at.resource),pointer=source?.current(at.pointer);
            return source&&pointer!==undefined?capturedMigrationOccurrence(source.doc,pointer,{context:this.graph,scope,opaque:true}):undefined;
        };
        const plan=planMediaExamples(this.graph,[{scope,media:inputs}],this.issue,{
            example:(_,scope)=>captured(scope,scope),capture:captured,external:this.external,
        },bytes=>this.charge(bytes))[0];
        for(const retained of plan.history)this.history(retained.source,source,pointer+retained.source.pointer.slice(scope.pointer.length),retained.label);
        if(!plan.valid)return;
        for(const selection of plan.media){
            const at=pointer+selection.input.scope.pointer.slice(scope.pointer.length);
            if(selection.wrap&&!this.exampleSchema(scope,source,at+'/schema',!!selection.override,selection.input.schema))return;
            if(selection.rendered){
                const target=request?at+'/schema/example':pointer+'/examples/'+escape(selection.input.mediaType);
                if(!this.install(this.legacyValue(selection.rendered),source,target,selection.input.mediaType))return;
                if(request&&selection.value&&!this.install(this.legacyValue(selection.value),source,target,selection.input.mediaType))return;
            }
        }
    }

    reusableExamples(scope:SourceLocation,source:SourcePlan,pointer:string):void {
        for(const example of this.graph.entryScopes())if(example.kind==='example'&&example.resource===scope.resource&&example.pointer.startsWith(scope.pointer+'/')){
            const location={resource:example.resource,pointer:example.pointer+'/externalValue'};
            if(this.graph.docs.get(example.resource)!.dataNode(location.pointer)&&!this.external?.represented(location,this.graph.root))
                this.issue(location,'migration.example.reusable-external','Swagger has no reusable external Example Object category and this byte owner has no materialized standard occurrence','target-representation');
        }
        this.history(scope,source,pointer,'reusable_examples');
    }

    retainMediaEnvelope(scope:GraphScope,source:SourcePlan,pointer:string):void {
        // Applicable schemas/examples already have their target owners. Keep
        // authored media names as historical information as well, including
        // independently reusable wrappers without an executable consumer.
        this.history({...scope,pointer:scope.pointer+'/content'},source,pointer+'/content','media_envelope');
    }

    coalesceBodyExamples(scope:GraphScope,source:SourcePlan,pointer:string,media:readonly string[],selected:string):void {
        const target=pointer+'/content/'+escape(selected)+'/schema/example';if(!source.doc.dataNode(target))return;
        for(const name of media)if(name!==selected){
            const from=pointer+'/content/'+escape(name)+'/schema/example';
            if(source.doc.dataNode(from)){
                if(this.wire({source,pointer:from},name,true)!==this.wire({source,pointer:target},name,true)){
                    this.issue(scope,'migration.body.media-metadata','A shared Swagger body schema cannot reproduce these media-selected schema example bytes','target-representation');continue;
                }
                source.associate(source,from,target);
            }
        }
    }
}
