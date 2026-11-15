import {SourceError} from './document';
import type {SourceLocation,SourcePlan} from './source_plan';
import type {MigrationFlatPlan,MigrationFlatValue} from './migration_flat_items';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import {compare,decimal} from './exact_numbers';
import {rawPatternBounds} from './migration_binary_constraints';

/** Swagger §6.4.9 has an opaque single file parameter, with no internal
 * schema model. Qualify raw wrappers and exact metadata without producing a
 * temporary Schema Object or copying its references into flat Parameters. */
export function planFormFile(sources:ReadonlyMap<string,SourcePlan>,owners:MigrationSchemaOwners,inputs:readonly SourceLocation[],octetString=true):MigrationFlatPlan|undefined {
    const metadata=new Map<string,SourceLocation>(),seen=new Set<string>();let work=0,valid=true;
    const visit=(source:SourcePlan,pointer:string)=>{
        if(++work>50000)throw new SourceError('limit.migration.form-file','File field materialization exceeds 50000 states');
        const id=JSON.stringify([source.doc.id,pointer]);if(seen.has(id)){valid=false;return;}seen.add(id);
        const node=source.doc.dataNode(pointer);if(node?.kind!=='object'){valid=false;return;}
        for(const [name,field]of node.children){
            if(name==='$ref'){
                const target=owners.materialReference(source,pointer,'2.0');
                if(target)visit(sources.get(target.resource)!,target.pointer);else valid=false;
            }else if(name==='allOf')for(const child of field.children.values())visit(source,child.pointer);
            else if(octetString&&(name==='type'&&field.value==='string'||name==='format'&&field.value==='binary'))continue;
            else if(!octetString&&['minLength','pattern','format'].includes(name))continue;
            else if(name==='minLength'&&compare(decimal(source.doc.dataJson(field.pointer)),decimal('0'))===0)continue;
            else if(name==='pattern'&&typeof field.value==='string'){
                const bounds=rawPatternBounds(field.value);if(!bounds||bounds.minimum!==0n||bounds.maximum!==undefined)valid=false;
            }
            else if(name==='description'||name.startsWith('x-')){
                const previous=metadata.get(name);
                if(previous&&sources.get(previous.resource)!.doc.dataJson(previous.pointer)!==source.doc.dataJson(field.pointer))valid=false;
                metadata.set(name,{resource:source.doc.id,pointer:field.pointer});
            }else valid=false;
        }
        seen.delete(id);
    };
    for(const input of inputs)visit(sources.get(input.resource)!,input.pointer);
    if(!valid)return;
    return {type:'file',fields:new Map<string,MigrationFlatValue>([
        ['type',{raw:'"file"'}],...[...metadata].map(([name,source])=>[name,{source}] as const),
    ])};
}

/** A one-item array has the same wire multiplicity as a single file. Wider
 * arrays cannot become Swagger Items(file), nor duplicate name/in parameters. */
export function planSingletonFormFile(sources:ReadonlyMap<string,SourcePlan>,owners:MigrationSchemaOwners,inputs:readonly SourceLocation[],octetString=true):MigrationFlatPlan|undefined {
    const items:SourceLocation[]=[],metadata=new Map<string,SourceLocation>();
    const active=new Set<string>();let work=0,valid=true;
    let minimum=decimal('0'),maximum:ReturnType<typeof decimal>|undefined;
    const visit=(source:SourcePlan,pointer:string)=>{
        if(++work>50000)throw new SourceError('limit.migration.form-file','Singleton file materialization exceeds 50000 states');
        const id=JSON.stringify([source.doc.id,pointer]);if(active.has(id)){valid=false;return;}active.add(id);
        const node=source.doc.dataNode(pointer);if(node?.kind!=='object'){valid=false;return;}
        for(const [name,field]of node.children){
            if(name==='$ref'){
                const target=owners.materialReference(source,pointer,'2.0');if(target)visit(sources.get(target.resource)!,target.pointer);else valid=false;
            }else if(name==='allOf')for(const child of field.children.values())visit(source,child.pointer);
            else if(name==='items'){
                if(field.kind==='array'){
                    if(field.children.size!==1)valid=false;
                    else items.push({resource:source.doc.id,pointer:field.children.values().next().value!.pointer});
                }else items.push({resource:source.doc.id,pointer:field.pointer});
            }
            else if(name==='minItems'||name==='maxItems'){
                // Bounds in positive conjunctions intersect. A redundant
                // wider bound does not invalidate a singleton certificate.
                const bound=decimal(source.doc.dataJson(field.pointer));
                if(name==='minItems'&&compare(bound,minimum)>0)minimum=bound;
                if(name==='maxItems'&&(maximum===undefined||compare(bound,maximum)<0))maximum=bound;
            }else if(name==='type'&&field.value==='array'||name==='uniqueItems')continue;
            else if(name==='description'||name.startsWith('x-')){
                const previous=metadata.get(name);
                if(previous&&sources.get(previous.resource)!.doc.dataJson(previous.pointer)!==source.doc.dataJson(field.pointer))valid=false;
                metadata.set(name,{resource:source.doc.id,pointer:field.pointer});
            }
            else valid=false;
        }
        active.delete(id);
    };
    for(const input of inputs)visit(sources.get(input.resource)!,input.pointer);
    if(!valid||compare(minimum,decimal('1'))!==0||maximum===undefined||compare(maximum,decimal('1'))!==0||!items.length)return;
    const plan=planFormFile(sources,owners,items,octetString);if(!plan)return;
    return {type:'file',fields:new Map([...plan.fields,...[...metadata].map(([name,source])=>[name,{source}] as const)])};
}
