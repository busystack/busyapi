import type {Specification,SpecificationFamily} from './specification';

export type MigrationStage=Readonly<{from:SpecificationFamily;to:SpecificationFamily}>;
export type EntryMigrationRoute=Readonly<{resource:string;from:Specification;target:Specification;stages:readonly MigrationStage[]}>;
/** Review metadata describes the direct original-to-target conversion. */
export function entryMigrationRoutes(specifications:ReadonlyMap<string,Specification>,target:Specification):readonly EntryMigrationRoute[] {
    return [...specifications].map(([resource,from])=>({resource,from,target,
        stages:from.family===target.family?[]:[{from:from.family,to:target.family}]}));
}
