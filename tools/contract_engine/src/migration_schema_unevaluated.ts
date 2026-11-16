import type {GraphScope,GraphReference,ReferenceGraph} from './reference_graph';
import type {SourcePlan} from './source_plan';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import {constantSchemaAssertion} from './schema_constant_assertions';
import type {MigrationOutputOccurrence} from './migration_occurrences';

type Field='unevaluatedProperties'|'unevaluatedItems';
const fields:readonly Field[]=['unevaluatedProperties','unevaluatedItems'];
const destination=(field:Field):'additionalProperties'|'items'=>field==='unevaluatedProperties'?'additionalProperties':'items';

/** Core 2020-12 §§10.3, 11.2–3. An explicit additionalProperties covers all
 * remaining names, and explicit items together with prefixItems covers all
 * array positions. A true/empty contains also covers every successful item.
 * These proofs hold even beside other in-place applicators. Without such
 * applicators, the unevaluated selection is exactly the local additional
 * selection. Unknown composition coverage is never guessed or expanded. */
export function migrationUnevaluatedMapping(value:any,field:Field,containsAll=false):'inactive'|'local'|undefined {
    if(value===null||typeof value!=='object'||Array.isArray(value)||!Object.hasOwn(value,field))return;
    const type=field==='unevaluatedProperties'?'object':'array';
    if(typeof value.type==='string'&&value.type!==type||Array.isArray(value.type)&&!value.type.includes(type))return 'inactive';
    if(Object.hasOwn(value,destination(field)))return 'inactive';
    if(field==='unevaluatedItems'&&(containsAll||value.contains===true||value.contains!==null&&typeof value.contains==='object'&&
        !Array.isArray(value.contains)&&Object.keys(value.contains).length===0))return 'inactive';
    if(['$ref','$dynamicRef','allOf','anyOf','oneOf','if','dependentSchemas'].some(name=>Object.hasOwn(value,name)))return;
    if(field==='unevaluatedItems'&&Object.hasOwn(value,'contains'))return;
    return 'local';
}

type UnevaluatedSelection=Readonly<{field:Field;destination:'additionalProperties'|'items';scope:GraphScope;
    mode:'inactive'|'local';contains?:GraphScope;containsConstant?:boolean}>;
function unevaluatedSelections(context:ReferenceGraph,scope:GraphScope):readonly UnevaluatedSelection[] {
    const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
    const contains=context.scopeAs(scope.resource,scope.pointer+'/contains','schema');
    const truth=contains?constantSchemaAssertion(context,contains):undefined,selections:UnevaluatedSelection[]=[];
    for(const field of fields){
        const mode=migrationUnevaluatedMapping(value,field,truth===true);if(mode===undefined)continue;
        const child=context.scopeAs(scope.resource,scope.pointer+'/'+field,'schema');
        if(child)selections.push(Object.freeze({field,destination:destination(field),scope:child,mode,contains,containsConstant:truth}));
    }
    return Object.freeze(selections);
}
export type MigrationUnevaluatedOutput=Readonly<{
    fields:ReadonlyMap<string,MigrationOutputOccurrence>;names:ReadonlyMap<string,string>;omitted:ReadonlySet<string>;
    conjunctions:readonly never[];preserved:readonly never[];tail?:GraphScope;
    unapplied:readonly Readonly<{context:ReferenceGraph;application:GraphScope;scope:GraphScope;
        proof:Readonly<{kind:'unevaluated-local-mapping';mapping:'inactive';field:Field;contains?:GraphScope;containsConstant?:boolean}>}>[];
}>;

/** The canonical local coverage certificate selects the original child. A
 * tuple compiler consumes tail directly; no renamed working field becomes its
 * semantic origin. Never-applied children are retired only as applications. */
export function compileMigrationUnevaluatedOutput(context:ReferenceGraph,scope:GraphScope,target:string,
    schema:(context:ReferenceGraph,scope:GraphScope)=>MigrationOutputOccurrence):MigrationUnevaluatedOutput|undefined {
    if(target!=='2.0'&&target!=='3.0')return;
    const selections=unevaluatedSelections(context,scope);if(!selections.length)return;
    const fields=new Map<string,MigrationOutputOccurrence>(),names=new Map<string,string>(),omitted=new Set<string>();
    const unapplied:MigrationUnevaluatedOutput['unapplied'][number][]=[];let tail:GraphScope|undefined;
    for(const selected of selections){
        if(selected.mode==='inactive'){
            omitted.add(selected.field);unapplied.push(Object.freeze({context,application:scope,scope:selected.scope,
                proof:Object.freeze({kind:'unevaluated-local-mapping',mapping:selected.mode,field:selected.field,
                    contains:selected.contains,containsConstant:selected.containsConstant})}));
        }else{
            names.set(selected.field,selected.destination);fields.set(selected.field,schema(context,selected.scope));
            if(selected.field==='unevaluatedItems')tail=selected.scope;
        }
    }
    return Object.freeze({fields,names,omitted,conjunctions:Object.freeze([] as const),preserved:Object.freeze([] as const),
        ...(tail?{tail}:{}),unapplied:Object.freeze(unapplied)});
}

function independent(graph:ReferenceGraph,scope:GraphScope):boolean {
    return graph.literalContainer(scope.resource,scope.pointer)===undefined&&!graph.hasOverlappingScope(scope.resource,scope.pointer);
}

/** An inactive child must not block conversion for an assertion that never
 * evaluates it. Identified/independently consumed children remain material
 * owners and undergo their own ordinary conversion. */
export function discardInactiveUnevaluated(graph:ReferenceGraph,scope:GraphScope,source:SourcePlan,
    owners:MigrationSchemaOwners,references:readonly GraphReference[]):void {
    if(!independent(graph,scope))return;
    for(const selected of unevaluatedSelections(graph,scope)){
        if(selected.mode!=='inactive')continue;
        const original=selected.scope,current=source.current(original.pointer,scope.resource);
        if(current!==undefined&&!owners.hasConsumers(original,references)){
            owners.admit(source,4);source.remove(current,true,true,true);
        }
    }
}

/** Retain the selected subschema's CST/provenance when it becomes an ordinary
 * applicator. The returned origin lets tuple conversion distinguish a newly
 * selected unevaluated tail from an originally absent/unconstrained items. */
export function migrateSchemaUnevaluated(graph:ReferenceGraph,scope:GraphScope,source:SourcePlan,pointer:string,
    owners:MigrationSchemaOwners,references:readonly GraphReference[]):string|undefined {
    if(!independent(graph,scope))return;
    let tail:string|undefined;
    for(const selected of unevaluatedSelections(graph,scope)){
        const {field,mode}=selected;
        const original={resource:scope.resource,pointer:scope.pointer+'/'+field},current=source.current(original.pointer,scope.resource);
        if(current!==pointer+'/'+field)continue;
        if(mode==='inactive'){
            if(owners.hasConsumers(original,references))owners.move(original,source,current,'inactive_unevaluated',{context:graph,layout:'array-item'});
            else {owners.admit(source,4);source.remove(current,true,true,true);}
        }else{
            owners.admit(source,4);source.move(current,pointer+'/'+destination(field),true);
            if(field==='unevaluatedItems')tail=original.pointer;
        }
    }
    return tail;
}
