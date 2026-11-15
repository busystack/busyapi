import {SourceError,type SourceDocument} from './document';
import {compare,decimal} from './exact_numbers';
import type {SourcePlan} from './source_plan';
import {universalNamePatterns} from './migration_schema_regex';

/** A legacy opaque instance is the bijective Latin-1 octet view, not UTF-8
 * text. Modern raw instances have no JSON type or JSON literal spelling.
 * OAS 3.2 §4.14.3 permits maxLength as an octet-count streaming assertion;
 * BusyAPI implements it in the canonical adapter, including under applicators.
 * Keep the certificate deliberately explicit: pattern is not a byte matcher.
 */
export function rawConstraintBlocker(value:Record<string,any>):string|undefined {
    if(Object.hasOwn(value,'type')&&!(Array.isArray(value.type)?value.type:[value.type]).includes('string'))return;
    if(typeof value.pattern==='string'&&rawPatternBounds(value.pattern)===undefined)return 'pattern';
    for(const name of ['enum','const'])if(Object.hasOwn(value,name)){
        const literals=name==='enum'?value.enum:[value.const];
        if(!Array.isArray(literals))return name;
        if(literals.some(literal=>typeof literal==='string'&&literal.length>0&&
            [...literal].every(character=>character.codePointAt(0)! <= 255)))return name;
    }
    return;
}

/** A strict end assertion is required: ECMAScript `$` alone also accepts a
 * final line terminator, so it cannot certify an octet-length language. */
export function rawPatternBounds(pattern:string):{minimum:bigint;maximum?:bigint}|undefined {
    if(universalNamePatterns.has(pattern)||pattern==='(?:)')return {minimum:0n};
    const start='^[\\s\\S]',end='(?![\\s\\S])';
    if(pattern.endsWith('$'))pattern=pattern.slice(0,-1);
    if(!pattern.startsWith(start)||!pattern.endsWith(end))return;
    const count=pattern.slice(start.length,-end.length);
    if(count==='*')return {minimum:0n};
    if(count==='+')return {minimum:1n};
    if(count==='?')return {minimum:0n,maximum:1n};
    const match=/^\{([0-9]{1,128})(?:,([0-9]{0,128}))?\}$/.exec(count);
    if(!match)return;
    return {minimum:BigInt(match[1]),...(match[2]===''?{}:{maximum:BigInt(match[2]??match[1])})};
}

export function rawConstraintReason(value:Record<string,any>,field:string):'unavailable-proof'|'target-representation' {
    const metadata=new Set(['type','format','nullable','description','title','externalDocs','xml','default','example','deprecated','readOnly','writeOnly']);
    // Conjuncts may make a byte-sensitive assertion redundant or impossible.
    // Without that proof, refusal is missing evidence, not target impossibility.
    if(Object.keys(value).some(name=>name!==field&&!metadata.has(name)&&!name.startsWith('x-')))return 'unavailable-proof';
    if(field==='pattern'&&!/^\^?[A-Za-z0-9]+\$?$/.test(value.pattern))return 'unavailable-proof';
    return 'target-representation';
}

/** Literal containers that omit the selected byte position still compare the
 * same JSON values. Present byte positions require whole-literal projection;
 * absence is a proof, never a sampled comparison of example payloads. */
export function rawContainerLiteralUnchanged(value:Record<string,any>,path:readonly ({property:string}|'item'|'nested')[]):boolean {
    const reaches=(literal:any,steps:typeof path):boolean=>{
        if(!steps.length)return true;
        const [step,...rest]=steps;
        if(step==='nested')return true;
        if(step==='item')return Array.isArray(literal)&&literal.some(item=>reaches(item,rest));
        return literal!==null&&typeof literal==='object'&&!Array.isArray(literal)&&
            Object.hasOwn(literal,step.property)&&reaches(literal[step.property],rest);
    };
    return (!Object.hasOwn(value,'const')||!reaches(value.const,path))&&
        (!Array.isArray(value.enum)||!value.enum.some(literal=>reaches(literal,path)));
}

export type RawConstraintProjection=Readonly<{
    retained:readonly string[];omitted:readonly string[];assertions:readonly string[];
}>;

/** The preceding BinaryUses/scalar certificate establishes applicability.
 * These are its original-field effects and exact target assertions, with no
 * source mutation or generated conjunction coordinates. */
export function rawConstraintProjection(document:SourceDocument,pointer:string,equivalent?:string):RawConstraintProjection {
    const value=document.dataNode(pointer)!.value;
    const retained:string[]=[],omitted:string[]=[],assertions:string[]=[];
    const finish=():RawConstraintProjection=>Object.freeze({retained:Object.freeze(retained),omitted:Object.freeze(omitted),assertions:Object.freeze(assertions)});
    if(equivalent!==undefined){
        for(const field of ['type','nullable','minLength','maxLength','pattern','enum','const'])
            if(Object.hasOwn(value,field))retained.push(field);
        if(value.format==='binary')omitted.push('format');
        assertions.push(equivalent);return finish();
    }
    const length=(maximum:bigint,negated=false)=>{
        const assertion='{"maxLength":'+maximum.toString()+'}';
        assertions.push(negated?'{"not":'+assertion+'}':assertion);
    };
    if(Object.hasOwn(value,'type')){
        const types=Array.isArray(value.type)?value.type:[value.type];omitted.push('type');
        if(!types.includes('string'))assertions.push('{"not":{}}');
    }
    if(['binary','byte'].includes(value.format))omitted.push('format');
    // A decoder that always supplies octets cannot add a JSON null alternative.
    omitted.push('nullable');
    if(Object.hasOwn(value,'minLength')){
        const bound=decimal(document.dataJson(pointer+'/minLength'));retained.push('minLength');
        if(compare(bound,decimal('0'))>0){
            if(bound.exponent<0n||bound.exponent>4096n)throw new SourceError('limit.migration.binary','The exact predecessor of the raw length bound exceeds the bounded arithmetic certificate');
            length(bound.coefficient*10n**bound.exponent-1n,true);
        }
    }
    if(Object.hasOwn(value,'pattern')){
        const bounds=rawPatternBounds(value.pattern);
        if(bounds){
            if(bounds.minimum>0n)length(bounds.minimum-1n,true);
            if(bounds.maximum!==undefined)length(bounds.maximum);
        }
        retained.push('pattern');
    }
    for(const name of ['enum','const'])if(Object.hasOwn(value,name)){
        const literals=name==='enum'?value.enum:[value.const];
        // The source certificate refused nonempty octet literals. Other JSON
        // literals never equal raw octets; the empty string means zero octets.
        assertions.push(literals.includes('')?'{"maxLength":0}':'{"not":{}}');retained.push(name);
    }
    return finish();
}

/** Transitional source writer consumes the same certified effects. The final
 * occurrence compiler assigns conjunction membership without this adapter. */
export function projectRawConstraints(source:SourcePlan,pointer:string,captured:SourceDocument,capturedPointer:string,
    retain:(field:string)=>void,equivalent?:string):void {
    const projection=rawConstraintProjection(captured,capturedPointer,equivalent);
    for(const field of projection.omitted)source.remove(pointer+'/'+field);
    for(const field of projection.retained)retain(field);
    if(!projection.assertions.length)return;
    const at=pointer+'/allOf';if(!source.doc.dataNode(at))source.set(at,[]);
    for(const assertion of projection.assertions)source.exact(at+'/'+source.doc.dataNode(at)!.children.size,assertion);
}
