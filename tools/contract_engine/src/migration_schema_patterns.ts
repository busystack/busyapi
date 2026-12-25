import { escape, SourceError } from './document';
import type { GraphScope, ReferenceGraph } from './reference_graph';
import type { MigrationIssue } from './migration_schema';
import { finitePropertyNameSet } from './migration_schema_property_names';
import type { MigrationPropertyDomains } from './migration_schema_name_domains';
import { MigrationSchemaProofs } from './migration_schema_proofs';
import { universalNamePatterns as universalPatterns, finiteRegexNameSuperset } from './migration_schema_regex';
import { capturedMigrationOccurrence, type MigrationOutputOccurrence } from './migration_occurrences';
import {migrationUnevaluatedMapping} from './migration_schema_unevaluated';

type PatternUse=Readonly<{pointer:string;names:readonly string[]|undefined}>;

/** Core 10.3.2.2–4: finite domains/selectors, universal selectors and equivalent
 * uniform values establish exact pattern selections. Separate allOf branches retain every matching assertion; empty
 * placeholders in the original properties map keep additionalProperties from
 * evaluating names that the original patterns matched. Native model names
 * never own pattern values: common anonymous array-item owners retain them. */
export class MigrationPatternProperties {
    private readonly plans=new Map<GraphScope,readonly PatternUse[]|null>();
    private matchWork=0;
    constructor(private readonly graph:ReferenceGraph,private readonly issue:MigrationIssue,
        private readonly domains?:MigrationPropertyDomains){}

    private plan(scope:GraphScope):readonly PatternUse[]|undefined {
        const known=this.plans.get(scope);
        if(known!==undefined)return known??undefined;
        const doc=this.graph.docs.get(scope.resource)!,original=scope.pointer+'/patternProperties',patterns=doc.dataNode(original);
        if(patterns?.kind!=='object')return;
        this.plans.set(scope,null);
        const proof=finitePropertyNameSet(doc.dataNode(scope.pointer+'/propertyNames')?.value);
        const domain=proof?.names??this.domains?.names(scope);
        // On an unbounded domain, equivalent annotation-free pattern and
        // additional value schemas can use uniform additionalProperties. Only
        // explicitly named properties still need regex-selected intersections.
        const proofs=new MigrationSchemaProofs(this.graph),additional=this.graph.scopeAs(scope.resource,scope.pointer+'/additionalProperties','schema');
        const uniform=domain===undefined&&additional&&proofs.annotationFree(additional)&&[...patterns.children.keys()].every(pattern=>{
            const child=this.graph.scopeAs(scope.resource,original+'/'+escape(pattern),'schema');
            return child&&proofs.annotationFree(child)&&proofs.implies(child,additional)&&proofs.implies(additional,child);
        });
        const finitePatterns=new Map([...patterns.children.keys()].map(pattern=>[pattern,finiteRegexNameSuperset(pattern)]));
        if(domain===undefined&&!uniform&&[...patterns.children.keys()].some(pattern=>!universalPatterns.has(pattern)&&finitePatterns.get(pattern)===undefined))return;
        const names=[...new Set(domain??(uniform?Object.keys(doc.dataNode(scope.pointer)?.value?.properties??{}):[]))];
        if(names.length>2048||patterns.children.size>128||names.reduce((size,name)=>size+Buffer.byteLength(name),0)>1024*1024){
            this.issue({...scope,pointer:original},'limit.migration.pattern-properties','Finite pattern selection exceeds 2048 names, 128 patterns or 1 MiB of property names','implementation');return;
        }
        const uses:PatternUse[]=[];
        for(const [pattern,node]of patterns.children){
            const pointer=original+'/'+escape(pattern);
            if(pattern.length>4096){
                this.issue({...scope,pointer},'limit.migration.pattern-properties','Finite pattern selection exceeds 4096 characters in one pattern','implementation');return;
            }
            if(domain===undefined&&!uniform&&universalPatterns.has(pattern)){uses.push({pointer,names:undefined});continue;}
            let expression:RegExp;
            // Match the exact pinned Hyperjump 1.18 patternProperties compile
            // mode. The finite input/work limits remain inside the ordinary
            // cancellable engine request and its deadline; regex matching has
            // no resource-acquisition or instance-generation authority.
            try {expression=new RegExp(pattern,'u');}
            catch(error){
                if(!(error instanceof SyntaxError))throw error;
                this.issue({...scope,pointer},'migration.schema.pattern-invalid','This captured pattern cannot be compiled by the pinned schema evaluator','source-incomplete');return;
            }
            const selected:string[]=[];
            const candidates=domain!==undefined||uniform?names:finitePatterns.get(pattern)??[];
            for(const name of candidates){
                this.matchWork+=Math.max(1,name.length)*Math.max(1,pattern.length);
                if(this.matchWork>8*1024*1024)
                    throw new SourceError('limit.migration.pattern-properties','Finite pattern selection exceeds 8 MiB of pattern/name work',node.range,'unsupported',
                        {resource:scope.resource,pointer,range:node.range});
                if(expression.test(name))selected.push(name);
            }
            uses.push({pointer,names:selected});
        }
        this.plans.set(scope,uses);return uses;
    }

    output(scope:GraphScope,target:string,schema:(scope:GraphScope)=>MigrationOutputOccurrence):Readonly<{
        fields:ReadonlyMap<string,MigrationOutputOccurrence>;omitted:ReadonlySet<string>;
        conjunctions:readonly MigrationOutputOccurrence[];preserved:readonly GraphScope[];
    }>|undefined {
        if(target!=='2.0'&&target!=='3.0')return;
        const uses=this.plan(scope);if(!uses)return;
        const document=this.graph.docs.get(scope.resource)!,properties=scope.pointer+'/properties';
        const fields=new Map<string,MigrationOutputOccurrence>(),omitted=new Set(['patternProperties']),conjunctions:MigrationOutputOccurrence[]=[],preserved:GraphScope[]=[];
        const mapping=(fields:Iterable<readonly [string,MigrationOutputOccurrence]>):MigrationOutputOccurrence=>({kind:'mapping',fields:new Map(fields)});
        const independentMap=this.graph.scopeAs(scope.resource,scope.pointer+'/patternProperties','schema');if(independentMap)preserved.push(independentMap);
        const universal=uses.some(use=>use.names===undefined);
        if(universal){
            omitted.add('additionalProperties');const additional=this.graph.scopeAs(scope.resource,scope.pointer+'/additionalProperties','schema');if(additional)preserved.push(additional);
        }
        const placeholders=new Map<string,MigrationOutputOccurrence>();
        for(const use of uses){
            const original=this.graph.scopeAs(scope.resource,use.pointer,'schema')!;
            if(use.names?.length===0){preserved.push(original);continue;}
            if(use.names===undefined){conjunctions.push(mapping([['additionalProperties',schema(original)]]));continue;}
            conjunctions.push(mapping([['properties',mapping(use.names.map(name=>[name,schema(original)] as const))]]));
            // Only the containing additionalProperties needs shielding. A
            // separate conjunction must still apply every matching pattern.
            if(!universal&&(document.dataNode(scope.pointer+'/additionalProperties')||
                migrationUnevaluatedMapping(document.dataNode(scope.pointer)!.value,'unevaluatedProperties')==='local'))for(const name of use.names)
                if(!document.dataNode(properties+'/'+escape(name)))placeholders.set(name,mapping([]));
        }
        if(placeholders.size){
            const existing=document.dataNode(properties),container=this.graph.scopeAs(scope.resource,properties,'schema-map');
            fields.set('properties',existing?{
                ...capturedMigrationOccurrence(document,properties,{context:this.graph,scope:container??scope}) as Extract<MigrationOutputOccurrence,{kind:'captured'}>,
                fields:placeholders,origins:[{document,pointer:properties,context:this.graph,scope}],
            }:mapping(placeholders));
        }
        return Object.freeze({fields,omitted,conjunctions:Object.freeze(conjunctions),preserved:Object.freeze(preserved)});
    }
}
