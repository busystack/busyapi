import {RawJsonValue} from './document';
import type {GraphScope,ReferenceGraph} from './reference_graph';
import type {MigrationIssue} from './migration_schema';
import {conditionalSourceContext,conditionalMappingFailure} from './migration_schema_conditions';
import {capturedConditionalPlan,conditionalPlan,type ConditionPlan,type GuardProjection} from './migration_guard_projection';
import {migrationReferenceOccurrence,migrationValueOccurrence,type MigrationOutputOccurrence,type MigrationSchemaProjection} from './migration_occurrences';
import type {MigrationBinaryRepresentation} from './migration_binary';

export type MigrationConditionalComplement=Readonly<{
    context:ReferenceGraph;application:GraphScope;predicateScopes:readonly GraphScope[];
    plan:ConditionPlan;complement:MigrationOutputOccurrence;
}>;

export type MigrationConditionsOutput=Readonly<{
    omitted:ReadonlySet<string>;conjunctions:readonly MigrationOutputOccurrence[];
    preserved:readonly GraphScope[];replacement?:MigrationConditionalComplement;
}>;

/** Conditional assertions and annotations are planned from the original
 * occurrence. Selected/guarded applications name their final Schema objects;
 * inactive independent entries retain their full, unqualified interpretation.
 * No branch needs moving, reparsing or rediscovering after another rule. */
export function compileMigrationConditionsOutput(context:ReferenceGraph,scope:GraphScope,target:string,issue:MigrationIssue,
    callbacks:Readonly<{
        independent:(scope:GraphScope)=>boolean;
        schema:(context:ReferenceGraph,scope:GraphScope)=>MigrationOutputOccurrence;
        project:(context:ReferenceGraph,projection:GuardProjection)=>MigrationOutputOccurrence;
        raw?:MigrationBinaryRepresentation;application?:MigrationSchemaProjection;
    }>):MigrationConditionsOutput|undefined {
    if(target!=='2.0'&&target!=='3.0')return;
    const document=context.docs.get(scope.resource)!,value=document.dataNode(scope.pointer)?.value;
    if(!value||typeof value!=='object'||Array.isArray(value))return;
    const fields=['if','then','else'].filter(name=>Object.hasOwn(value,name));if(!fields.length)return;
    const omitted=new Set(fields),conjunctions:MigrationOutputOccurrence[]=[],used=new Set<string>();
    const captured=new Map(fields.flatMap(name=>{
        const child=context.scopeAs(scope.resource,scope.pointer+'/'+name,'schema');return child?[[name,child] as const]:[];
    }));
    const mapping=(fields:Iterable<readonly [string,MigrationOutputOccurrence]>):MigrationOutputOccurrence=>Object.freeze({kind:'mapping',fields:new Map(fields)});
    const array=(members:readonly MigrationOutputOccurrence[]):MigrationOutputOccurrence=>Object.freeze({kind:'array',members:[...members]});
    let replacement:MigrationConditionalComplement|undefined;
    const result=():MigrationConditionsOutput=>Object.freeze({omitted,conjunctions:Object.freeze(conjunctions),...(replacement?{replacement}:{}),
        preserved:Object.freeze([...captured].filter(([name])=>!used.has(name)).map(([,scope])=>scope))});
    if(!Object.hasOwn(value,'if'))return result();
    // Legacy raw bytes use a string carrier. Original JSON type guards do
    // not describe that carrier; retain the general conditional and compile
    // its actual predicate/branches under the captured raw representation.
    const raw=callbacks.raw,source=target==='3.0'&&raw?.context===context&&raw.scope===scope&&raw.originalRaw?
        undefined:conditionalSourceContext(context,scope,callbacks.independent);
    const plan=source?capturedConditionalPlan(context,scope,target,new Set(),source.assumptions,source.guard):undefined;
    // The restricted native-domain certificate can remove a never-applied
    // child even when 3.0 keeps the general condition. Apply it only to that
    // branch occurrence; a full independent entry keeps its original body.
    const preparation=target==='3.0'&&!plan&&source?conditionalPlan(context,scope,'2.0',new Set(),source.assumptions,source.guard):plan;
    if(preparation?.erase)return result();
    if(plan){
        for(const name of ['if','then','else']){
            if(!(name===plan.selected||plan.selected==='both'&&name!=='if'||name==='if'&&plan.assertCondition))continue;
            const child=captured.get(name);if(!child)continue;used.add(name);
            const projected=plan.projected?.find(part=>part.name===name);
            conjunctions.push(projected?callbacks.project(context,projected.plan):callbacks.schema(context,child));
        }
        if(plan.complement){
            const members=new Map(Object.entries(plan.complement).map(([name,value])=>[name,migrationValueOccurrence(value)]));
            if(plan.exactComplement)members.set(plan.exactComplement.field,migrationValueOccurrence(new RawJsonValue(plan.exactComplement.raw)));
            const complement=mapping(members);conjunctions.push(complement);
            // This predicate was applied and equivalently replaced. Its
            // original fixed edge is not a never-applied content assertion.
            if(target==='2.0'&&plan.selected==='else'&&plan.exactComplement&&plan.predicateScopes&&
                !plan.assertCondition&&!plan.projected&&!plan.erase&&source&&!source.assumptions.length&&!source.guard&&
                !raw?.originalRaw&&!callbacks.application)replacement=Object.freeze({context,application:scope,
                    predicateScopes:plan.predicateScopes,plan,complement});
        }
        return result();
    }
    if(target==='2.0'){
        conditionalMappingFailure(context,scope,issue);
        return result();
    }
    const condition=captured.get('if');
    if(!condition){issue({...scope,pointer:scope.pointer+'/if'},'migration.schema.conditional',
        'The conditional predicate has no captured Schema interpretation','source-incomplete');return result();}
    const predicate=callbacks.schema(context,condition);used.add('if');
    const positive:MigrationOutputOccurrence[]=[predicate],negative:MigrationOutputOccurrence[]=[mapping([['not',migrationReferenceOccurrence(predicate)]])];
    for(const [name,members]of [['then',positive],['else',negative]] as const){
        const branch=captured.get(name);if(branch){
            const projected=preparation?.projected?.find(part=>part.name===name);
            members.push(projected?callbacks.project(context,projected.plan):callbacks.schema(context,branch));used.add(name);
        }
    }
    conjunctions.push(mapping([['anyOf',array([mapping([['allOf',array(positive)]]),mapping([['allOf',array(negative)]])])]]));
    return result();
}
