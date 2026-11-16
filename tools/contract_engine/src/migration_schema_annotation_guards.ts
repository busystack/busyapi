import type { GraphScope } from './reference_graph';
import { migrationValueOccurrence, type MigrationOutputOccurrence } from './migration_occurrences';

/** Proof expressions for successful in-place applications. These never
 * evaluate instances; emitted guard tests must suppress their annotations. */
export type AnnotationGuard=boolean|Readonly<{schema:GraphScope}>|Readonly<{not:AnnotationGuard}>|
    Readonly<{all:readonly AnnotationGuard[]}>|Readonly<{any:readonly AnnotationGuard[]}>|Readonly<{present:string}>;
export const annotationAny=(values:readonly AnnotationGuard[]):AnnotationGuard=>values.includes(true)?true:values.filter(value=>value!==false).length===0?false:
    values.filter(value=>value!==false).length===1?values.find(value=>value!==false)!:{any:values.filter(value=>value!==false)};
export const annotationAll=(values:readonly AnnotationGuard[]):AnnotationGuard=>values.includes(false)?false:values.filter(value=>value!==true).length===0?true:
    values.filter(value=>value!==true).length===1?values.find(value=>value!==true)!:{all:values.filter(value=>value!==true)};
export const annotationNot=(value:AnnotationGuard):AnnotationGuard=>typeof value==='boolean'?!value:{not:value};
export function emitAnnotationGuardOutput(guard:AnnotationGuard,schema:(scope:GraphScope)=>MigrationOutputOccurrence):MigrationOutputOccurrence {
    const mapping=(fields:Iterable<readonly [string,MigrationOutputOccurrence]>):MigrationOutputOccurrence=>({kind:'mapping',fields:new Map(fields)});
    if(typeof guard==='boolean')return guard?mapping([]):mapping([['not',mapping([])]]);
    if('schema'in guard)return schema(guard.schema);
    if('present'in guard)return mapping([['required',migrationValueOccurrence([guard.present])]]);
    if('not'in guard)return mapping([['not',emitAnnotationGuardOutput(guard.not,schema)]]);
    const values='all'in guard?guard.all:guard.any;
    return mapping([['all'in guard?'allOf':'anyOf',{kind:'array',members:values.map(value=>emitAnnotationGuardOutput(value,schema))}]]);
}
