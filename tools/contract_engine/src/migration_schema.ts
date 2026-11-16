
import type { GraphScope, ReferenceGraph } from './reference_graph';
import { type SourceLocation } from './source_plan';
import { modernFamily } from './specification';
import { escape, type SourceDocument } from './document';
import type { MigrationFieldPlan } from './migration_emission';
import { compare, decimal } from './exact_numbers';

export type MigrationChoice=Readonly<{value:string;label:string;target:SourceLocation&{range:readonly number[]}}>;
export type MigrationProblem={resource:string;pointer:string;range:number[];code:string;message:string;reason:'target-representation'|'unavailable-proof'|'implementation'|'source-incomplete'|'decision';choices?:string[];choiceDetails?:readonly MigrationChoice[];id?:string};
export type MigrationIssueLocation=SourceLocation&{original?:SourceLocation;decisionKey?:string};
export type MigrationIssue=(scope:MigrationIssueLocation,code:string,message:string,reason:MigrationProblem['reason'],choices?:string[],choiceDetails?:readonly MigrationChoice[])=>boolean;
export type MigrationChoose=(scope:MigrationIssueLocation,code:string,message:string,choices:readonly MigrationChoice[])=>string|undefined;

type PrimitiveField=Readonly<{source:SourceLocation;raw:string}>;
export type MigrationPrimitiveSchema=Readonly<{
    context:ReferenceGraph;scope:GraphScope;target:string;booleanValue?:boolean;
    sourceType?:string|readonly string[];nullable?:PrimitiveField;
    constant?:PrimitiveField;enumeration?:PrimitiveField;
    bounds:readonly Readonly<{exclusive:string;bound:string;exclusiveField?:PrimitiveField;boundField?:PrimitiveField;booleanExclusive?:boolean}>[];
    fields:readonly MigrationFieldPlan[];
    typeAlternatives?:readonly Readonly<{type:string;nullable?:true;enum?:readonly [null];items?:Readonly<Record<string,never>>}>[];
    constantAssertion?:PrimitiveField;arrayItemsRequired?:true;
}>;

const primitiveSchemaField=(doc:SourceDocument,scope:GraphScope,name:string):PrimitiveField|undefined=>{
    const source=Object.freeze({resource:scope.resource,pointer:scope.pointer+'/'+escape(name)});
    return doc.dataNode(source.pointer)?Object.freeze({source,raw:doc.dataJson(source.pointer)}):undefined;
};
function primitiveSchemaBounds(context:ReferenceGraph,scope:GraphScope,to:string):Pick<MigrationPrimitiveSchema,'bounds'|'fields'> {
    const doc=context.docs.get(scope.resource)!,value=doc.dataNode(scope.pointer)!.value,from=scope.family;
    const fields:MigrationFieldPlan[]=[],bounds:MigrationPrimitiveSchema['bounds'][number][]=[];
    const at=(name:string):SourceLocation=>Object.freeze({resource:scope.resource,pointer:scope.pointer+'/'+escape(name)});
    const active=value&&typeof value==='object'&&!Array.isArray(value)&&!context.referenceObject(value,scope);
    for(const [exclusive,bound]of [['exclusiveMinimum','minimum'],['exclusiveMaximum','maximum']]){
        const exclusiveField=primitiveSchemaField(doc,scope,exclusive),boundField=primitiveSchemaField(doc,scope,bound);
        bounds.push(Object.freeze({exclusive,bound,exclusiveField,boundField,...(typeof value?.[exclusive]==='boolean'?{booleanExclusive:value[exclusive]}:{})}));
        if(!active)continue;
        if(!modernFamily(from)&&modernFamily(to)){
            if(value[exclusive]===true&&boundField){
                fields.push(Object.freeze({kind:'copy',source:boundField.source,output:at(exclusive),captured:doc}),Object.freeze({kind:'omit',source:at(bound)}));
            }else if(exclusiveField&&value[exclusive]!==true)fields.push(Object.freeze({kind:'omit',source:at(exclusive)}));
        }else if(modernFamily(from)&&!modernFamily(to)&&typeof value[exclusive]==='number'){
            const comparison=boundField?compare(decimal(exclusiveField!.raw),decimal(boundField.raw)):undefined;
            const strict=comparison===undefined||(exclusive==='exclusiveMinimum'?comparison>=0:comparison<=0);
            if(strict)fields.push(Object.freeze({kind:'copy',source:exclusiveField!.source,output:at(bound),captured:doc}));
            fields.push(Object.freeze({kind:'value',source:at(exclusive),value:strict}));
        }
    }
    return {bounds:Object.freeze(bounds),fields:Object.freeze(fields)};
}

/** Qualify primitive Schema fields against their original interpretation.
 * Raw bound/constant tokens never pass through a machine-number conversion.
 * Conjunction/choice membership belongs to the final occurrence compiler,
 * rather than to an intermediate allOf/anyOf array index. */
export function migrationPrimitiveSchema(context:ReferenceGraph,scope:GraphScope,to:string,native:'schema'|'swagger-flat'='schema'):MigrationPrimitiveSchema {
    const doc=context.docs.get(scope.resource)!,value=doc.dataNode(scope.pointer)!.value,from=scope.family;
    if(typeof value==='boolean')return Object.freeze({context,scope,target:to,booleanValue:value,bounds:Object.freeze([]),fields:Object.freeze([])});
    const {bounds,fields:boundFields}=primitiveSchemaBounds(context,scope,to);
    const fields:MigrationFieldPlan[]=[...boundFields];
    const at=(name:string):SourceLocation=>Object.freeze({resource:scope.resource,pointer:scope.pointer+'/'+escape(name)});
    const capture=(name:string)=>primitiveSchemaField(doc,scope,name);
    const set=(name:string,value:unknown)=>fields.push(Object.freeze({kind:'value',source:at(name),value}));
    const omit=(name:string)=>fields.push(Object.freeze({kind:'omit',source:at(name)}));
    const sourceType:MigrationPrimitiveSchema['sourceType']=typeof value?.type==='string'?value.type:Array.isArray(value?.type)&&value.type.every((type:unknown)=>typeof type==='string')?Object.freeze([...value.type]):undefined;
    const nullable=capture('nullable'),constant=capture('const'),enumeration=capture('enum');
    const active=value&&typeof value==='object'&&!Array.isArray(value)&&!context.referenceObject(value,scope);
    let typeAlternatives:MigrationPrimitiveSchema['typeAlternatives'],constantAssertion:PrimitiveField|undefined,arrayItemsRequired:true|undefined;
    const alternatives=(types:readonly string[])=>{
        omit('type');
        typeAlternatives=Object.freeze(types.map(type=>Object.freeze(type==='null'?{type:'string',nullable:true as const,enum:Object.freeze([null] as const)}:
            type==='array'?{type,items:Object.freeze({})}:{type})));
    };
    if(active){
        if(from==='3.0'&&(modernFamily(to)||to==='2.0')){
            if(value.nullable===true&&typeof sourceType==='string')set('type',Object.freeze([sourceType,'null']));
            if(nullable)omit('nullable');
        }
        if(modernFamily(from)&&!modernFamily(to)){
            if(to==='3.0'&&Array.isArray(sourceType)){
                const types=sourceType.filter(type=>type!=='null');
                if(types.length===1&&sourceType.includes('null')){
                    set('type',types[0]);set('nullable',true);
                    if(types[0]==='array')arrayItemsRequired=true;
                }else alternatives(sourceType);
            }else if(to==='3.0'&&sourceType==='null')alternatives(['null']);
            if(constant)constantAssertion=constant;
        }
        if(from==='2.0'&&to==='3.0'){
            if(Array.isArray(sourceType)||sourceType==='null')alternatives(Array.isArray(sourceType)?sourceType:['null']);
            if(sourceType==='file'){set('type','string');set('format','binary');}
        }
        if(to==='3.0'&&sourceType==='array')arrayItemsRequired=true;
        if(native==='swagger-flat'&&from==='2.0'&&modernFamily(to)&&value.format==='byte'){
            omit('format');set('contentEncoding','base64');
        }
    }
    return Object.freeze({context,scope,target:to,sourceType,nullable,constant,enumeration,bounds:Object.freeze(bounds),fields:Object.freeze(fields),
        ...(typeAlternatives?{typeAlternatives}:{}),...(constantAssertion?{constantAssertion}:{}),...(arrayItemsRequired?{arrayItemsRequired}:{})});
}

const pendingSchemaMappings:Readonly<Record<string,string>>={
    patternProperties:'No captured finite name domain, universal selector or equivalent uniform value proof establishes this pattern mapping; this is not a proof of target impossibility',
    contains:'No exact structural match-count, supported existential/complement or exhaustive finite-language certificate establishes this containment mapping',
    minContains:'No exact matching-item lower-count certificate is available; arbitrary array lengths cannot be truncated',
    maxContains:'No exact matching-item upper-count certificate is available; arbitrary array lengths cannot be truncated',
    unevaluatedItems:'The captured successful-applicator graph has no supported item-selection certificate (including positional or dynamic contributions)',
    unevaluatedProperties:'The captured successful-applicator graph has no supported name-selection certificate; referenced, recursive or dynamically selected coverage cannot be guessed',
    propertyNames:'No annotation-free string-domain, finite regex-language or closed-property-domain certificate preserves this name assertion and its applicable annotations',
    contentSchema:'The older Schema Object vocabulary has no decoded-content-schema annotation; retaining an independent schema does not preserve its active decoded-content binding',
    contentEncoding:'The captured encoding has no standard legacy annotation with the same string and wire representation (base64url and other encodings cannot be relabeled as base64)',
    contentMediaType:'The decoded media annotation has no proved binding at every captured occurrence',
};

/** Finish the original Schema's vocabulary decisions against its actual
 * retained fields. An accepted omission names the source field; a compiler
 * must retain any separate target field generated from another source rule. */
export function finishMigrationSchemaVocabulary(context:ReferenceGraph,scope:GraphScope,target:string,issue:MigrationIssue,
    present:(name:string)=>boolean):ReadonlySet<string> {
    const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value,omitted=new Set<string>();
    if(!value||typeof value!=='object'||Array.isArray(value)||context.referenceObject(value,scope))return omitted;
    const field=(name:string)=>({...scope,pointer:scope.pointer+'/'+escape(name)});
    if(scope.family==='2.0'&&target!=='2.0'&&Array.isArray(value.type)&&value.type.includes('file'))
        issue(field('type'),'migration.schema.file-union','Swagger permits file only as a scalar type in formData Parameters and response-root schemas; a type array containing file is not a valid source Schema Object','source-incomplete');
    if(!modernFamily(target)){
        if(Array.isArray(value.required)&&value.required.length===0&&present('required'))omitted.add('required');
        for(const [name,message]of Object.entries(pendingSchemaMappings))if(Object.hasOwn(value,name)&&present(name))
            issue(field(name),'migration.schema.'+name,message+' for '+target,
                name==='contentSchema'||name==='contentEncoding'&&value.contentEncoding!=='base64'?'target-representation':
                    name==='contentEncoding'||name==='contentMediaType'?'unavailable-proof':'implementation');
        if(modernFamily(scope.family)&&Object.hasOwn(value,'nullable')&&present('nullable')&&
            issue(field('nullable'),'migration.schema.annotation-activation',
                'The target would activate the nonstandard nullable annotation; explicitly discard it or revise the source',
                'decision',['discard-unrecognized-schema-keyword']))omitted.add('nullable');
    }
    if(target==='2.0'){
        if(value.writeOnly===true&&present('writeOnly'))issue(field('writeOnly'),'migration.schema.write-only',
            'Swagger 2.0 has no standard writeOnly annotation; directional required-list specialization cannot preserve this active annotation','target-representation');
        for(const name of ['oneOf','anyOf','not','deprecated'])if(Object.hasOwn(value,name)&&present(name))
            issue(field(name),'migration.schema.keyword','This Schema Object field requires an explicit faithful Swagger mapping','implementation');
    }
    return omitted;
}
