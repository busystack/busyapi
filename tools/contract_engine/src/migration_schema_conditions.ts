import type { GraphScope, ReferenceGraph } from './reference_graph';
import { segments } from './document';
import { migrationValueOccurrence, type MigrationOutputOccurrence } from './migration_occurrences';
import type { MigrationIssue } from './migration_schema';
import { constantSchemaAssertion } from './schema_constant_assertions';
import { restrictedBooleanSchema } from './migration_schema_values';
import { MigrationSchemaProofs, type SchemaGuardAssumptions } from './migration_schema_proofs';
import { requiredInBothDirections } from './schema_access';
import { MigrationPropertyPresence } from './migration_property_presence';
import { capturedConditionalPlan, constantCondition, guardProjectionScopes } from './migration_guard_projection';

function conditionalAssumptions(graph:ReferenceGraph,scope:GraphScope,independent:(scope:GraphScope)=>boolean):readonly GraphScope[]{
    const pending=[scope],seen=new Set<string>(),parents:GraphScope[]=[];
    while(pending.length){
        const child=pending.pop()!,id=JSON.stringify([child.resource,child.pointer]);
        if(seen.has(id)||independent(child))continue;
        if(seen.size>=128)break;seen.add(id);
        for(const parent of graph.schemaParentsOf(child))if(parent.resource===child.resource&&
            /^\/(?:allOf\/\d+|anyOf\/\d+|oneOf\/\d+|dependentSchemas\/[^/]+|if|then|else|not)$/.test(child.pointer.slice(parent.pointer.length))){
            parents.push(parent);pending.push(parent);
        }
    }
    return parents;
}
export function conditionalSourceContext(graph:ReferenceGraph,scope:GraphScope,independent:(scope:GraphScope)=>boolean):
    Readonly<{assumptions:readonly GraphScope[];guard?:SchemaGuardAssumptions}> {
    const parents=conditionalAssumptions(graph,scope,independent),children=[scope,...parents],triggers=new Set<string>();
    for(const child of children){
        if(independent(child))continue;
        for(const parent of graph.schemaParentsOf(child)){
            if(parent.resource!==child.resource)continue;
            const path=segments(child.pointer.slice(parent.pointer.length));
            if(path.length===2&&path[0]==='dependentSchemas')triggers.add(path[1]);
        }
    }
    if(!triggers.size)return {assumptions:parents};
    const presence=new MigrationPropertyPresence(graph,child=>!independent(child));
    return {assumptions:parents,guard:{domains:new Set(['object']),present:name=>triggers.has(name)||presence.requires(scope,name),absent:name=>presence.absent(scope,name)}};
}

export function conditionalMappingFailure(graph:ReferenceGraph,scope:GraphScope,issue:MigrationIssue):void {
    const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)!.value,predicate=value.if;
    const annotationOnly=Object.keys(value).every(field=>['if','$id','$schema','$anchor','$dynamicAnchor'].includes(field))&&
        predicate&&typeof predicate==='object'&&!Array.isArray(predicate)&&
        Object.keys(predicate).every(field=>['type','description','title'].includes(field))&&typeof predicate.type==='string'&&
        ['null','boolean','object','array','number','integer','string'].includes(predicate.type)&&
        ['description','title'].some(field=>Object.hasOwn(predicate,field));
    issue({...scope,pointer:scope.pointer+'/if'},'migration.schema.conditional',annotationOnly?
        'Swagger 2.0 cannot conditionally collect a root annotation while accepting every JSON instance type':
        'The bounded implication, domain, complement and exhaustive finite-domain proofs did not establish an equivalent Swagger assertion and annotation mapping',
        annotationOnly?'target-representation':'implementation');
}

/** Contextual constant reduction needs facts outside the applicator being
 * removed. Stop at the conditional/dependency boundary; using its own allOf
 * constraints as premises would erase the cause of a contradiction. */
function conditionalApplicatorContext(graph:ReferenceGraph,scope:GraphScope,independent:(scope:GraphScope)=>boolean):
    Readonly<{guard:SchemaGuardAssumptions;assumptions:readonly GraphScope[]}>|undefined {
    const pending=[scope],seen=new Set<string>();
    while(pending.length){
        const child=pending.pop()!,id=JSON.stringify([child.resource,child.pointer]);
        if(seen.has(id)||independent(child))continue;
        if(seen.size>=128)return;seen.add(id);
        for(const parent of graph.schemaParentsOf(child)){
            if(parent.resource!==child.resource)continue;
            const path=segments(child.pointer.slice(parent.pointer.length));
            if(path.length===1&&['if','then','else'].includes(path[0])||path.length===2&&path[0]==='dependentSchemas'){
                const presence=new MigrationPropertyPresence(graph),proofs=new MigrationSchemaProofs(graph);
                const predicate=graph.scopeAs(parent.resource,parent.pointer+'/if','schema');
                const domains=new Set([...proofs.domains(parent)].filter(kind=>path[0]==='then'&&predicate?proofs.domains(predicate).has(kind):
                    path[0]==='else'&&predicate?proofs.constantInDomains(predicate,new Set([kind]))!==true:true));
                return {guard:{domains:path[0]==='dependentSchemas'?new Set(['object']):domains,
                    present:name=>path[0]==='dependentSchemas'&&path[1]===name||presence.unconditional(parent,name)||path[0]==='then'&&!!predicate&&presence.unconditional(predicate,name),
                    absent:name=>presence.absent(parent,name)},assumptions:[]};
            }
            if(/^(allOf|anyOf|oneOf|not)$/.test(path[0]??''))pending.push(parent);
        }
    }
}

/** Prefer an established native-applicability representation over folding a
 * branch's type into a whole-instance finite enum. The latter loses the guard
 * needed to admit non-objects/non-arrays outside the selected branch. These
 * are the same plans consumed below, not another conditional proof. */
export function conditionalProjectionScopes(graph:ReferenceGraph,scope:GraphScope,target:string):readonly GraphScope[] {
    if(target!=='2.0')return [];
    if(!Object.hasOwn(graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value??{},'if'))return [];
    const plan=capturedConditionalPlan(graph,scope,target);if(!plan)return [];
    return [scope,...(plan.projected??[]).flatMap(projected=>guardProjectionScopes(graph,projected.plan))];
}

function conditionalContext(graph:ReferenceGraph,scope:GraphScope,seen=new Set<string>(),initial=true):boolean {
    const id=JSON.stringify([scope.resource,scope.pointer]);if(seen.has(id)||seen.size>=128)return false;
    const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
    if(initial&&(Object.hasOwn(value??{},'if')||Object.hasOwn(value??{},'dependentSchemas')))return true;
    const next=new Set(seen).add(id);
    return graph.schemaParentsOf(scope).some(parent=>parent.resource===scope.resource&&(
        /^\/(?:if|then|else|dependentSchemas\/[^/]*)$/.test(scope.pointer.slice(parent.pointer.length))||conditionalContext(graph,parent,next,false)));
}

type LogicalKeyword='allOf'|'anyOf'|'oneOf'|'not';
type ConstantApplicatorContext=Readonly<{guard:SchemaGuardAssumptions;assumptions:readonly GraphScope[]}>;
type ConstantApplicatorSelection=Readonly<{
    constant?:boolean;whole:boolean;contextual?:ConstantApplicatorContext;
    applications:readonly Readonly<{keyword:LogicalKeyword;children:readonly GraphScope[];selected:readonly GraphScope[];
        equivalent?:GraphScope;truth?:readonly (boolean|undefined)[]}>[];
}>;

/** Original assertion/annotation proofs select typed child applications for
 * final output. Selection never depends on rewritten source coordinates. */
function constantApplicatorSelection(graph:ReferenceGraph,scope:GraphScope,options:Readonly<{
    independent:(scope:GraphScope)=>boolean;projected?:boolean;selected?:(field:string)=>boolean;
}>):ConstantApplicatorSelection|undefined {
    const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
    const fields=(['allOf','anyOf','oneOf','not'] as const).filter(field=>Object.hasOwn(value??{},field)&&(!options.selected||options.selected(field)));
    if(!fields.length)return;
    const partial=options.selected&&Object.keys(value??{}).some(field=>!options.selected!(field));
    const conditional=conditionalContext(graph,scope)||options.projected,proofs=new MigrationSchemaProofs(graph);
    const retained=proofs.conjuncts(scope),presence=new MigrationPropertyPresence(graph);
    // A qualified occurrence can omit assertions from this original Schema.
    // Its selected applicators may use child-local proofs, never the removed
    // parent assertions as a domain, truth or presence assumption.
    const contextual=conditional&&!partial?(conditionalApplicatorContext(graph,scope,options.independent)??{
        guard:{domains:proofs.domains(scope),present:(name:string)=>retained.some(part=>{
            const body=graph.docs.get(part.resource)!.dataNode(part.pointer)?.value;
            return !graph.referenceObject(body,part)&&body?.required?.includes(name)&&requiredInBothDirections(graph,part,name);
        }),absent:(name:string)=>presence.absent(scope,name)},assumptions:[],
    }):undefined;
    const contextualTruth=contextual?proofs.guardedTruth(scope,contextual.guard,contextual.assumptions):undefined;
    const childrenInactive=()=>fields.every(field=>field==='not'||[...graph.docs.get(scope.resource)!.dataNode(scope.pointer+'/'+field)!.children.keys()].every(index=>{
        const child=graph.scopeAs(scope.resource,scope.pointer+'/'+field+'/'+index,'schema');
        return child&&proofs.annotationsInactiveIn(child,contextual!.guard.domains);
    }));
    const originalConstant=partial?undefined:conditional?constantCondition(graph,scope):constantSchemaAssertion(graph,scope);
    const constant=originalConstant??(contextualTruth===false?false:contextualTruth===true&&childrenInactive()?true:undefined);
    const applications:ConstantApplicatorSelection['applications'][number][]=[];
    if(constant===undefined){
        if(!conditional)return;
        for(const keyword of ['anyOf','oneOf'] as const)if(fields.includes(keyword)&&Array.isArray(value?.[keyword])){
            const children:GraphScope[]=value[keyword].map((_:unknown,index:number)=>graph.scopeAs(scope.resource,scope.pointer+'/'+keyword+'/'+index,'schema'));
            if(children.some(child=>!child))continue;
            const falseInContext=(child:GraphScope)=>proofs.validationConstant(child)===false||
                !!contextual&&proofs.guardedTruth(child,contextual.guard,contextual.assumptions)===false;
            const selected=proofs.equivalentBranch(scope,keyword,contextual?.guard,contextual?.assumptions);
            let successful:GraphScope[]|undefined,truth:(boolean|undefined)[]|undefined;
            if(selected&&children.every(child=>child.pointer===selected.pointer||falseInContext(child)||proofs.annotationFree(child)))successful=[selected];
            else {
                truth=children.map(child=>proofs.validationConstant(child)??(contextual?proofs.guardedTruth(child,contextual.guard,contextual.assumptions):undefined));
                if(truth.every(value=>value!==undefined)&&truth.some(Boolean)&&(keyword==='anyOf'||truth.filter(Boolean).length===1))successful=children.filter((_,index)=>truth![index]);
            }
            if(successful)applications.push(Object.freeze({keyword,children:Object.freeze(children),selected:Object.freeze(successful),
                ...(selected&&successful.length===1&&successful[0]===selected?{equivalent:selected}:{}),...(truth?{truth:Object.freeze(truth)}:{})}));
        }
    }else for(const keyword of fields){
        if(constant&&keyword==='allOf')continue;
        const pointers=keyword==='not'?[scope.pointer+'/not']:
            [...graph.docs.get(scope.resource)!.dataNode(scope.pointer+'/'+keyword)!.children.keys()].map(index=>scope.pointer+'/'+keyword+'/'+index);
        const children=pointers.map(pointer=>graph.scopeAs(scope.resource,pointer,'schema')).filter((scope):scope is GraphScope=>scope!==undefined);
        applications.push(Object.freeze({keyword,children:Object.freeze(children),selected:Object.freeze([])}));
    }
    return applications.length?Object.freeze({constant,whole:originalConstant!==undefined,contextual,applications:Object.freeze(applications)}):undefined;
}

export type MigrationConstantApplicatorsOutput=Readonly<{
    fields:ReadonlyMap<string,MigrationOutputOccurrence>;omitted:ReadonlySet<string>;
    conjunctions:readonly MigrationOutputOccurrence[];preserved:readonly never[];
    replacement?:Readonly<{scope:GraphScope;truth:boolean;context:'whole'|'application'}>;
    unapplied:readonly Readonly<{context:ReferenceGraph;application:GraphScope;scope:GraphScope;
        proof:Readonly<{kind:'constant-applicator'|'logical-choice';keyword:string;constant?:boolean;
            whole:boolean;selected:readonly GraphScope[];equivalent?:GraphScope;truth?:readonly (boolean|undefined)[];
            contextual?:ConstantApplicatorContext}>}>[];
}>;

/** Constant or equivalent logical applications emit final Schema occurrences.
 * The original parent remains complete only for an unconditional certificate;
 * contextual effects identify their application-qualified replacement. */
export function compileMigrationConstantApplicatorsOutput(context:ReferenceGraph,scope:GraphScope,target:string,
    callbacks:Readonly<{independent:(scope:GraphScope)=>boolean;projected?:boolean;selected?:(field:string)=>boolean;
        schema:(context:ReferenceGraph,scope:GraphScope)=>MigrationOutputOccurrence}>):MigrationConstantApplicatorsOutput|undefined {
    if(target!=='2.0'&&target!=='3.0')return;
    const plan=constantApplicatorSelection(context,scope,callbacks);if(!plan)return;
    const fields=new Map<string,MigrationOutputOccurrence>(),omitted=new Set<string>(),conjunctions:MigrationOutputOccurrence[]=[],unapplied:MigrationConstantApplicatorsOutput['unapplied'][number][]=[];
    for(const application of plan.applications){
        omitted.add(application.keyword);
        for(const child of application.children)if(!application.selected.includes(child))unapplied.push(Object.freeze({context,application:scope,scope:child,
            proof:Object.freeze({kind:plan.constant===undefined?'logical-choice':'constant-applicator',keyword:application.keyword,
                constant:plan.constant,whole:plan.whole,selected:application.selected,equivalent:application.equivalent,truth:application.truth,contextual:plan.contextual})}));
        if(application.selected.length)conjunctions.push(Object.freeze({kind:'mapping',fields:new Map([['allOf',Object.freeze({kind:'array',
            members:application.selected.map(child=>callbacks.schema(context,child))}) as MigrationOutputOccurrence]])}));
    }
    if(plan.constant===false)for(const [name,assertion]of Object.entries(restrictedBooleanSchema(false,target))){
        fields.set(name,migrationValueOccurrence(assertion));omitted.delete(name);
    }
    return Object.freeze({fields,omitted,conjunctions:Object.freeze(conjunctions),preserved:Object.freeze([] as const),
        ...(plan.constant!==undefined?{replacement:Object.freeze({scope,truth:plan.constant,context:plan.whole?'whole':'application'})}:{}),
        unapplied:Object.freeze(unapplied)});
}
