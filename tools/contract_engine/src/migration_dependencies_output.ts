import {createHash} from 'node:crypto';
import {escape,segments,RawJsonValue,SourceError} from './document';
import {schemaResourceContextIdentity,type GraphScope,type ReferenceGraph} from './reference_graph';
import type {MigrationIssue} from './migration_schema';
import type {MigrationPropertyPresence} from './migration_property_presence';
import {MigrationSchemaProofs} from './migration_schema_proofs';
import {constantSchemaAssertion} from './schema_constant_assertions';
import {restrictedBooleanSchema} from './migration_schema_values';
import {dependencyProjection} from './migration_schema_dependencies';
import {schemaGuardDomainFields,type GuardProjection} from './migration_guard_projection';
import {capturedMigrationOccurrence,migrationAddressOccurrence,migrationValueOccurrence,
    type MigrationOutputOccurrence,type MigrationSchemaProjection} from './migration_occurrences';

type Schema=(context:ReferenceGraph,scope:GraphScope,projection?:MigrationSchemaProjection)=>MigrationOutputOccurrence;
const mapping=(fields:Iterable<readonly [string,MigrationOutputOccurrence]>):MigrationOutputOccurrence=>Object.freeze({kind:'mapping',fields:new Map(fields)});
const array=(members:readonly MigrationOutputOccurrence[]):MigrationOutputOccurrence=>Object.freeze({kind:'array',members:[...members]});
const literalValue=migrationValueOccurrence;
const identity=(scope:GraphScope)=>[scope.resource,scope.pointer,scope.kind,schemaResourceContextIdentity(scope),scope.baseOrigin,scope.schemaParent,scope.sourceKind];

/** Only generated, proved guard literals enter this routine. Enum/default
 * payloads remain data. Native3.0 unions are laid out directly, without a
 * generated source parse or a machine-number reconstruction. */
export function migrationGuardLiteral(literal:Readonly<Record<string,unknown>>,target:string,
    exact?:Readonly<{field:string;raw:string}>):MigrationOutputOccurrence {
    const fields=new Map<string,MigrationOutputOccurrence>();let types:readonly string[]|undefined;
    const child=(value:unknown):MigrationOutputOccurrence=>typeof value==='boolean'?literalValue(target==='2.0'?restrictedBooleanSchema(value,target):value?{}:{not:{}}):
        value!==null&&typeof value==='object'&&!Array.isArray(value)?migrationGuardLiteral(value as Record<string,unknown>,target):literalValue(value);
    for(const [name,value]of Object.entries(literal)){
        if(exact?.field===name){fields.set(name,literalValue(new RawJsonValue(exact.raw)));continue;}
        if(target==='3.0'&&name==='type'&&(Array.isArray(value)||value==='null')){
            types=Array.isArray(value)?value as string[]:['null'];continue;
        }
        if(['allOf','anyOf','oneOf'].includes(name)&&Array.isArray(value))fields.set(name,array(value.map(child)));
        else if(name==='properties'&&value!==null&&typeof value==='object'&&!Array.isArray(value))fields.set(name,mapping(Object.entries(value).map(([name,value])=>[name,child(value)] as const)));
        else if(['not','items','additionalProperties'].includes(name)&&value!==null&&typeof value==='object'&&!Array.isArray(value))fields.set(name,child(value));
        else fields.set(name,literalValue(value));
    }
    if(exact&&!fields.has(exact.field))fields.set(exact.field,literalValue(new RawJsonValue(exact.raw)));
    if(target==='3.0'&&literal.type==='array'&&!Object.hasOwn(literal,'items'))fields.set('items',mapping([]));
    const base=mapping(fields);
    if(!types)return base;
    const choices=types.map(type=>type==='null'?mapping([['type',literalValue('string')],['nullable',literalValue(true)],['enum',literalValue([null])]]):
        type==='array'?mapping([['type',literalValue(type)],['items',mapping([])]]):mapping([['type',literalValue(type)]]));
    const choice=mapping([['anyOf',array(choices)]]);
    return fields.size?mapping([['allOf',array([base,choice])]]):choice;
}

/** Compile the already-proved guard expression once. Every recursive record
 * qualifies its own original Schema; scopes sharing a physical prefix never
 * share forbidden-property/domain effects. The generic compiler owns the
 * resulting qualified Schema states and their final placement. */
export function compileMigrationGuardOutput(context:ReferenceGraph,projection:GuardProjection,target:string,schema:Schema):MigrationOutputOccurrence {
    const project=(plan:GuardProjection):Readonly<{occurrence:MigrationOutputOccurrence;identity:string}>=>{
        const references=plan.references.map(reference=>({field:reference.field,target:project(reference.target)}));
        const applications=plan.applications.map(application=>({application,parts:application.parts.map(project)}));
        const omitted=new Set<string>(),fields=new Map<string,MigrationOutputOccurrence>(),conjunctions:MigrationOutputOccurrence[]=[],recipe:unknown[]=[];
        const field=(pointer:string)=>{
            const parent=pointer.slice(0,pointer.lastIndexOf('/'));
            if(parent!==plan.scope.pointer)throw new SourceError('migration.output.guard-owner','A guard effect requires its actual original Schema owner');
            return segments(pointer).at(-1)!;
        };
        const local=(scope:GraphScope)=>{
            if(JSON.stringify(identity(scope))!==JSON.stringify(identity(plan.scope)))
                throw new SourceError('migration.output.guard-owner','A scoped guard effect requires its own captured projection');
        };
        for(const pointer of plan.removed)omitted.add(field(pointer));
        for(const discarded of plan.discarded){local(discarded.scope);for(const name of schemaGuardDomainFields[discarded.domain])omitted.add(name);}
        const original=context.docs.get(plan.scope.resource)!,raw=original.dataNode(plan.scope.pointer)?.value;
        if(context.referenceObject(raw,plan.scope))for(const name of Object.keys(raw))omitted.add(name);
        for(const types of plan.types){
            omitted.add(field(types.field));conjunctions.push(migrationGuardLiteral({type:types.value},target));recipe.push(['type',types.field,types.value]);
        }
        for(const finite of plan.finite){
            omitted.add(field(finite.field));conjunctions.push(finite.outsideObjects&&target==='3.0'?
                migrationGuardLiteral({type:['null','boolean','array','number','string']},target):literalValue(new RawJsonValue(finite.raw)));
            recipe.push(['finite',finite.field,finite.raw,finite.outsideObjects]);
        }
        for(const forbidden of plan.forbidden){
            local(forbidden.scope);
            conjunctions.push(mapping([['properties',mapping([[forbidden.name,migrationGuardLiteral(restrictedBooleanSchema(false,target),target)]])]]));
            recipe.push(['forbidden',forbidden.name]);
        }
        for(const reference of references){
            omitted.add(field(reference.field));
            conjunctions.push(mapping([['$ref',Object.freeze({...migrationAddressOccurrence(reference.target.occurrence,
                {document:original,pointer:reference.field,context,scope:plan.scope}),application:Object.freeze({identity:'guard-reference',guard:plan})})]]));
            recipe.push(['reference',reference.field,reference.target.identity]);
        }
        for(const {application,parts}of applications){
            local(application.scope);
            for(const name of application.kind==='condition'?['if','then','else']:application.kind==='dependency'?['dependentSchemas']:[application.kind])omitted.add(name);
            conjunctions.push(...parts.map(part=>part.occurrence));
            if(application.literal)conjunctions.push(migrationGuardLiteral(application.literal.value,target,application.literal.exact));
            recipe.push(['application',application.kind,parts.map(part=>part.identity),application.literal]);
        }
        const qualifier='guard:'+createHash('sha256').update(JSON.stringify([context.root,identity(plan.scope),target,[...omitted].sort(),recipe,plan.terminal])).digest('hex');
        if(plan.terminal)return {occurrence:Object.freeze({...migrationGuardLiteral(plan.terminal,target),nativeKind:'schema',
            origin:{document:original,pointer:plan.scope.pointer,context,scope:plan.scope,complete:false},application:Object.freeze({identity:qualifier,guard:plan})}),identity:qualifier};
        if(conjunctions.length)fields.set('allOf',array(conjunctions));
        return {occurrence:schema(context,plan.scope,Object.freeze({identity:qualifier,guard:plan,omitted:Object.freeze([...omitted]),fields})),identity:qualifier};
    };
    return project(projection).occurrence;
}

export type MigrationDependenciesOutput=Readonly<{
    fields:ReadonlyMap<string,MigrationOutputOccurrence>;names:ReadonlyMap<string,string>;omitted:ReadonlySet<string>;
    conjunctions:readonly MigrationOutputOccurrence[];preserved:readonly GraphScope[];
}>;

/** Original presence and guard certificates select final conjunction members.
 * Captured required arrays retain their scalar tokens; independent Schema
 * entries remain full originals. No application is moved into a working tree. */
export function compileMigrationDependenciesOutput(context:ReferenceGraph,scope:GraphScope,target:string,issue:MigrationIssue,
    callbacks:Readonly<{
        requirements:MigrationPropertyPresence;schema:Schema;
        project:(context:ReferenceGraph,projection:GuardProjection)=>MigrationOutputOccurrence;
        selected?:(field:'dependentRequired'|'dependentSchemas')=>boolean;
    }>):MigrationDependenciesOutput|undefined {
    if(target!=='2.0'&&target!=='3.0')return;
    const document=context.docs.get(scope.resource)!,value=document.dataNode(scope.pointer)?.value;
    if(!value||typeof value!=='object'||Array.isArray(value)||context.referenceObject(value,scope))return;
    const omitted=new Set<string>(),conjunctions:MigrationOutputOccurrence[]=[],preserved=new Set<GraphScope>();
    const fields=new Map<string,MigrationOutputOccurrence>(),names=new Map<string,string>(),requirements=callbacks.requirements;
    const captured=(pointer:string)=>capturedMigrationOccurrence(document,pointer,{context,scope});
    const dependentRequired=callbacks.selected?.('dependentRequired')!==false?document.dataNode(scope.pointer+'/dependentRequired'):undefined;
    const dependentSchemas=callbacks.selected?.('dependentSchemas')!==false?document.dataNode(scope.pointer+'/dependentSchemas'):undefined;
    if(!dependentRequired&&!dependentSchemas)return;
    const candidate=(pointer:string)=>{const schema=context.scopeAs(scope.resource,pointer,'schema');if(schema)preserved.add(schema);};
    const result=():MigrationDependenciesOutput=>Object.freeze({fields,names,omitted,conjunctions:Object.freeze(conjunctions),preserved:Object.freeze([...preserved])});
    if(dependentRequired){
        omitted.add('dependentRequired');candidate(scope.pointer+'/dependentRequired');
        if(dependentRequired.kind!=='object'){
            issue({...scope,pointer:scope.pointer+'/dependentRequired'},'migration.schema.dependent-required','Expected a captured dependentRequired map before conversion','source-incomplete');return result();
        }
        const required=new Set<string>((Array.isArray(value.required)?value.required:[]).filter((name:unknown)=>typeof name==='string'));
        const dependencies=new Map<string,string[]>(),entries:{trigger:string;pointer:string;tautology:boolean}[]=[];
        for(const [trigger,array]of dependentRequired.children){
            if(array.kind!=='array'||[...array.children.values()].some(item=>typeof item.value!=='string')){
                issue({...scope,pointer:scope.pointer+'/dependentRequired/'+escape(trigger)},'migration.schema.dependent-required','Expected a captured property-name array before conversion','source-incomplete');return result();
            }
            const values=[...array.children.values()].map(item=>item.value as string),pointer=scope.pointer+'/dependentRequired/'+escape(trigger);
            dependencies.set(trigger,values);entries.push({trigger,pointer,tautology:requirements.absent(scope,trigger)||values.every(name=>name===trigger||requirements.unconditional(scope,name))});
            if(target==='2.0'&&!required.has(trigger)&&requirements.requires(scope,trigger))required.add(trigger);
        }
        const queue=[...required];for(let index=0;index<queue.length;index++)for(const name of dependencies.get(queue[index])??[])
            if(!required.has(name)){required.add(name);queue.push(name);}
        for(const entry of entries){
            if(entry.tautology)continue;
            const forbidden=target==='2.0'&&requirements.forbidden(scope,entry.trigger);
            if(target==='2.0'&&!required.has(entry.trigger)&&!forbidden){
                issue({...scope,pointer:entry.pointer},'migration.schema.dependency-conditional',requirements.exhausted?
                    'The captured property-presence proof exhausted its budget before establishing a faithful Swagger 2.0 mapping':
                    'The captured property-presence proof cannot establish a faithful Swagger 2.0 mapping for this conditional dependency','implementation');return result();
            }
            if(forbidden)conjunctions.push(mapping([['properties',mapping([[entry.trigger,migrationGuardLiteral(restrictedBooleanSchema(false,target),target)]])]]));
            else if(required.has(entry.trigger))conjunctions.push(mapping([['required',captured(entry.pointer)]]));
            else conjunctions.push(mapping([['anyOf',array([mapping([['not',mapping([['required',literalValue([entry.trigger])]])]]),mapping([['required',captured(entry.pointer)]])])]]));
        }
    }
    if(dependentSchemas){
        omitted.add('dependentSchemas');candidate(scope.pointer+'/dependentSchemas');
        if(dependentSchemas.kind!=='object'){
            issue({...scope,pointer:scope.pointer+'/dependentSchemas'},'migration.schema.dependent-schemas','Expected a captured dependentSchemas map before conversion','source-incomplete');return result();
        }
        const proofs=target==='2.0'?new MigrationSchemaProofs(context):undefined;
        for(const trigger of dependentSchemas.children.keys()){
            const pointer=scope.pointer+'/dependentSchemas/'+escape(trigger),schema=context.scopeAs(scope.resource,pointer,'schema');
            if(!schema){issue({...scope,pointer},'migration.schema.dependent-schemas','A dependent schema has no captured original interpretation','source-incomplete');return result();}
            if(requirements.absent(scope,trigger)){preserved.add(schema);continue;}
            if(target!=='2.0'){
                conjunctions.push(mapping([['anyOf',array([
                    mapping([['not',mapping([['type',literalValue('object')],['required',literalValue([trigger])]])]]),
                    mapping([['type',literalValue('object')],['required',literalValue([trigger])],['allOf',array([callbacks.schema(context,schema)])]])
                ])]]));continue;
            }
            if(requirements.forbidden(scope,trigger)){
                conjunctions.push(mapping([['properties',mapping([[trigger,migrationGuardLiteral(restrictedBooleanSchema(false,target),target)]])]]));
                preserved.add(schema);continue;
            }
            const proof=proofs!,existing=constantSchemaAssertion(context,schema),constant=existing??(proof.validationConstant(schema)===false?false:
                proof.annotationsCoveredByProperties(schema,new Set(Object.keys(value.properties??{})))&&proof.implies(scope,schema)?true:undefined);
            if(constant===true){preserved.add(schema);continue;}
            if(constant===false){conjunctions.push(mapping([['properties',mapping([[trigger,callbacks.schema(context,schema)]])]]));continue;}
            const direct=proof.neutralWithoutProperty(schema,trigger)||requirements.requires(scope,trigger)&&
                (requirements.objectOnly(scope)||proof.neutralOutside(schema,new Set(['object'])));
            const projection=direct?undefined:dependencyProjection(context,scope,trigger,requirements,proof);
            if(!direct&&!projection){
                const identity=proof.conjuncts(schema).find(part=>Object.hasOwn(context.docs.get(part.resource)!.dataNode(part.pointer)?.value??{},'discriminator'));
                issue(identity?{...identity,pointer:identity.pointer+'/discriminator'}:{...scope,pointer},identity?'migration.proof.guard-identity':'migration.schema.dependency-conditional',identity?
                    'No captured identity certificate establishes that this discriminator keeps the same model relationships under a guarded assertion variant':requirements.exhausted?
                    'The captured property-presence proof exhausted its budget before establishing a faithful Swagger 2.0 mapping':
                    'The captured presence, native-domain, guarded-composition and finite-language proofs did not establish a faithful Swagger assertion and annotation mapping for this dependency','implementation');return result();
            }
            if(projection){conjunctions.push(callbacks.project(context,projection));preserved.add(schema);}
            else conjunctions.push(callbacks.schema(context,schema));
        }
    }
    return result();
}
