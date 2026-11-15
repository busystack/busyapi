import {escape,SourceError,RawJsonValue} from './document';
import type {SourceLocation,SourcePlan} from './source_plan';
import {migrationFlatValueJson,type MigrationFlatPlan,type MigrationFlatValue} from './migration_flat_items';
import {capturedMigrationOccurrence,migrationValueOccurrence,type MigrationOutputOccurrence} from './migration_occurrences';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import {compare,decimal} from './exact_numbers';
import {rawPatternBounds} from './migration_binary_constraints';

type Value=MigrationOutputOccurrence;
export type MigrationFormFileRepresentation='oas3.0-octet-string'|'modern-raw-part';

/** A file is one opaque raw part, not a generated intermediate string Schema.
 * The caller selects the original raw-part interpretation. Modern raw bytes
 * are outside the JSON value domain; type/enum/const cannot become file rules.
 * Both final occurrences and the temporary material adapter use this proof. */
function formFile(inputs:readonly Value[],octetString:boolean,singleton:boolean,
    fixed:(at:Value)=>Value|undefined=()=>undefined,identity:(at:Value)=>unknown=at=>at):MigrationFlatPlan<Value>|undefined {
    const maps=new Map<Value,ReadonlyMap<string,Value>|undefined>(),arrays=new Map<Value,readonly Value[]|undefined>();
    const fields=(at:Value):ReadonlyMap<string,Value>|undefined=>{
        if(maps.has(at))return maps.get(at);
        let result:ReadonlyMap<string,Value>|undefined;
        if(at.kind==='mapping')result=at.fields;
        else if(at.kind==='captured'&&at.document.dataNode(at.pointer)?.kind==='object'){
            const values=new Map<string,Value>();
            const names=new Set([...at.document.dataNode(at.pointer)!.children.keys(),...at.fields?.keys()??[]]);
            for(const name of names)if(!at.omitted?.has(name)){
                const renamed=at.names?.get(name)??name;
                if(typeof renamed!=='string')throw new SourceError('migration.form-file.literal','A file Schema field cannot be a native address expression');
                const member=at.fields?.get(name),node=at.document.dataNode(at.pointer+'/'+escape(name));
                if(member||node)values.set(renamed,member??capturedMigrationOccurrence(at.document,node!.pointer,{context:at.context,scope:at.scope}));
            }
            result=values;
        }
        maps.set(at,result);return result;
    };
    const members=(at:Value):readonly Value[]|undefined=>{
        if(arrays.has(at))return arrays.get(at);
        const values=at.kind==='array'?at.members:at.kind==='captured'?at.members??(at.document.dataNode(at.pointer)?.kind==='array'?
            [...at.document.dataNode(at.pointer)!.children.values()].map(node=>capturedMigrationOccurrence(at.document,node.pointer,{context:at.context,scope:at.scope})):undefined):undefined;
        arrays.set(at,values);return values;
    };
    const scalar=(at:Value):unknown=>at.kind==='captured'?at.document.dataNode(at.pointer)?.value:
        at.kind==='value'?at.value instanceof RawJsonValue?JSON.parse(at.value.text):at.value:undefined;
    const reference=(at:Value,field:Value)=>field.kind==='address'||field.kind==='reference'?field.target:fixed(at);
    const raw=migrationFlatValueJson;
    const metadata=(values:Map<string,Value>,name:string,field:Value):boolean=>{
        const previous=values.get(name);if(previous&&raw(previous)!==raw(field))return false;
        if(previous&&previous!==field){
            const origins=(value:Value)=>[...(value.kind==='captured'?[{document:value.document,pointer:value.pointer,context:value.context,scope:value.scope}]:[]),...(value.origin?[value.origin]:[]),...value.origins??[]];
            values.set(name,{...field,origins:[...origins(previous),...origins(field)]});
        }else values.set(name,field);
        return true;
    };
    const file=(inputs:readonly Value[]):MigrationFlatPlan<Value>|undefined=>{
        const annotations=new Map<string,Value>(),active=new Set<unknown>();let work=0,valid=true;
        const visit=(at:Value)=>{
            if(++work>50000)throw new SourceError('limit.migration.form-file','File field materialization exceeds 50000 states');
            const id=identity(at);if(active.has(id)){valid=false;return;}active.add(id);
            if(at.kind==='reference')visit(at.target);
            else if(!octetString&&scalar(at)===true){/* An unconstrained raw part. */}
            else{
                const values=fields(at);if(!values){valid=false;active.delete(id);return;}
                for(const [name,field]of values){
                    if(name==='$ref'){const target=reference(at,field);if(target)visit(target);else valid=false;}
                    else if(name==='allOf'){const values=members(field);if(values)for(const child of values)visit(child);else valid=false;}
                    else if(octetString&&(name==='type'&&scalar(field)==='string'||name==='format'&&scalar(field)==='binary'))continue;
                    else if(!octetString&&['minLength','pattern','format'].includes(name))continue;
                    else if(name==='minLength'&&compare(decimal(raw(field)),decimal('0'))===0)continue;
                    else if(name==='pattern'&&typeof scalar(field)==='string'){
                        const bounds=rawPatternBounds(scalar(field) as string);if(!bounds||bounds.minimum!==0n||bounds.maximum!==undefined)valid=false;
                    }else if(name==='description'||name.startsWith('x-')){if(!metadata(annotations,name,field))valid=false;}
                    else valid=false;
                }
            }
            active.delete(id);
        };
        for(const input of inputs)visit(input);if(!valid)return;
        return {type:'file',fields:new Map([['type',migrationValueOccurrence('file')],...annotations])};
    };
    if(!singleton)return file(inputs);
    const items:Value[]=[],annotations=new Map<string,Value>(),active=new Set<unknown>();let work=0,valid=true;
    let minimum=decimal('0'),maximum:ReturnType<typeof decimal>|undefined;
    const visit=(at:Value)=>{
        if(++work>50000)throw new SourceError('limit.migration.form-file','Singleton file materialization exceeds 50000 states');
        const id=identity(at);if(active.has(id)){valid=false;return;}active.add(id);
        if(at.kind==='reference')visit(at.target);
        else{
            const values=fields(at);if(!values){valid=false;active.delete(id);return;}
            for(const [name,field]of values){
                if(name==='$ref'){const target=reference(at,field);if(target)visit(target);else valid=false;}
                else if(name==='allOf'){const values=members(field);if(values)for(const child of values)visit(child);else valid=false;}
                else if(name==='prefixItems'&&!octetString){
                    const prefix=members(field);if(prefix?.length===1)items.push(prefix[0]);else valid=false;
                }else if(name==='items'){
                    // With one modern prefix and exactly one admitted item,
                    // the tail schema is never applied. No text normalization
                    // into draft-4 tuple coordinates is needed.
                    if(!octetString&&values.has('prefixItems'))continue;
                    const array=members(field);if(array){if(array.length!==1)valid=false;else items.push(array[0]);}else items.push(field);
                }else if(name==='minItems'||name==='maxItems'){
                    const bound=decimal(raw(field));
                    if(name==='minItems'&&compare(bound,minimum)>0)minimum=bound;
                    if(name==='maxItems'&&(maximum===undefined||compare(bound,maximum)<0))maximum=bound;
                }else if(name==='type'&&scalar(field)==='array'||name==='uniqueItems')continue;
                else if(name==='description'||name.startsWith('x-')){if(!metadata(annotations,name,field))valid=false;}
                else valid=false;
            }
        }
        active.delete(id);
    };
    for(const input of inputs)visit(input);
    if(!valid||compare(minimum,decimal('1'))!==0||maximum===undefined||compare(maximum,decimal('1'))!==0||!items.length)return;
    const plan=file(items);return plan?{type:'file',fields:new Map([...plan.fields,...annotations])}:undefined;
}

export function planFormFileOccurrence(inputs:readonly Value[],representation:MigrationFormFileRepresentation):MigrationFlatPlan<Value>|undefined {
    return formFile(inputs,representation==='oas3.0-octet-string',false);
}
export function planSingletonFormFileOccurrence(inputs:readonly Value[],representation:MigrationFormFileRepresentation):MigrationFlatPlan<Value>|undefined {
    return formFile(inputs,representation==='oas3.0-octet-string',true);
}

/** Temporary coordinate admission only; no second file/domain proof. */
function materialFile(sources:ReadonlyMap<string,SourcePlan>,owners:MigrationSchemaOwners,inputs:readonly SourceLocation[],octetString:boolean,singleton:boolean):MigrationFlatPlan|undefined {
    const cache=new Map<string,Value>(),key=(at:SourceLocation)=>JSON.stringify([at.resource,at.pointer]);
    const capture=(at:SourceLocation):Value=>{const id=key(at),known=cache.get(id);if(known)return known;
        const value=capturedMigrationOccurrence(sources.get(at.resource)!.doc,at.pointer);cache.set(id,value);return value;};
    const plan=formFile(inputs.map(capture),octetString,singleton,at=>{
        if(at.kind!=='captured')return;const source=sources.get(at.document.id),target=source&&owners.materialReference(source,at.pointer,'2.0');return target?capture(target):undefined;
    },at=>at.kind==='captured'?key({resource:at.document.id,pointer:at.pointer}):at);
    return plan?{type:'file',fields:new Map<string,MigrationFlatValue>([...plan.fields].map(([name,field])=>[name,field.kind==='captured'?
        {source:{resource:field.document.id,pointer:field.pointer}}:{raw:migrationFlatValueJson(field)}]))}:undefined;
}
export function planFormFile(sources:ReadonlyMap<string,SourcePlan>,owners:MigrationSchemaOwners,inputs:readonly SourceLocation[],octetString=true):MigrationFlatPlan|undefined {
    return materialFile(sources,owners,inputs,octetString,false);
}
export function planSingletonFormFile(sources:ReadonlyMap<string,SourcePlan>,owners:MigrationSchemaOwners,inputs:readonly SourceLocation[],octetString=true):MigrationFlatPlan|undefined {
    return materialFile(sources,owners,inputs,octetString,true);
}
