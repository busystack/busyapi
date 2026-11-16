import {createHash} from 'node:crypto';
import {modernFamily} from './specification';
import {SourceError} from './document';
import type {GraphScope,ReferenceGraph} from './reference_graph';
import type {SourceLocation} from './source_plan';
import type {DocumentContext} from './migration_documents';
import type {MigrationInput} from './migration';
import type {MigrationChoose,MigrationIssue} from './migration_schema';
import {SchemaPropertyRequirements} from './schema_property_requirements';
import {DiscriminatorAlternativeSelection} from './discriminator_alternatives';
import {MigrationDiscriminatorSamples,proveDiscriminatorFallbacks,type DiscriminatorFallbackCandidate} from './migration_discriminator_samples';

type OriginalChoice=SourceLocation&{range:readonly number[];label:string};
type Subject='request'|'response';
type Plan=Readonly<{scope:GraphScope;subject?:Subject;candidates:readonly DiscriminatorFallbackCandidate[]}>;
export type MigrationDiscriminatorViews=Readonly<{
    /** Actual delivered 3.0 Schema views, selected by the occurrence compiler. */
    selected:readonly Readonly<{scope:GraphScope;subject:Subject}>[];
    /** Applicability of one original local required assertion, before closure. */
    applies:(scope:GraphScope,name:string,subject:Subject)=>boolean;
}>;
export type MigrationDefaultMapping=Readonly<{graph:ReferenceGraph;owner:GraphScope;field:SourceLocation;target:GraphScope;subject?:Subject}>;
const key=(location:SourceLocation)=>JSON.stringify([location.resource,location.pointer]);

/** OAS 3.2.1 Discriminator Object: choose an eligible, proved alternative.
 * Earlier undefined fallback behavior remains an explicit reviewed decision;
 * setting metadata never replaces the parent or its validation constraints. */
export async function planMigrationDiscriminatorDefaults(input:MigrationInput,context:DocumentContext,
    issue:MigrationIssue,choose:MigrationChoose,
    original:(location:SourceLocation)=>OriginalChoice,views?:MigrationDiscriminatorViews):Promise<readonly MigrationDefaultMapping[]> {
    const {graph}=context,fields:MigrationDefaultMapping[]=[];
    // Presence checks share their existing work budget across all selected
    // subjects. Qualification is synchronous; native witness evaluation below
    // carries the subject on each candidate independently.
    let subject:Subject|undefined;
    const requirements=new SchemaPropertyRequirements(graph,(scope,name)=>subject===undefined||views!.applies(scope,name,subject));
    const selection=new DiscriminatorAlternativeSelection(graph),samples=new MigrationDiscriminatorSamples(graph);
    const plans:Plan[]=[],candidates:DiscriminatorFallbackCandidate[]=[];
    let proposedBytes=0,proposedChecks=0;
    for(const view of views?.selected??graph.scopesFor('schema').map(scope=>({scope,subject:undefined}))){
        const {scope}=view;subject=view.subject;
        const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        if((views?scope.family!=='3.0':!modernFamily(scope.family))||typeof value?.discriminator?.propertyName!=='string'||
            !views&&value.discriminator.defaultMapping!==undefined)continue;
        const name=value.discriminator.propertyName,location={...scope,pointer:scope.pointer+'/discriminator'};
        if(requirements.requires(scope,name))continue;
        if(requirements.exhausted){
            issue(location,'limit.migration.discriminator.required','The bounded proof could not establish discriminator property presence','source-incomplete');
            continue;
        }
        const discovered=selection.discover(scope);
        if(discovered.problems.length){
            for(const problem of discovered.problems)issue(problem.scope,problem.code,problem.message,'implementation');
            continue;
        }
        const selected:DiscriminatorFallbackCandidate[]=[];
        for(const alternative of discovered.alternatives){
            if(requirements.requires(alternative,name))continue;
            if(candidates.length>=128){
                issue(location,'limit.migration.discriminator.alternatives','Fallback qualification exceeds 128 captured alternatives','source-incomplete');
                return fields;
            }
            const candidate=samples.suggest(scope,alternative,name,subject===undefined?undefined:`${subject}-body`);
            proposedBytes+=candidate.samples.reduce((bytes,raw)=>bytes+Buffer.byteLength(raw)*2,0);
            proposedChecks+=candidate.samples.length*2;
            if(proposedBytes>8*1024*1024||proposedChecks>4096){
                issue(location,'limit.migration.discriminator.samples','Fallback qualification exceeds 4096 instance checks or 8 MiB','source-incomplete');
                return fields;
            }
            candidates.push(candidate);selected.push(candidate);
        }
        if(!selected.length){
            issue(location,'migration.discriminator.alternative',
                'No eligible composition alternative can be qualified for an absent discriminating property; revise the alternatives before migrating','implementation');
            continue;
        }
        plans.push({scope,subject,candidates:selected});
    }
    if(!candidates.length)return fields;
    const proved=await proveDiscriminatorFallbacks(input,context,candidates);
    for(const plan of plans){
        const alternatives=plan.candidates.filter(candidate=>proved.has(candidate));
        const location={...plan.scope,pointer:plan.scope.pointer+'/discriminator',decisionKey:JSON.stringify([graph.root,key(plan.scope),...(plan.subject?[plan.subject]:[])])};
        if(!alternatives.length){
            const limited=plan.candidates.some(candidate=>candidate.limited);
            issue(location,'migration.discriminator.unproven',limited?
                'No fallback witness was established within the bounded exact-value candidate budget':
                'No proposed object without the discriminating property validates against both an alternative and the complete parent',
                'implementation');
            continue;
        }
        const choices=alternatives.map(candidate=>{
            const target=original(candidate.alternative);
            return {value:'discriminator-alternative:'+createHash('sha256').update(key(candidate.alternative)).digest('hex').slice(0,24),
                label:target.label,target:{resource:target.resource,pointer:target.pointer,range:target.range}};
        });
        const selected=choose(location,'migration.discriminator.default',
            'OpenAPI 3.2 requires a fallback for this optional discriminating property'+(plan.subject?' in the '+plan.subject+' view':'')+'. Select an eligible composition alternative for absent or unmapped values',choices);
        if(selected===undefined)continue;
        const index=choices.findIndex(choice=>choice.value===selected);
        if(index<0)throw new SourceError('migration.discriminator.choice','The migration decision selected an unoffered discriminator alternative');
        const target=alternatives[index].alternative;
        fields.push({graph,owner:graph.scopeAs(plan.scope.resource,location.pointer,'discriminator')!,
            field:{resource:plan.scope.resource,pointer:location.pointer+'/defaultMapping'},target,...(plan.subject?{subject:plan.subject}:{})});
    }
    return fields;
}
