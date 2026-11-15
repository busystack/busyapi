import {RawJsonValue} from './document';
import {compare,decimal} from './exact_numbers';
import type {GraphScope,ReferenceGraph} from './reference_graph';
import type {MigrationTuple,MigrationTupleTailFactor} from './migration_schema_tuples';
import {capturedMigrationOccurrence,migrationReferenceOccurrence,migrationValueOccurrence,type MigrationOutputOccurrence} from './migration_occurrences';

type Captured=Extract<MigrationOutputOccurrence,{kind:'captured'}>;
export type MigrationTupleOutput=Readonly<{
    fields:ReadonlyMap<string,MigrationOutputOccurrence>;names:ReadonlyMap<string,string>;
    omitted:ReadonlySet<string>;conjunctions:readonly MigrationOutputOccurrence[];
}>;

/** Compile proved original applications into intended immediate membership.
 * A factored prefix is a separate qualified occurrence: the callback omits
 * that original conjunct/field set before compiling its remaining semantics.
 * Independent references still select the complete original prefix. */
export function compileMigrationTupleOutput(fact:MigrationTuple,
    schema:(context:ReferenceGraph,scope:GraphScope,factor?:MigrationTupleTailFactor)=>MigrationOutputOccurrence):MigrationTupleOutput {
    const {context,scope,target}=fact,document=context.docs.get(scope.resource)!;
    const fields=new Map<string,MigrationOutputOccurrence>(),names=new Map<string,string>(),omitted=new Set<string>(),conjunctions:MigrationOutputOccurrence[]=[];
    const origin=(pointer:string)=>({document,pointer,context,scope});
    const mapping=(fields:Iterable<readonly [string,MigrationOutputOccurrence]>):MigrationOutputOccurrence=>Object.freeze({kind:'mapping',fields:new Map(fields)});
    const members=(values:readonly MigrationOutputOccurrence[]):MigrationOutputOccurrence=>Object.freeze({
        ...capturedMigrationOccurrence(document,scope.pointer+'/'+fact.keyword,{context,scope}) as Captured,members:Object.freeze(values)});
    const maximum=(upper:number|undefined)=>{
        if(upper===undefined||fact.maximum&&compare(decimal(fact.maximum.raw),decimal(String(upper)))<=0)return;
        fields.set('maxItems',Object.freeze({...migrationValueOccurrence(new RawJsonValue(String(upper))),
            ...(fact.maximum?{origin:origin(fact.maximum.source.pointer)}:{})}));
    };
    const retireTail=()=>{
        if(fact.tail.scope?.pointer.startsWith(scope.pointer+'/')){
            const name=fact.tail.scope.pointer.slice(scope.pointer.length+1);if(!name.includes('/'))omitted.add(name);
        }
    };
    if(target==='3.1'||target==='3.2'){
        if(fact.keyword==='items'){
            if(fact.prefixes.length){fields.set('items',members(fact.prefixes.map(prefix=>schema(context,prefix))));names.set('items','prefixItems');}
            else omitted.add('items');
        }
    }else if(fact.uniform){
        retireTail();omitted.delete('items');
        if(fact.keyword!=='items')omitted.add(fact.keyword);
        fields.set('items',fact.uniform.selected?schema(context,fact.uniform.selected):mapping([]));
        maximum(fact.tail.kind==='closed'?Math.min(fact.provedMaximum??Infinity,fact.prefixes.length):fact.provedMaximum);
    }else if(target==='2.0'){
        retireTail();omitted.add('items');
        const reachable=fact.provedMaximum===undefined?fact.prefixes:fact.prefixes.slice(0,fact.provedMaximum);
        const prefixes=reachable.map((prefix,index)=>schema(context,prefix,fact.factors?.[index]));
        const tail=fact.tail.scope;
        if(fact.tailApplication==='finite'&&tail){
            for(let index=prefixes.length;index<fact.provedMaximum!;index++)prefixes.push(migrationReferenceOccurrence(schema(context,tail)));
        }else if((fact.tailApplication==='uniform'||fact.tailApplication==='factored')&&tail){
            conjunctions.push(mapping([['items',migrationReferenceOccurrence(schema(context,tail))]]));
        }
        fields.set(fact.keyword,members(prefixes));names.set(fact.keyword,'items');
        if(fact.tail.kind==='closed')maximum(fact.prefixes.length);
    }
    return Object.freeze({fields,names,omitted,conjunctions:Object.freeze(conjunctions)});
}
